/* Home: platform stats, featured drops and the full collection list (newest first). */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const PAGE = 24;          // cards added per "Load more"
  const DETAIL_BATCH = 24;  // collections whose details are read per round
  const REG_CHUNK = 100;    // registry rows per collections_page call
  const MAX_PER_CLICK = 240; // safety cap on detail reads for one filter/search

  const home = {
    platform: null,
    queue: [],        // registry entries not yet detailed (newest first)
    nextIndex: -1,    // next registry index to read (descending); -1 = done
    rows: [],         // detailed, not hidden: { entry, info, name, symbol, contractUri }
    featured: [],
    filter: "all",
    verifiedOnly: false,
    search: "",
    sort: "newest",
    shown: PAGE,
    loading: false,
    error: false,
    direct: null,     // result of an address search
    cards: new Map(), // address -> card refs (main grid)
    featuredCards: [], // [row, card refs] (featured strip)
  };

  // ------------------------------------------------------------------
  // Data
  // ------------------------------------------------------------------
  async function refillQueue() {
    if (home.nextIndex < 0) return;
    const end = home.nextIndex;
    const start = Math.max(0, end - REG_CHUNK + 1);
    const entries = await LP.loadEntries(start, end - start + 1);
    home.nextIndex = start - 1;
    entries.reverse();
    for (const e of entries) if (!e.hidden) home.queue.push(e);
  }

  /** Reads details for the next batch of queued collections. Returns false when nothing is left. */
  async function loadNextBatch() {
    while (home.queue.length < DETAIL_BATCH && home.nextIndex >= 0) await refillQueue();
    if (!home.queue.length) return false;
    const batch = home.queue.splice(0, DETAIL_BATCH);
    const details = await LP.loadCollections(batch.map((e) => e.collection));
    if (details.every((d) => !d)) {
      home.queue.unshift(...batch);
      throw new Error("read failed");
    }
    batch.forEach((entry, k) => {
      const d = details[k];
      if (d && LP.tokenOk(d.info)) home.rows.push({ entry, ...d });
    });
    return true;
  }

  const hasMore = () => home.queue.length > 0 || home.nextIndex >= 0;

  function matches(row) {
    if (home.verifiedOnly && !row.entry.verified) return false;
    const st = LP.statusOf(row.info);
    if (home.filter === "live" && st !== "live") return false;
    if (home.filter === "upcoming" && st !== "upcoming") return false;
    if (home.filter === "ended" && st !== "soldout") return false;
    if (home.search && !LP.isAddress(home.search)) {
      const q = home.search.toLowerCase();
      if (!row.name.toLowerCase().includes(q) && !row.symbol.toLowerCase().includes(q)) return false;
    }
    return true;
  }

  /** Matching rows in the chosen order. */
  function sortedMatches() {
    const list = home.rows.filter(matches);
    if (home.sort === "price-asc") list.sort((a, b) => (a.info.price < b.info.price ? -1 : a.info.price > b.info.price ? 1 : 0));
    else if (home.sort === "price-desc") list.sort((a, b) => (b.info.price < a.info.price ? -1 : b.info.price > a.info.price ? 1 : 0));
    else if (home.sort === "minted-desc") list.sort((a, b) => (b.info.minted < a.info.minted ? -1 : b.info.minted > a.info.minted ? 1 : 0));
    return list;
  }

  /** Loads details until `target` matching rows exist (or the registry is exhausted). */
  async function ensure(target) {
    if (home.loading) return;
    home.loading = true;
    try {
      let reads = 0;
      while (home.rows.filter(matches).length < target && hasMore() && reads < MAX_PER_CLICK) {
        if (!(await loadNextBatch())) break;
        reads += DETAIL_BATCH;
        render();
      }
      home.error = false;
    } catch (e) {
      console.warn("load failed", e);
      home.error = true;
    } finally {
      home.loading = false;
    }
    render();
  }

  // ------------------------------------------------------------------
  // Cards
  // ------------------------------------------------------------------
  function statusChip(info) {
    const st = LP.statusOf(info);
    return LP.chip(LP.STATUS_LABEL[st], st);
  }

  function buildCard(row) {
    const href = "collection.html?c=" + row.entry.collection;
    const media = el("div", { className: "media" });
    const img = el("img", { alt: "", loading: "lazy", decoding: "async" });
    media.appendChild(img);
    LP.monogram(media, row.name, row.entry.collection);
    const title = el("h3", { text: row.name || "Untitled" });
    const chips = el("div", { className: "c-chips" });
    const descEl = el("p", { className: "c-desc", hidden: true });
    const priceEl = el("b");
    const mintedEl = el("span");
    const fill = el("span");
    const timeEl = el("span", { className: "countdown small" });
    const ctaEl = el("span", { className: "c-cta", text: "View & mint →" });
    const card = el("a", { className: "c-card", href },
      media,
      el("div", { className: "c-body" },
        el("div", { className: "c-title" }, title),
        chips,
        descEl,
        el("div", { className: "c-meta" }, el("span", null, "Price ", priceEl), mintedEl),
        el("div", { className: "progress", role: "progressbar", "aria-label": "Minted" }, fill),
        timeEl,
        ctaEl));
    const ref = { card, media, img, chips, descEl, priceEl, mintedEl, fill, timeEl, uri: "" };
    paintCard(ref, row);
    return ref;
  }

  function paintCard(ref, row) {
    const i = row.info;
    ref.card.classList.toggle("unverified", !row.entry.verified);
    ref.chips.replaceChildren(LP.trustChip(row.entry), statusChip(i));
    ref.priceEl.textContent = LP.fmtToken(i.price);
    ref.mintedEl.textContent = `${i.minted.toLocaleString("en-US")} / ${i.supply.toLocaleString("en-US")}`;
    const pct = i.supply > 0n ? Number((i.minted * 10000n) / i.supply) / 100 : 0;
    ref.fill.style.width = pct + "%";
    paintTime(ref, row);
    if (ref.uri !== row.contractUri) {
      ref.uri = row.contractUri;
      LP.fetchJson(row.contractUri).then((j) => {
        const m = LP.parseCollectionMeta(j);
        if (ref.uri === row.contractUri && m) {
          if (m.description) {
            ref.descEl.textContent = LP.clip(m.description, 220);
            ref.descEl.hidden = false;
          }
          if (m.images.length) LP.setImage(ref.img, m.images);
        }
      });
    }
  }

  function paintTime(ref, row) {
    const st = LP.statusOf(row.info);
    if (st === "upcoming") {
      ref.timeEl.textContent = "Starts in " + LP.fmtCountdown(row.info.mintStart - LP.chainNow(row.info));
      ref.timeEl.hidden = false;
    } else {
      ref.timeEl.hidden = true;
    }
  }

  function cardFor(row) {
    let ref = home.cards.get(row.entry.collection);
    if (!ref) { ref = buildCard(row); home.cards.set(row.entry.collection, ref); } else paintCard(ref, row);
    return ref.card;
  }

  function skeletons(n) {
    return Array.from({ length: n }, () => el("div", { className: "c-card skeleton", "aria-hidden": "true" },
      el("div", { className: "media" }), el("div", { className: "c-body" })));
  }

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------
  function message(text) {
    $("msg").textContent = text || "";
    $("msg").hidden = !text;
  }

  function render() {
    document.querySelectorAll(".tab[data-filter]").forEach((b) => {
      const on = b.dataset.filter === home.filter;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });
    $("moreBtn").hidden = true;

    const prelaunch = $("prelaunchActions");
    const toolbar = document.querySelector("#explore .toolbar");
    if (!LP.factory) {
      $("grid").replaceChildren();
      message("The launchpad opens soon. Deploy LaunchpadFactory and add its address to site/config.js to list live Starknet collections.");
      if (prelaunch) prelaunch.hidden = false;
      if (toolbar) toolbar.classList.add("is-preview");
      return;
    }
    if (prelaunch) prelaunch.hidden = true;
    if (toolbar) toolbar.classList.remove("is-preview");
    if (home.direct) {
      const d = home.direct;
      if (d === "loading") { $("grid").replaceChildren(...skeletons(1)); message(""); return; }
      if (d === "none") { $("grid").replaceChildren(); message("This address is not a collection of this launchpad. Do not mint from it here."); return; }
      if (d === "error") { $("grid").replaceChildren(); message("Starknet could not be reached, so this address was not checked. Please search again in a moment."); return; }
      if (d === "hidden") { $("grid").replaceChildren(); message("This collection was removed from the launchpad (reported as unsafe)."); return; }
      $("grid").replaceChildren(cardFor(d));
      message("");
      return;
    }
    if (!home.platform && !home.error) { $("grid").replaceChildren(...skeletons(8)); message(""); return; }
    if (home.error && !home.rows.length) { $("grid").replaceChildren(); message("Starknet could not be reached. Please try again in a moment."); return; }

    const list = sortedMatches();
    const visible = list.slice(0, home.shown);
    const nodes = visible.map(cardFor);
    if (home.loading && visible.length < home.shown && hasMore()) nodes.push(...skeletons(Math.min(4, home.shown - visible.length)));
    $("grid").replaceChildren(...nodes);

    if (!visible.length && !home.loading) {
      if (!home.platform.count) message("No collections yet. Be the first to launch one.");
      else if (home.search) message(hasMore() ? "No match in the collections loaded so far." : "No collection matches your search.");
      else message(home.filter === "all" && !home.verifiedOnly ? "No collections to show." : "No collections in this filter right now.");
    } else {
      message("");
    }
    $("moreBtn").hidden = home.loading || !(list.length > visible.length || hasMore());
  }

  // ------------------------------------------------------------------
  // Platform stats, featured, refresh
  // ------------------------------------------------------------------
  async function loadPlatform() {
    try {
      home.platform = await LP.loadPlatform();
      $("statCount").textContent = home.platform.count.toLocaleString("en-US");
      $("statFee").textContent = LP.fmtBps(home.platform.feeBps);
      $("ruleFee").textContent = LP.fmtBps(home.platform.feeBps) + " for new collections";
      home.nextIndex = home.platform.count - 1;
      home.error = false;
    } catch (e) {
      console.warn("platform read failed", e);
      home.error = true;
    }
  }

  /** First read of the registry; refreshVisible() calls it again while it keeps failing. */
  let starting = false;
  async function start() {
    if (starting) return;
    starting = true;
    if (!home.platform) await loadPlatform();
    starting = false;
    render();
    if (home.platform) ensure(home.shown);
  }

  async function loadFeatured() {
    const genAddr = LP.isAddress(LP.C.genesisCollection) ? LP.addr64(LP.C.genesisCollection) : "";
    const list = (Array.isArray(LP.C.featured) ? LP.C.featured : [])
      .filter(LP.isAddress)
      .map(LP.addr64)
      .filter((a) => !genAddr || !LP.sameAddr(a, genAddr))
      .slice(0, 8);
    if (!list.length) return;
    try {
      const rows = [];
      for (const a of list) {
        const v = await LP.verifyCollection(a);
        if (v.ok && !v.entry.hidden) rows.push(v.entry);
      }
      const details = await LP.loadCollections(rows.map((e) => e.collection));
      home.featured = rows.map((entry, k) => details[k] && LP.tokenOk(details[k].info) ? { entry, ...details[k] } : null).filter(Boolean);
      if (home.featured.length) {
        home.featuredCards = home.featured.map((r) => [r, buildCard(r)]);
        $("featuredGrid").replaceChildren(...home.featuredCards.map(([, ref]) => ref.card));
        $("featuredSection").hidden = false;
      }
    } catch (e) {
      console.warn("featured failed", e);
    }
  }

  async function searchAddress(addr) {
    const query = home.search;
    const current = () => home.search === query; // false once the visitor typed something else
    home.direct = "loading";
    render();
    try {
      const v = await LP.verifyCollection(addr);
      if (!current()) return;
      if (!v.ok) { home.direct = "none"; render(); return; }
      if (v.entry.hidden) { home.direct = "hidden"; render(); return; }
      const [d] = await LP.loadCollections([v.entry.collection]);
      if (!current()) return;
      home.direct = !d ? "error" : LP.tokenOk(d.info) ? { entry: v.entry, ...d } : "none";
    } catch (_) {
      if (!current()) return;
      home.direct = "error";
    }
    render();
  }

  async function refreshVisible() {
    if (document.hidden || home.loading) return;
    if (!home.rows.length) { if (home.error) start(); return; } // the first read failed: try again
    const visible = sortedMatches().slice(0, home.shown);
    try {
      const details = await LP.loadCollections(visible.map((r) => r.entry.collection));
      visible.forEach((row, k) => { if (details[k]) Object.assign(row, { info: details[k].info }); });
      render();
    } catch (_) { /* keep old values */ }
  }

  function tick() {
    for (const row of home.rows) {
      const ref = home.cards.get(row.entry.collection);
      if (ref && ref.card.isConnected) paintTime(ref, row);
    }
    for (const [row, ref] of home.featuredCards) paintTime(ref, row);
    if (home.direct && typeof home.direct === "object") {
      const ref = home.cards.get(home.direct.entry.collection);
      if (ref) paintTime(ref, home.direct);
    }
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  /** Genesis showcase: "Launching soon" until config.js names the official collection. */
  function paintGenesis() {
    const link = $("genesisMintLink");
    const raw = LP.C.genesisCollection;
    if (!link || !raw || !LP.isAddress(raw)) return;
    const addr = LP.addr64(raw);
    link.href = "collection.html?c=" + addr;
    link.hidden = false;
    if ($("genesisState")) $("genesisState").hidden = true;
    const bar = $("genesisLiveBar");
    if (!bar || !LP.factory) return;
    Promise.all([LP.verifyCollection(addr), LP.loadCollections([addr])]).then(([v, cols]) => {
      const d = cols && cols[0];
      if (!v || !v.ok || v.entry.hidden || !d || !d.info || !LP.tokenOk(d.info)) return;
      const i = d.info;
      const st = LP.statusOf(i);
      const pct = Math.min(100, i.supply > 0n ? Number((i.minted * 10000n) / i.supply) / 100 : 0);
      const fill = el("span");
      fill.style.width = pct + "%";
      bar.replaceChildren(
        el("div", { className: "genesis-live-head" },
          el("div", { className: "genesis-live-status" },
            LP.chip(LP.STATUS_LABEL[st], st),
            el("span", { className: "genesis-live-price mono" }, "Price ", el("b", { text: LP.fmtToken(i.price) }))),
          el("span", { className: "genesis-live-minted mono", text: `${i.minted.toLocaleString("en-US")} / ${i.supply.toLocaleString("en-US")} minted` })),
        el("div", {
          className: "progress",
          role: "progressbar",
          "aria-label": "Genesis minted",
          "aria-valuemin": "0",
          "aria-valuemax": "100",
          "aria-valuenow": String(Math.round(pct)),
        }, fill));
      bar.hidden = false;
    }).catch(() => {});
  }

  function init() {
    LP.initChrome();
    if (!$("grid")) return;
    paintGenesis();
    document.querySelectorAll(".tab[data-filter]").forEach((b) => b.addEventListener("click", () => {
      home.filter = b.dataset.filter;
      home.shown = PAGE;
      render();
      ensure(home.shown);
    }));
    $("verifiedOnly").addEventListener("change", (e) => {
      home.verifiedOnly = e.target.checked;
      home.shown = PAGE;
      render();
      ensure(home.shown);
    });
    const sortEl = $("sort");
    if (sortEl) {
      sortEl.addEventListener("change", (e) => {
        home.sort = e.target.value;
        home.shown = PAGE;
        render();
        ensure(home.shown);
      });
    }
    let timer = 0;
    $("search").addEventListener("input", (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        home.search = String(e.target.value).trim().slice(0, 80);
        home.shown = PAGE;
        home.direct = null;
        if (LP.isAddress(home.search)) { searchAddress(LP.addr64(home.search)); return; }
        render();
        ensure(home.shown);
      }, 250);
    });
    $("moreBtn").addEventListener("click", () => { home.shown += PAGE; render(); ensure(home.shown); });

    render();
    if (!LP.factory) {
      if (LP.C.factoryAddress) console.error("config.js: invalid factoryAddress");
      $("statCount").textContent = "Soon";
      return;
    }
    start();
    loadFeatured();
    setInterval(tick, 1000);
    setInterval(refreshVisible, 30000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
