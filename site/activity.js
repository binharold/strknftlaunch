/* Live Activity: newest launches and paid STRK mints via window.SQEvents.recent(). */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const REFRESH_MS = 30000;
  const TICK_MS = 15000;
  const TX_RE = /^0x[0-9a-fA-F]{1,64}$/;

  const state = {
    items: [],
    partial: false,
    block: 0,
    filter: "all", // "all" | "mint" | "launch"
    loading: false,
    hasLoaded: false,
    unavailable: false,
    error: "",
    lastUpdatedAt: 0,
    seq: 0,
    refreshTimer: 0,
    tickTimer: 0,
  };

  // ------------------------------------------------------------------
  // Parsing & formatting helpers
  // ------------------------------------------------------------------
  function isTxHash(value) {
    if (typeof value !== "string") return false;
    const s = value.trim();
    if (!TX_RE.test(s)) return false;
    try {
      return BigInt(s) !== 0n;
    } catch (_) {
      return false;
    }
  }

  function toBigIntSafe(value) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "bigint") return value >= 0n ? value : null;
    if (typeof value === "number") {
      return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
    }
    if (typeof value === "string") {
      const s = value.trim();
      if (!/^(0x[0-9a-fA-F]+|\d+)$/.test(s)) return null;
      try {
        const b = BigInt(s);
        return b >= 0n ? b : null;
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  function toPositiveInt(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  function normalizeItem(raw) {
    if (!raw || typeof raw !== "object") return null;
    const type = raw.type === "mint" ? "mint" : raw.type === "launch" ? "launch" : "";
    if (!type) return null;
    const collection = LP.isAddress(raw.collection) ? LP.addr64(raw.collection) : "";
    const creator = LP.isAddress(raw.creator) ? LP.addr64(raw.creator) : "";
    const buyer = LP.isAddress(raw.buyer) ? LP.addr64(raw.buyer) : "";
    const tx = isTxHash(raw.tx) ? LP.addr64(raw.tx.trim()) : "";
    return {
      type,
      collection,
      name: LP.clip(raw.name || "", 100).trim(),
      creator,
      buyer,
      block: toPositiveInt(raw.block),
      tx,
      time: toPositiveInt(raw.time),
      firstId: toPositiveInt(raw.firstId),
      quantity: toPositiveInt(raw.quantity),
      amount: toBigIntSafe(raw.amount),
    };
  }

  function fmtRelativeTime(sec) {
    if (!sec) return "";
    const diff = Math.floor(Date.now() / 1000) - sec;
    if (diff < 45) return "Just now";
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
    return LP.fmtDate(sec);
  }

  function fmtUpdatedAgo(ms) {
    if (!ms) return state.loading ? "Reading Starknet…" : "Not synced yet";
    const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diff < 5) return "Updated just now";
    if (diff < 60) return `Updated ${diff}s ago`;
    const mins = Math.floor(diff / 60);
    return `Updated ${mins}m ago`;
  }

  function safeIso(sec) {
    try {
      const d = new Date(sec * 1000);
      return Number.isNaN(d.getTime()) ? "" : d.toISOString();
    } catch (_) {
      return "";
    }
  }

  function fmtBlock(block) {
    return block > 0 ? `#${block.toLocaleString("en-US")}` : "—";
  }

  function fmtMintDetail(item) {
    const q = item.quantity;
    const first = item.firstId;
    if (q > 1 && first > 0) return `Minted ${q} NFTs (#${first}–#${first + q - 1})`;
    if (q === 1 && first > 0) return `Minted #${first}`;
    if (q > 1) return `Minted ${q} NFTs`;
    if (first > 0) return `Minted #${first}`;
    if (q === 1) return "Minted 1 NFT";
    return "Minted NFT";
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  function filteredItems() {
    if (state.filter === "all") return state.items;
    return state.items.filter((item) => item.type === state.filter);
  }

  function renderBanners() {
    const host = $("banners");
    const nodes = [];

    if (!LP.factory) {
      nodes.push(el("div", { className: "banner banner-info", id: "previewBanner" },
        el("span", { className: "icon", text: "i" }),
        el("div", null,
          el("b", { text: "Preview mode" }),
          el("p", { text: "The launchpad factory is not deployed yet. Live launches and mints will appear here once active." }))));
    } else if (state.error && state.hasLoaded && state.items.length > 0) {
      nodes.push(el("div", { className: "banner banner-warn", id: "errorBanner" },
        el("span", { className: "icon", text: "!" }),
        el("div", null,
          el("b", { text: "Could not refresh activity" }),
          el("p", { text: `${state.error} Showing the last loaded events below.` }),
          el("div", { className: "row-wrap" },
            el("button", { className: "btn btn-ghost btn-sm", type: "button", text: "Try again", on: { click: () => refresh("manual") } })))));
    }

    if (LP.factory && state.hasLoaded && state.partial) {
      nodes.push(el("div", { className: "banner banner-info", id: "partialBanner" },
        el("span", { className: "icon", text: "i" }),
        el("div", null,
          el("b", { text: "Partial feed" }),
          el("p", { text: "Some on-chain event logs or collections could not be read completely in this refresh. Showing all available launches and mints." }),
          el("div", { className: "row-wrap" },
            el("button", { className: "btn btn-ghost btn-sm", type: "button", text: "Refresh now", on: { click: () => refresh("manual") } })))));
    }

    host.replaceChildren(...nodes);
  }

  function renderStatusBar() {
    const pill = $("activityStatusPill");
    const refreshBtn = $("refreshBtn");
    const lastUpdated = $("lastUpdated");
    const autoNote = $("autoRefreshNote");

    refreshBtn.disabled = state.loading || !LP.factory;
    refreshBtn.classList.toggle("busy", state.loading);

    pill.className = "activity-live-pill";
    if (!LP.factory) {
      pill.textContent = "Not live yet";
    } else if (state.loading) {
      pill.classList.add("is-loading");
      pill.textContent = state.hasLoaded ? "Refreshing…" : "Loading…";
    } else if (state.error) {
      pill.classList.add("is-error");
      pill.textContent = "Sync error";
    } else if (state.partial) {
      pill.classList.add("is-partial");
      pill.textContent = state.block ? `Partial · Block ${fmtBlock(state.block)}` : "Partial feed";
    } else if (state.hasLoaded) {
      pill.classList.add("is-live");
      pill.textContent = state.block ? `Live · Block ${fmtBlock(state.block)}` : "Live";
    } else {
      pill.classList.add("is-loading");
      pill.textContent = "Loading…";
    }

    lastUpdated.textContent = !LP.factory ? "Factory not configured" : fmtUpdatedAgo(state.lastUpdatedAt);
    if (!LP.factory || state.unavailable) {
      autoNote.textContent = "Auto-refresh: off";
    } else if (document.hidden) {
      autoNote.textContent = "Auto-refresh: paused (hidden tab)";
    } else {
      autoNote.textContent = "Auto-refresh: 30s";
    }
  }

  function renderSummary() {
    let mints = 0;
    let launches = 0;
    for (const item of state.items) {
      if (item.type === "mint") mints++;
      else if (item.type === "launch") launches++;
    }
    const total = state.items.length;

    $("countAll").textContent = String(total);
    $("countMint").textContent = String(mints);
    $("countLaunch").textContent = String(launches);

    if (!state.hasLoaded) {
      $("statTotal").textContent = "—";
      $("statMints").textContent = "—";
      $("statLaunches").textContent = "—";
      $("statBlock").textContent = "—";
      return;
    }

    $("statTotal").textContent = total.toLocaleString("en-US");
    $("statMints").textContent = mints.toLocaleString("en-US");
    $("statLaunches").textContent = launches.toLocaleString("en-US");
    $("statBlock").textContent = fmtBlock(state.block);
  }

  function buildRow(item) {
    const isMint = item.type === "mint";
    const colLabel = item.name || (item.collection ? LP.short(item.collection) : "Collection");

    const avatar = el("div", { className: "media activity-avatar", "aria-hidden": "true" });
    LP.monogram(avatar, colLabel, item.collection || colLabel);

    const typeChip = el("span", {
      className: `chip ${isMint ? "chip-mint" : "chip-launch"}`,
      text: isMint ? "Mint" : "Launch",
    });

    const colNode = item.collection
      ? el("a", {
          className: "activity-collection",
          href: `collection.html?c=${encodeURIComponent(item.collection)}`,
          text: colLabel,
        })
      : el("span", { className: "activity-collection", text: colLabel });

    const amountNode = isMint && item.amount !== null
      ? el("span", { className: "activity-amount", text: LP.fmtToken(item.amount) })
      : null;

    const detailNodes = [];
    if (isMint) {
      detailNodes.push(el("span", { className: "activity-detail-item", text: fmtMintDetail(item) }));
      if (item.buyer) {
        detailNodes.push(el("span", { className: "activity-detail-item" },
          el("span", { className: "activity-detail-label", text: "Buyer" }),
          el("a", {
            className: "activity-addr",
            href: LP.explorerContract(item.buyer),
            target: "_blank",
            rel: "noopener noreferrer",
            text: LP.short(item.buyer),
          })));
      }
      if (item.creator) {
        detailNodes.push(el("span", { className: "activity-detail-item" },
          el("span", { className: "activity-detail-label", text: "Creator" }),
          el("a", {
            className: "activity-addr",
            href: `creator.html?a=${encodeURIComponent(item.creator)}`,
            text: LP.short(item.creator),
          })));
      }
    } else {
      detailNodes.push(el("span", { className: "activity-detail-item", text: "New collection launched" }));
      if (item.creator) {
        detailNodes.push(el("span", { className: "activity-detail-item" },
          el("span", { className: "activity-detail-label", text: "by" }),
          el("a", {
            className: "activity-addr",
            href: `creator.html?a=${encodeURIComponent(item.creator)}`,
            text: LP.short(item.creator),
          })));
      }
    }

    const iso = item.time > 0 ? safeIso(item.time) : "";
    const timeNode = iso
      ? el("time", {
          className: "activity-time",
          dateTime: iso,
          title: LP.fmtDate(item.time),
          dataset: { ts: String(item.time) },
          text: fmtRelativeTime(item.time),
        })
      : el("span", {
          className: "activity-time muted",
          text: "Time unknown",
        });

    const chainMeta = [];
    if (item.block > 0) {
      chainMeta.push(el("span", { text: `Block ${fmtBlock(item.block)}` }));
    }
    if (item.tx) {
      chainMeta.push(el("a", {
        className: "activity-tx",
        href: LP.explorerTx(item.tx),
        target: "_blank",
        rel: "noopener noreferrer",
        "aria-label": `View transaction ${LP.short(item.tx)} on explorer`,
        text: `${LP.short(item.tx)} ↗`,
      }));
    } else if (!isMint) {
      chainMeta.push(el("span", { className: "activity-tx-none", text: "Registry" }));
    }

    return el("li", { className: "activity-row", dataset: { type: item.type } },
      avatar,
      el("div", { className: "activity-main" },
        el("div", { className: "activity-head" }, typeChip, colNode, amountNode),
        el("div", { className: "activity-details" }, ...detailNodes)),
      el("div", { className: "activity-aside" },
        timeNode,
        chainMeta.length ? el("div", { className: "activity-chain-meta" }, ...chainMeta) : null));
  }

  function renderFeed() {
    const loadingEl = $("activityLoading");
    const feedEl = $("activityFeed");
    const emptyEl = $("activityEmpty");

    if (!LP.factory) {
      loadingEl.hidden = true;
      feedEl.hidden = true;
      emptyEl.hidden = false;
      emptyEl.replaceChildren(
        el("b", { text: "Live activity opens at launch" }),
        el("p", { text: "Once the launchpad factory is configured, new collections and STRK mints will stream here." }),
        el("div", { className: "row-wrap" },
          el("a", { className: "btn btn-ghost btn-sm", href: "index.html", text: "Back to home" })));
      return;
    }

    if (!state.hasLoaded && state.loading) {
      loadingEl.hidden = false;
      feedEl.hidden = true;
      emptyEl.hidden = true;
      return;
    }

    loadingEl.hidden = true;

    if (state.error && state.items.length === 0) {
      feedEl.hidden = true;
      emptyEl.hidden = false;
      emptyEl.replaceChildren(
        el("b", { text: "Could not load live activity" }),
        el("p", { text: state.error }),
        el("div", { className: "row-wrap" },
          el("button", { className: "btn btn-primary btn-sm", type: "button", text: "Retry", on: { click: () => refresh("manual") } }),
          el("a", { className: "btn btn-ghost btn-sm", href: "index.html#explore", text: "Explore collections" })));
      return;
    }

    const list = filteredItems();
    if (list.length === 0) {
      feedEl.hidden = true;
      emptyEl.hidden = false;
      if (state.items.length === 0) {
        emptyEl.replaceChildren(
          el("b", { text: "No recent activity yet" }),
          el("p", { text: "New collection launches and paid STRK mints will appear here automatically." }),
          el("div", { className: "row-wrap" },
            el("a", { className: "btn btn-primary btn-sm", href: "create.html", text: "Launch a collection" }),
            el("a", { className: "btn btn-ghost btn-sm", href: "index.html#explore", text: "Explore drops" })));
      } else {
        const label = state.filter === "mint" ? "mints" : "launches";
        emptyEl.replaceChildren(
          el("b", { text: `No recent ${label}` }),
          el("p", { text: `There are no ${label} in the current activity window.` }),
          el("div", { className: "row-wrap" },
            el("button", { className: "btn btn-ghost btn-sm", type: "button", text: "Show all activity", on: { click: () => setFilter("all") } })));
      }
      return;
    }

    emptyEl.hidden = true;
    feedEl.hidden = false;
    feedEl.replaceChildren(...list.map(buildRow));
  }

  function render() {
    renderBanners();
    renderStatusBar();
    renderSummary();
    renderFeed();
  }

  function refreshTimestampsOnly() {
    if (document.hidden) return;
    if (state.lastUpdatedAt) {
      $("lastUpdated").textContent = fmtUpdatedAgo(state.lastUpdatedAt);
    }
    const feedEl = $("activityFeed");
    if (!feedEl || feedEl.hidden) return;
    feedEl.querySelectorAll("time[data-ts]").forEach((node) => {
      const ts = toPositiveInt(node.dataset.ts);
      if (ts) node.textContent = fmtRelativeTime(ts);
    });
  }

  // ------------------------------------------------------------------
  // Data fetching & auto-refresh lifecycle
  // ------------------------------------------------------------------
  function clearTimers() {
    if (state.refreshTimer) {
      clearTimeout(state.refreshTimer);
      state.refreshTimer = 0;
    }
  }

  function scheduleRefresh(delayMs = REFRESH_MS) {
    clearTimers();
    if (!LP.factory || state.unavailable || document.hidden) {
      renderStatusBar();
      return;
    }
    state.refreshTimer = setTimeout(() => {
      state.refreshTimer = 0;
      if (!document.hidden) refresh("auto");
    }, delayMs);
    renderStatusBar();
  }

  function startTick() {
    if (state.tickTimer) clearInterval(state.tickTimer);
    if (document.hidden) return;
    state.tickTimer = setInterval(refreshTimestampsOnly, TICK_MS);
  }

  function stopTick() {
    if (state.tickTimer) {
      clearInterval(state.tickTimer);
      state.tickTimer = 0;
    }
  }

  async function refresh() {
    if (!LP.factory) {
      render();
      return;
    }
    if (!window.SQEvents || typeof window.SQEvents.recent !== "function") {
      state.unavailable = true;
      state.error = "The activity event module (SQEvents) is not available.";
      clearTimers();
      render();
      return;
    }
    state.unavailable = false;
    if (state.loading) return;

    clearTimers();
    state.loading = true;
    const seq = ++state.seq;
    renderStatusBar();
    if (!state.hasLoaded) renderFeed();

    try {
      const res = await window.SQEvents.recent();
      if (seq !== state.seq) return;
      if (!res || typeof res !== "object") throw new Error("Invalid activity response");

      const rawItems = Array.isArray(res.items) ? res.items : [];
      state.items = rawItems.map(normalizeItem).filter(Boolean);
      state.partial = Boolean(res.partial);
      state.block = toPositiveInt(res.block);
      state.error = "";
      state.hasLoaded = true;
      state.lastUpdatedAt = Date.now();
    } catch (e) {
      if (seq !== state.seq) return;
      console.warn("activity refresh failed", e);
      state.error = "Starknet could not be reached right now.";
    } finally {
      if (seq === state.seq) {
        state.loading = false;
        render();
        scheduleRefresh(REFRESH_MS);
      }
    }
  }

  function setFilter(next) {
    const valid = next === "mint" || next === "launch" ? next : "all";
    state.filter = valid;
    $("activityFilters").querySelectorAll("[data-filter]").forEach((btn) => {
      const active = btn.dataset.filter === valid;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    renderFeed();
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  function init() {
    LP.initChrome();

    const initialType = LP.getParam("type");
    if (initialType === "mint" || initialType === "launch") {
      setFilter(initialType);
    }

    $("activityFilters").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-filter]");
      if (btn) setFilter(btn.dataset.filter);
    });

    $("refreshBtn").addEventListener("click", () => {
      refresh("manual");
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        clearTimers();
        stopTick();
        renderStatusBar();
      } else {
        startTick();
        refreshTimestampsOnly();
        if (!state.loading && LP.factory && !state.unavailable) {
          const elapsed = state.lastUpdatedAt ? Date.now() - state.lastUpdatedAt : REFRESH_MS;
          if (!state.hasLoaded || state.error || elapsed >= REFRESH_MS) {
            refresh("visible");
          } else {
            scheduleRefresh(Math.max(1000, REFRESH_MS - elapsed));
          }
        }
      }
    });

    window.addEventListener("pagehide", () => {
      clearTimers();
      stopTick();
    });

    startTick();
    refresh("init");
  }

  init();
})();
