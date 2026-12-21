/* My NFTs (Phase 2): lists ERC-721 tokens currently held by the connected wallet
 * across StarkQuanta factory collections.
 *
 * Strategy:
 *   1. Read platform_info.count and walk collections_page newest-first (bounded).
 *   2. Skip hidden collections and wrong-token / wrong-factory collections (LP.tokenOk).
 *   3. Batch balance_of(account) across collections with minted > 0.
 *   4. For collections with balance > 0, scan owner_of newest-first in chunks,
 *      stopping immediately once found === balance (bounded and cancellable).
 *   5. Render paginated cards (PAGE_SIZE) and hydrate token_uri + metadata JSON lazily
 *      only for rendered/visible cards.
 */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  // Bounded scan & UI parameters
  const REG_CHUNK = 100;             // registry rows per collections_page call
  const DETAIL_BATCH = 24;           // collections detailed per round
  const OWNER_CHUNK = 40;            // owner_of calls per rpcMany round
  const MAX_COLLECTIONS_SCAN = 400;  // max non-hidden collections checked in one scan
  const MAX_OWNER_SCANS_COL = 2000;  // max owner_of checks per collection
  const MAX_OWNER_SCANS_ALL = 8000;  // global owner_of safety budget per scan
  const PAGE_SIZE = 24;              // NFT cards per page / Load more
  const META_BATCH = 24;             // max token_uri calls per lazy flush
  const META_CONCURRENCY = 4;        // concurrent metadata JSON fetches

  const st = {
    scanId: 0,
    scanning: false,
    cancelled: false,
    loadedFor: "",
    lastAccount: "",
    lastChainOk: true,
    totalRegistry: 0,
    totalToScan: 0,
    scannedCollections: 0,
    items: [],                       // [{ key, collection, tokenId, uri, meta, metaState }]
    heldCollections: new Map(),      // address -> { collection, balance, found }
    selectedCollection: "all",
    shown: PAGE_SIZE,
    cards: new Map(),                // key -> { el, img, media, titleEl, noteEl, item }
    banners: [],                     // active banner specs
    scanStats: null,                 // partial-failure & cap counters for current scan
    hadFatalError: false,
  };

  // Lazy metadata queue + IntersectionObserver
  let metaObserver = null;
  let metaQueue = [];
  let metaFlushTimer = 0;

  function resetMetaLoader() {
    clearTimeout(metaFlushTimer);
    metaFlushTimer = 0;
    metaQueue = [];
    if (metaObserver) {
      try { metaObserver.disconnect(); } catch (_) {}
      metaObserver = null;
    }
    if (typeof IntersectionObserver === "function") {
      metaObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const cardEl = entry.target;
          const key = cardEl.dataset.key;
          if (metaObserver) metaObserver.unobserve(cardEl);
          const ref = key ? st.cards.get(key) : null;
          if (ref) enqueueMeta(ref.item);
        }
      }, { rootMargin: "220px 0px" });
    }
  }

  function enqueueMeta(item) {
    if (!item || item.metaState !== "idle") return;
    item.metaState = "queued";
    metaQueue.push(item);
    if (!metaFlushTimer) {
      metaFlushTimer = setTimeout(() => {
        metaFlushTimer = 0;
        flushMetaQueue(st.scanId);
      }, 40);
    }
  }

  async function flushMetaQueue(runId) {
    if (!metaQueue.length || runId !== st.scanId) {
      metaQueue = [];
      return;
    }
    const batch = metaQueue.splice(0, META_BATCH).filter((it) => it.metaState === "queued");
    if (metaQueue.length && runId === st.scanId) {
      metaFlushTimer = setTimeout(() => {
        metaFlushTimer = 0;
        flushMetaQueue(runId);
      }, 40);
    }
    if (!batch.length) return;

    const needUri = batch.filter((it) => !it.uri);
    if (needUri.length) {
      try {
        const res = await LP.rpcMany(
          "starknet_call",
          needUri.map((it) => LP.callReq(it.collection.address, LP.SEL.token_uri, [LP.toHex(it.tokenId), "0x0"])),
        );
        if (runId !== st.scanId) return;
        needUri.forEach((it, idx) => {
          const slot = res[idx];
          const uri = slot && slot.result ? LP.decodeByteArray(slot.result) : "";
          it.uri = uri || "";
        });
      } catch (_) {
        if (runId !== st.scanId) return;
      }
    }

    let cursor = 0;
    const worker = async () => {
      while (cursor < batch.length) {
        if (runId !== st.scanId) return;
        const item = batch[cursor++];
        item.metaState = "loading";
        let meta = null;
        if (item.uri) {
          try {
            meta = LP.parseTokenMeta(await LP.fetchJson(item.uri));
          } catch (_) {
            meta = null;
          }
        }
        if (runId !== st.scanId) return;
        item.meta = meta;
        item.metaState = meta ? "loaded" : "failed";
        paintCardMeta(item);
      }
    };
    await Promise.all(Array.from({ length: Math.min(META_CONCURRENCY, batch.length) }, worker));
  }

  // ------------------------------------------------------------------
  // Banners & Gate UI
  // ------------------------------------------------------------------
  function renderBanners(list) {
    st.banners = list || [];
    const box = $("banners");
    if (!st.banners.length) {
      box.replaceChildren();
      return;
    }
    box.replaceChildren(...st.banners.map((b) => {
      const actionWrap = b.action
        ? el("div", { className: "row-wrap" },
            el("button", { type: "button", className: "btn btn-sm " + (b.action.primary ? "btn-primary" : "btn-ghost"), text: b.action.label, on: { click: b.action.onClick } }))
        : null;
      return el("div", { className: "banner banner-" + b.kind },
        el("span", { className: "icon", text: b.kind === "ok" ? "✓" : b.kind === "info" ? "i" : "!" }),
        el("div", null,
          el("b", { text: b.title }),
          el("p", { text: b.text }),
          actionWrap));
    }));
  }

  function showGate(eyebrow, title, desc, btnLabel, onClick) {
    $("gateEyebrow").textContent = eyebrow;
    $("gateTitle").textContent = title;
    $("gateDesc").textContent = desc;
    const btn = $("gateBtn");
    if (btnLabel && onClick) {
      btn.textContent = btnLabel;
      btn.hidden = false;
      btn.onclick = onClick;
    } else {
      btn.hidden = true;
      btn.onclick = null;
    }
    $("gatePanel").hidden = false;
  }

  function hideGate() {
    $("gatePanel").hidden = true;
  }

  // ------------------------------------------------------------------
  // Progress & Stats
  // ------------------------------------------------------------------
  function setProgress(visible, text, detail, pct) {
    const panel = $("progressPanel");
    panel.hidden = !visible;
    if (!visible) return;
    $("progressText").textContent = text || "Scanning…";
    $("progressDetail").textContent = detail || "";
    const clamped = Math.max(0, Math.min(100, Math.round(pct || 0)));
    $("scanProgressFill").style.width = clamped + "%";
    $("scanProgressBar").setAttribute("aria-valuenow", String(clamped));
  }

  function renderStats() {
    const ready = !!(LP.factory && LP.wallet.account && LP.wallet.chainOk);
    $("portfolioStats").hidden = !ready;
    $("refreshBtn").hidden = !ready;
    if (!ready) return;

    $("statNfts").textContent = st.items.length.toLocaleString("en-US");
    $("statCollections").textContent = st.heldCollections.size.toLocaleString("en-US");
    $("statScanned").textContent = st.totalToScan > 0
      ? `${st.scannedCollections.toLocaleString("en-US")} / ${st.totalToScan.toLocaleString("en-US")}`
      : st.scanning ? "…" : "0";

    const walletEl = $("statWallet");
    if (walletEl.dataset.addr !== LP.wallet.account) {
      walletEl.dataset.addr = LP.wallet.account;
      walletEl.replaceChildren(
        el("span", { text: LP.short(LP.wallet.account) }),
        LP.copyButton(LP.wallet.account),
      );
    }

    const rBtn = $("refreshBtn");
    rBtn.disabled = st.scanning;
    rBtn.classList.toggle("busy", st.scanning);
  }

  // ------------------------------------------------------------------
  // Filter controls
  // ------------------------------------------------------------------
  function renderFilters() {
    const ready = !!(LP.factory && LP.wallet.account && LP.wallet.chainOk);
    const showToolbar = ready && (st.items.length > 0 || st.scanning);
    $("portfolioToolbar").hidden = !showToolbar;

    const sel = $("collectionFilter");
    const held = [...st.heldCollections.values()];
    if (st.selectedCollection !== "all" && !st.heldCollections.has(st.selectedCollection)) {
      st.selectedCollection = "all";
    }

    const opts = [
      el("option", { value: "all", text: `All collections (${st.items.length})` }),
      ...held.map((h) => el("option", {
        value: h.collection.address,
        text: `${h.collection.name || LP.short(h.collection.address)} (${h.found})`,
      })),
    ];
    sel.replaceChildren(...opts);
    sel.value = st.selectedCollection;

    const chips = $("collectionChips");
    if (ready && held.length > 1) {
      chips.hidden = false;
      const makeChip = (value, label, count) => {
        const active = st.selectedCollection === value;
        return el("button", {
          type: "button",
          className: "portfolio-chip-btn" + (active ? " is-active" : ""),
          dataset: { collection: value },
          "aria-pressed": String(active),
          on: {
            click: () => {
              st.selectedCollection = value;
              st.shown = PAGE_SIZE;
              renderFilters();
              renderGrid();
            },
          },
        },
        el("span", { className: "portfolio-chip-name", text: label }),
        el("span", { className: "portfolio-chip-count", text: String(count) }));
      };
      chips.replaceChildren(
        makeChip("all", "All", st.items.length),
        ...held.map((h) => makeChip(h.collection.address, h.collection.name || LP.short(h.collection.address), h.found)),
      );
    } else {
      chips.hidden = true;
      chips.replaceChildren();
    }
  }

  // ------------------------------------------------------------------
  // NFT cards & Grid rendering
  // ------------------------------------------------------------------
  function filteredItems() {
    if (st.selectedCollection === "all") return st.items;
    return st.items.filter((it) => it.collection.address === st.selectedCollection);
  }

  function paintCardMeta(item) {
    const ref = st.cards.get(item.key);
    if (!ref) return;
    const colName = item.collection.name || LP.short(item.collection.address);
    if (item.metaState === "loaded" && item.meta) {
      const displayName = item.meta.name || `${colName} #${item.tokenId}`;
      ref.titleEl.textContent = displayName;
      ref.img.alt = displayName;
      ref.noteEl.hidden = true;
      if (item.meta.images && item.meta.images.length) {
        LP.setImage(ref.img, item.meta.images);
      } else {
        ref.media.classList.add("broken");
      }
    } else if (item.metaState === "failed") {
      ref.titleEl.textContent = `${colName} #${item.tokenId}`;
      ref.noteEl.textContent = "Metadata unavailable";
      ref.noteEl.hidden = false;
      ref.media.classList.add("broken");
    }
  }

  function cardFor(item) {
    let ref = st.cards.get(item.key);
    if (ref) return ref.el;

    const col = item.collection;
    const colName = col.name || LP.short(col.address);
    const href = `collection.html?c=${col.address}&token=${item.tokenId}`;

    const img = el("img", { alt: `${colName} #${item.tokenId}`, loading: "lazy", decoding: "async" });
    const media = el("div", { className: "media" }, img);
    LP.monogram(media, colName, col.address);

    const titleEl = el("h3", { className: "portfolio-token-title", text: `${colName} #${item.tokenId}` });
    const noteEl = el("span", { className: "portfolio-meta-note", hidden: true });

    const card = el("a", {
      className: "portfolio-card",
      href,
      dataset: {
        key: item.key,
        collection: col.address,
        tokenId: String(item.tokenId),
      },
    },
    media,
    el("div", { className: "portfolio-card-body" },
      el("div", { className: "portfolio-col-row" },
        el("span", { className: "portfolio-col-name", text: colName }),
        LP.trustChip(col.entry)),
      titleEl,
      noteEl,
      el("div", { className: "portfolio-card-foot" },
        el("span", { className: "mono", text: "#" + item.tokenId }),
        el("span", { className: "portfolio-card-cta", text: "View →" }))));

    ref = { el: card, img, media, titleEl, noteEl, item };
    st.cards.set(item.key, ref);

    if (item.metaState === "loaded" || item.metaState === "failed") {
      paintCardMeta(item);
    } else if (metaObserver) {
      metaObserver.observe(card);
    } else {
      enqueueMeta(item);
    }
    return card;
  }

  function skeletons(n) {
    return Array.from({ length: n }, () =>
      el("div", { className: "portfolio-card skeleton", "aria-hidden": "true" },
        el("div", { className: "media" }),
        el("div", { className: "portfolio-card-body" })));
  }

  function showEmptyMessage(text, showExplore) {
    const box = $("portfolioMsg");
    $("portfolioMsgText").textContent = text || "";
    $("portfolioMsgActions").hidden = !showExplore;
    box.hidden = !text;
  }

  function renderGrid() {
    const ready = !!(LP.factory && LP.wallet.account && LP.wallet.chainOk);
    const grid = $("nftGrid");
    const moreWrap = $("moreWrap");
    const countEl = $("resultCount");

    if (!ready) {
      grid.replaceChildren();
      moreWrap.hidden = true;
      showEmptyMessage("", false);
      return;
    }

    const list = filteredItems();
    const visible = list.slice(0, st.shown);

    if (st.scanning && !st.items.length) {
      grid.replaceChildren(...skeletons(6));
      countEl.textContent = "Scanning…";
      moreWrap.hidden = true;
      showEmptyMessage("", false);
      return;
    }

    if (!list.length) {
      grid.replaceChildren();
      countEl.textContent = "0 NFTs";
      moreWrap.hidden = true;
      if (st.hadFatalError) {
        showEmptyMessage("Could not load your NFTs right now. Click Refresh to try again.", false);
      } else if (st.scanStats && Object.values(st.scanStats).some(value => Array.isArray(value) ? value.length : value)) {
        showEmptyMessage("No NFTs found in the completed checks. Some holdings may be missing.", false);
      } else if (st.totalRegistry === 0) {
        showEmptyMessage("No collections have been launched on this platform yet.", true);
      } else if (st.selectedCollection !== "all") {
        showEmptyMessage("No NFTs found in this collection.", false);
      } else if (st.cancelled) {
        showEmptyMessage("Scan stopped before any NFTs were found. Click Refresh to scan again.", false);
      } else {
        showEmptyMessage("This wallet does not hold any StarkQuanta NFTs yet.", true);
      }
      return;
    }

    showEmptyMessage("", false);
    grid.replaceChildren(...visible.map(cardFor));

    const remaining = list.length - visible.length;
    countEl.textContent = st.selectedCollection === "all"
      ? `Showing ${visible.length.toLocaleString("en-US")} of ${list.length.toLocaleString("en-US")} NFT${list.length === 1 ? "" : "s"}`
      : `Showing ${visible.length.toLocaleString("en-US")} of ${list.length.toLocaleString("en-US")} in selected collection`;

    moreWrap.hidden = remaining <= 0;
    if (remaining > 0) {
      $("loadMoreBtn").textContent = `Load more (${remaining.toLocaleString("en-US")} more)`;
    }
  }

  // ------------------------------------------------------------------
  // Partial-failure & completion banner summary
  // ------------------------------------------------------------------
  function updateSummaryBanners() {
    const banners = [];
    const s = st.scanStats;
    if (!s) {
      renderBanners([]);
      return;
    }
    if (st.cancelled) {
      banners.push({
        kind: "info",
        title: "Scan stopped early",
        text: `Showing ${st.items.length.toLocaleString("en-US")} NFT${st.items.length === 1 ? "" : "s"} found before stopping. Click Refresh to run a full scan.`,
        action: { label: "Refresh", primary: false, onClick: () => startScan() },
      });
    }

    if (st.hadFatalError && !st.items.length) {
      banners.push({
        kind: "warn",
        title: "Network unreachable",
        text: "Starknet could not be reached. Check your connection and try again.",
        action: { label: "Retry", primary: true, onClick: () => startScan() },
      });
      renderBanners(banners);
      return;
    }

    const failParts = [];
    if (s.failedPages > 0) failParts.push(`${s.failedPages} registry page${s.failedPages === 1 ? "" : "s"}`);
    if (s.failedDetails > 0) failParts.push(`${s.failedDetails} collection${s.failedDetails === 1 ? "" : "s"}`);
    if (s.failedBalances > 0) failParts.push(`${s.failedBalances} balance check${s.failedBalances === 1 ? "" : "s"}`);
    if (s.failedOwnerChunks > 0) failParts.push(`${s.failedOwnerChunks} ownership batch${s.failedOwnerChunks === 1 ? "" : "es"}`);
    if (failParts.length) {
      banners.push({
        kind: "warn",
        title: "Partial results",
        text: `Some Starknet reads failed (${failParts.join(", ")}). Displayed NFTs are verified on-chain; click Refresh to retry missing checks.`,
        action: { label: "Retry scan", primary: false, onClick: () => startScan() },
      });
    }

    const capParts = [];
    if (s.hitRegistryCap) capParts.push(`latest ${MAX_COLLECTIONS_SCAN} platform collections`);
    if (s.cappedCollections.length > 0) {
      const names = s.cappedCollections.slice(0, 3).join(", ");
      const extra = s.cappedCollections.length > 3 ? ` (+${s.cappedCollections.length - 3} more)` : "";
      capParts.push(`latest ${MAX_OWNER_SCANS_COL.toLocaleString("en-US")} tokens in ${names}${extra}`);
    }
    if (s.hitGlobalOwnerCap) capParts.push(`global check budget of ${MAX_OWNER_SCANS_ALL.toLocaleString("en-US")} tokens`);
    if (capParts.length) {
      banners.push({
        kind: "info",
        title: "Some older NFTs may be missing",
        action: { label: "Run full scan", primary: false, onClick: () => startScan(true) },
        text: `This scan covered the ${capParts.join(" and ")}. A full scan can take several minutes and can be stopped at any time.`,
      });
    }

    renderBanners(banners);
  }

  // ------------------------------------------------------------------
  // Core scanner: paged registry -> skip hidden & wrong-token -> balance_of -> chunked owner_of newest-first
  // ------------------------------------------------------------------
  function clearPortfolioData() {
    st.items = [];
    st.heldCollections.clear();
    st.cards.clear();
    st.totalRegistry = 0;
    st.totalToScan = 0;
    st.scannedCollections = 0;
    st.shown = PAGE_SIZE;
    st.scanStats = null;
    st.hadFatalError = false;
    resetMetaLoader();
  }

  async function startScan(full = false) {
    const maxCollections = full ? Infinity : MAX_COLLECTIONS_SCAN;
    const maxPerCollection = full ? Infinity : MAX_OWNER_SCANS_COL;
    const maxOwners = full ? Infinity : MAX_OWNER_SCANS_ALL;
    if (!LP.factory || !LP.wallet.account || !LP.wallet.chainOk) return;
    const account = LP.wallet.account;
    const runId = ++st.scanId;

    const prevSelected = st.selectedCollection;
    clearPortfolioData();
    st.selectedCollection = prevSelected;
    st.scanning = true;
    st.cancelled = false;
    st.loadedFor = account;

    const stats = {
      failedPages: 0,
      failedDetails: 0,
      failedBalances: 0,
      failedOwnerChunks: 0,
      hitRegistryCap: false,
      hitGlobalOwnerCap: false,
      cappedCollections: [],
    };
    st.scanStats = stats;

    const isStale = () => runId !== st.scanId || st.cancelled || LP.wallet.account !== account || !LP.wallet.chainOk;

    renderBanners([]);
    hideGate();
    renderStats();
    renderFilters();
    renderGrid();
    setProgress(true, "Loading platform registry…", "", 4);

    // 1. Platform info
    let platform;
    try {
      platform = await LP.loadPlatform();
    } catch (e) {
      if (runId !== st.scanId) return;
      console.warn("portfolio: loadPlatform failed", e);
      st.scanning = false;
      st.hadFatalError = true;
      setProgress(false);
      renderStats();
      renderFilters();
      renderGrid();
      renderBanners([{
        kind: "warn",
        title: "Network unreachable",
        text: "Starknet could not be reached. Check your connection and try again.",
        action: { label: "Retry", primary: true, onClick: () => startScan() },
      }]);
      return;
    }
    if (isStale()) return finishScan(runId);

    st.totalRegistry = platform ? platform.count : 0;
    renderStats();
    if (!st.totalRegistry) {
      return finishScan(runId);
    }

    // 2. Walk registry newest-first in pages, skipping hidden entries
    const visibleEntries = [];
    let nextIdx = st.totalRegistry - 1;
    let pagesRead = 0;

    while (nextIdx >= 0 && visibleEntries.length < maxCollections) {
      if (isStale()) return finishScan(runId);
      const start = Math.max(0, nextIdx - REG_CHUNK + 1);
      const count = nextIdx - start + 1;
      try {
        const page = await LP.loadEntries(start, count);
        if (isStale()) return finishScan(runId);
        if (page.length !== count) stats.failedPages++;
        page.reverse(); // newest first
        for (const entry of page) {
          if (entry.hidden) continue;
          visibleEntries.push(entry);
          if (visibleEntries.length >= maxCollections) {
            if (start > 0 || entry.index > 0) stats.hitRegistryCap = true;
            break;
          }
        }
        pagesRead++;
      } catch (e) {
        if (isStale()) return finishScan(runId);
        console.warn("portfolio: registry page failed", start, count, e);
        stats.failedPages++;
      }
      nextIdx = start - 1;
      const walked = st.totalRegistry - 1 - nextIdx;
      const pct = Math.min(20, Math.round((walked / Math.max(1, Math.min(st.totalRegistry, maxCollections))) * 20));
      setProgress(true, "Loading platform collections…", `${visibleEntries.length} listed`, pct);
    }

    if (pagesRead === 0 && stats.failedPages > 0) {
      st.hadFatalError = true;
      return finishScan(runId);
    }

    if (!visibleEntries.length) {
      return finishScan(runId);
    }

    // 3. Process collections in batches: load details -> skip wrong-token -> batch balance_of -> scan owner_of
    let totalOwnerScans = 0;
    const totalCols = visibleEntries.length;
    st.totalToScan = totalCols;
    renderStats();

    for (let offset = 0; offset < totalCols; offset += DETAIL_BATCH) {
      if (isStale()) return finishScan(runId);
      const entryBatch = visibleEntries.slice(offset, offset + DETAIL_BATCH);
      const pctBase = 20 + Math.round((offset / totalCols) * 75);
      setProgress(
        true,
        "Checking collections…",
        `${Math.min(offset + entryBatch.length, totalCols)} / ${totalCols} · ${st.items.length} NFT${st.items.length === 1 ? "" : "s"} found`,
        pctBase,
      );

      let details;
      try {
        details = await LP.loadCollections(entryBatch.map((e) => e.collection));
      } catch (e) {
        if (isStale()) return finishScan(runId);
        console.warn("portfolio: loadCollections batch failed", e);
        stats.failedDetails += entryBatch.length;
        st.scannedCollections += entryBatch.length;
        renderStats();
        continue;
      }
      if (isStale()) return finishScan(runId);

      const eligible = [];
      for (let i = 0; i < entryBatch.length; i++) {
        const entry = entryBatch[i];
        const d = details[i];
        st.scannedCollections++;
        if (!d || !d.info) {
          stats.failedDetails++;
          continue;
        }
        // Skip wrong payment token / wrong factory collections
        if (!LP.tokenOk(d.info)) continue;
        // Skip collections with 0 minted tokens
        if (d.info.minted <= 0n) continue;
        eligible.push({ entry, ...d });
      }
      renderStats();

      if (!eligible.length) continue;

      // Batch balance_of(account) across all eligible collections in this round
      let balRes;
      try {
        balRes = await LP.rpcMany(
          "starknet_call",
          eligible.map((col) => LP.callReq(col.address, LP.SEL.balance_of, [account])),
        );
      } catch (e) {
        if (isStale()) return finishScan(runId);
        console.warn("portfolio: balance_of batch failed", e);
        stats.failedBalances += eligible.length;
        continue;
      }
      if (isStale()) return finishScan(runId);

      const heldInBatch = [];
      for (let i = 0; i < eligible.length; i++) {
        const slot = balRes[i];
        if (!slot || !slot.result || slot.result.length < 2) {
          stats.failedBalances++;
          continue;
        }
        const bal = LP.u256(slot.result[0], slot.result[1]);
        if (bal > 0n) {
          heldInBatch.push({ col: eligible[i], balance: bal });
        }
      }

      // 4. For each collection where wallet holds > 0 NFTs, scan owner_of newest-first in chunks
      for (const { col, balance } of heldInBatch) {
        if (isStale()) return finishScan(runId);
        if (totalOwnerScans >= maxOwners) {
          stats.hitGlobalOwnerCap = true;
          break;
        }

        const minted = Number(col.info.minted);
        const target = Math.min(minted, balance > BigInt(Number.MAX_SAFE_INTEGER) ? minted : Number(balance));
        if (target <= 0 || minted <= 0) continue;

        let foundInCol = 0;
        let checkedInCol = 0;
        let colChunkFailed = false;
        const colName = col.name || LP.short(col.address);

        for (let hi = minted; hi >= 1 && foundInCol < target; hi -= OWNER_CHUNK) {
          if (isStale()) return finishScan(runId);
          if (checkedInCol >= maxPerCollection) {
            stats.cappedCollections.push(colName);
            break;
          }
          if (totalOwnerScans >= maxOwners) {
            stats.hitGlobalOwnerCap = true;
            break;
          }

          const remainingBudget = Math.min(
            OWNER_CHUNK,
            maxPerCollection - checkedInCol,
            maxOwners - totalOwnerScans,
          );
          const lo = Math.max(1, hi - remainingBudget + 1);
          const chunkIds = [];
          for (let id = hi; id >= lo; id--) chunkIds.push(id);

          setProgress(
            true,
            `Scanning ${colName}…`,
            `${foundInCol} / ${target} held · ${st.items.length} total NFT${st.items.length === 1 ? "" : "s"}`,
            Math.min(98, pctBase + 3),
          );

          let ownerRes;
          try {
            ownerRes = await LP.rpcMany(
              "starknet_call",
              chunkIds.map((id) => LP.callReq(col.address, LP.SEL.owner_of, [LP.toHex(id), "0x0"])),
            );
          } catch (e) {
            if (isStale()) return finishScan(runId);
            console.warn("portfolio: owner_of chunk failed", col.address, hi, lo, e);
            stats.failedOwnerChunks++;
            colChunkFailed = true;
            checkedInCol += chunkIds.length;
            totalOwnerScans += chunkIds.length;
            continue;
          }
          if (isStale()) return finishScan(runId);

          let addedHere = 0;
          let slotFailedHere = false;
          for (let k = 0; k < chunkIds.length; k++) {
            const r = ownerRes[k];
            if (!r || !r.result || !r.result[0]) {
              slotFailedHere = true;
              continue;
            }
            const owner = LP.addr64(r.result[0]);
            if (LP.sameAddr(owner, account)) {
              const tokenId = chunkIds[k];
              const key = `${col.address}:${tokenId}`;
              st.items.push({
                key,
                collection: col,
                tokenId,
                uri: "",
                meta: null,
                metaState: "idle",
              });
              foundInCol++;
              addedHere++;
              if (foundInCol >= target) break;
            }
          }

          if (slotFailedHere && foundInCol < target) {
            stats.failedOwnerChunks++;
            colChunkFailed = true;
          }

          checkedInCol += chunkIds.length;
          totalOwnerScans += chunkIds.length;

          if (addedHere > 0) {
            st.heldCollections.set(col.address, { collection: col, balance, found: foundInCol });
            renderStats();
            renderFilters();
            renderGrid();
          }

          // Stop immediately once found === balance_of
          if (foundInCol >= target) break;
        }

        // If balance_of was > 0 but we hit a cap before finding all tokens, keep accurate progress info
        if (!colChunkFailed && foundInCol < target && checkedInCol >= maxPerCollection && !stats.cappedCollections.includes(colName)) {
          stats.cappedCollections.push(colName);
        }
      }
    }

    finishScan(runId);
  }

  function finishScan(runId) {
    if (runId !== st.scanId) return;
    st.scanning = false;
    setProgress(false);
    renderStats();
    renderFilters();
    renderGrid();
    updateSummaryBanners();
  }

  function cancelScan() {
    if (!st.scanning) return;
    st.cancelled = true;
    st.scanning = false;
    setProgress(false);
    renderStats();
    renderFilters();
    renderGrid();
    updateSummaryBanners();
  }

  // ------------------------------------------------------------------
  // Wallet & lifecycle synchronization
  // ------------------------------------------------------------------
  function syncWalletState() {
    const account = LP.wallet.account || "";
    const chainOk = !!LP.wallet.chainOk;

    if (!LP.factory) {
      st.scanId++;
      st.scanning = false;
      clearPortfolioData();
      setProgress(false);
      renderBanners([]);
      renderStats();
      renderFilters();
      renderGrid();
      showGate("Not deployed", "Launchpad not live yet", "The launchpad factory has not been configured on this site yet.", "", null);
      return;
    }

    if (!account) {
      st.scanId++;
      st.scanning = false;
      st.loadedFor = "";
      st.selectedCollection = "all";
      clearPortfolioData();
      setProgress(false);
      renderBanners([]);
      renderStats();
      renderFilters();
      renderGrid();
      showGate(
        "Wallet required",
        "Connect your wallet",
        "Connect a Starknet wallet to view the NFTs you currently hold across StarkQuanta collections.",
        "Connect wallet",
        () => LP.openWalletDialog(),
      );
      return;
    }

    if (!chainOk) {
      st.scanId++;
      st.scanning = false;
      st.loadedFor = "";
      clearPortfolioData();
      setProgress(false);
      renderStats();
      renderFilters();
      renderGrid();
      const targetNet = LP.NETWORK_NAMES[LP.network] || "Starknet";
      renderBanners([{
        kind: "warn",
        title: "Wrong network",
        text: `Your wallet is connected to a different Starknet network. Switch to ${targetNet} to load your NFTs.`,
        action: { label: `Switch to ${targetNet}`, primary: true, onClick: () => LP.switchChain() },
      }]);
      showGate(
        "Network mismatch",
        `Switch to ${targetNet}`,
        `StarkQuanta is configured for ${targetNet}. Switch networks in your wallet to scan your holdings.`,
        `Switch to ${targetNet}`,
        () => LP.switchChain(),
      );
      return;
    }

    // Connected on the right network
    hideGate();
    if (st.loadedFor !== account) {
      st.selectedCollection = "all";
      startScan();
    } else {
      renderStats();
      renderFilters();
      renderGrid();
    }
  }

  function onWalletChange() {
    const account = LP.wallet.account || "";
    const chainOk = !!LP.wallet.chainOk;
    if (account === st.lastAccount && chainOk === st.lastChainOk && st.loadedFor === account) {
      return;
    }
    st.lastAccount = account;
    st.lastChainOk = chainOk;
    syncWalletState();
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  function init() {
    LP.initChrome();

    $("refreshBtn").addEventListener("click", () => {
      if (!st.scanning) startScan();
    });
    $("cancelScanBtn").addEventListener("click", cancelScan);
    $("collectionFilter").addEventListener("change", (e) => {
      st.selectedCollection = e.target.value || "all";
      st.shown = PAGE_SIZE;
      renderFilters();
      renderGrid();
    });
    $("loadMoreBtn").addEventListener("click", () => {
      st.shown += PAGE_SIZE;
      renderGrid();
    });

    st.lastAccount = LP.wallet.account || "";
    st.lastChainOk = !!LP.wallet.chainOk;
    LP.onWallet(onWalletChange);
    syncWalletState();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
