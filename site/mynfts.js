/* My NFTs: every NFT a wallet holds across the launchpad's collections (every registry).
 * Read-only and light on the RPC: registry pages → one balance_of per collection →
 * owner_of scan only where the balance is above 0, stopping as soon as all are found.
 * Token metadata is fetched only for cards that scroll into view. */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const REG_CHUNK = 100;          // registry rows per collections_page call
  const MAX_COLLECTIONS = 3000;   // registry rows read per visit
  const SCAN_CHUNK = 250;         // owner_of reads per batch
  const MAX_SCAN = 20000;         // token ids scanned per collection
  const MAX_SHOWN = 400;          // token cards per collection

  const paramAddr = LP.isAddress(LP.getParam("a")) ? LP.addr64(LP.getParam("a")) : "";
  const st = { target: "", gen: 0, total: 0, cols: 0 };

  function msg(text) {
    $("myMsg").textContent = text || "";
    $("myMsg").hidden = !text;
  }

  function progress(pct) {
    const on = pct !== null && pct < 100;
    $("myProgress").hidden = !on;
    if (on) {
      $("myProgressFill").style.width = Math.max(2, pct) + "%";
      $("myProgress").setAttribute("aria-valuenow", String(Math.round(pct)));
    }
  }

  const isOwn = () => !!(LP.wallet.account && st.target && LP.sameAddr(LP.wallet.account, st.target));

  // ------------------------------------------------------------------
  // Lazy token metadata (6 at a time, only for visible cards)
  // ------------------------------------------------------------------
  const loaders = new WeakMap();
  const queue = [];
  let active = 0;
  function pump() {
    while (active < 6 && queue.length) {
      const job = queue.shift();
      active++;
      Promise.resolve().then(job).catch(() => {}).finally(() => { active--; pump(); });
    }
  }
  const io = "IntersectionObserver" in window
    ? new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        const job = loaders.get(e.target);
        if (job) { queue.push(job); pump(); }
      }
    }, { rootMargin: "400px" })
    : null;

  function tokenCard(g, id, gen) {
    const img = el("img", { alt: "", loading: "lazy", decoding: "async" });
    const media = el("div", { className: "media" }, img);
    media.dataset.mono = "#" + id;
    const card = el("a", { className: "nft-card", href: `collection.html?c=${g.address}&t=${id}`, dataset: { id: String(id) } },
      media,
      el("div", { className: "nft-info" }, el("span", { className: "id", text: "#" + id }), el("span", { className: "owner", text: LP.clip(g.name, 28) })));
    loaders.set(card, async () => {
      if (gen !== st.gen) return;
      const uri = g.uris.get(id);
      const m = uri ? LP.parseTokenMeta(await LP.fetchJson(uri)) : null;
      if (!m) { media.classList.add("broken"); return; }
      LP.setImage(img, m.images);
      img.alt = m.name || "#" + id;
    });
    if (io) io.observe(card);
    else { queue.push(loaders.get(card)); pump(); }
    return card;
  }

  // ------------------------------------------------------------------
  // Data
  // ------------------------------------------------------------------
  /** Every listed (not hidden) collection of every registry, newest first. */
  async function allEntries() {
    const platforms = await LP.loadPlatforms();
    const reqs = [];
    const owners = [];
    for (const p of platforms) {
      for (let end = p.count - 1; end >= 0 && reqs.length * REG_CHUNK < MAX_COLLECTIONS; end -= REG_CHUNK) {
        const start = Math.max(0, end - REG_CHUNK + 1);
        reqs.push(LP.callReq(p.address, LP.SEL.collections_page, [LP.toHex(start), LP.toHex(end - start + 1)]));
        owners.push(p.address);
      }
    }
    const res = await LP.rpcMany("starknet_call", reqs);
    const out = [];
    res.forEach((r, k) => {
      if (!r || !r.result) throw new Error("registry read failed");
      const rows = LP.decodeEntries(r.result).reverse();
      for (const e of rows) {
        if (e.hidden) continue;
        e.factory = owners[k];
        e.version = LP.factoryVersion(owners[k]);
        out.push(e);
      }
    });
    return out.slice(0, MAX_COLLECTIONS);
  }

  /** Token ids of `g` owned by `target`, newest first; stops once the balance is found. */
  async function scanIds(g, target, gen) {
    const minted = Number(g.info.minted);
    const lowest = Math.max(1, minted - MAX_SCAN + 1);
    const ids = [];
    for (let hi = minted; hi >= lowest && BigInt(ids.length) < g.balance; hi -= SCAN_CHUNK) {
      const chunk = [];
      for (let id = hi; id > hi - SCAN_CHUNK && id >= lowest; id--) chunk.push(id);
      const res = await LP.rpcMany("starknet_call", chunk.map((id) => LP.callReq(g.address, LP.SEL.owner_of, [LP.toHex(id), "0x0"])));
      if (gen !== st.gen) return null;
      chunk.forEach((id, k) => {
        const r = res[k];
        if (r && r.result && r.result[0] && LP.sameAddr(r.result[0], target)) ids.push(id);
      });
    }
    return ids;
  }

  async function loadUris(g, ids) {
    const shown = ids.slice(0, MAX_SHOWN);
    const res = await LP.rpcMany("starknet_call", shown.map((id) => LP.callReq(g.address, LP.SEL.token_uri, [LP.toHex(id), "0x0"])));
    shown.forEach((id, k) => {
      const r = res[k];
      const uri = r && r.result ? LP.decodeByteArray(r.result) : null;
      if (uri) g.uris.set(id, uri);
    });
  }

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------
  function renderSummary() {
    $("mySummary").hidden = false;
    $("myCount").textContent = st.total.toLocaleString("en-US");
    $("myCols").textContent = st.cols.toLocaleString("en-US");
    $("myWallet").textContent = LP.short(st.target);
    $("myWalletLabel").textContent = isOwn() ? "Your wallet" : "Wallet";
    const link = new URL("mynfts.html?a=" + st.target, location.href).href;
    const text = `${isOwn() ? "My" : "This"} Starknet NFT collection on ${LP.platformName}: ${st.total} NFT${st.total === 1 ? "" : "s"} from ${st.cols} collection${st.cols === 1 ? "" : "s"}`;
    $("myShare").replaceChildren(
      LP.copyButton(link, "Copy link"),
      el("a", { className: "btn-copy", id: "myShareX", href: `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(link)}`, target: "_blank", rel: "noopener noreferrer", text: "Share on X ↗" }),
      el("a", { className: "btn-copy", id: "myShareTg", href: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`, target: "_blank", rel: "noopener noreferrer", text: "Telegram ↗" }));
  }

  function groupNode(g, ids, gen) {
    const media = el("div", { className: "media" }, el("img", { alt: "" }));
    LP.monogram(media, g.name, g.address);
    LP.fetchJson(g.contractUri).then((j) => {
      const m = LP.parseCollectionMeta(j);
      if (m && m.images.length) LP.setImage(media.querySelector("img"), m.images);
    });
    const count = ids.length;
    const head = el("div", { className: "my-group-head" },
      el("a", { className: "my-group-title", href: "collection.html?c=" + g.address },
        media,
        el("span", null, el("b", { text: g.name || "Collection" }), el("span", { className: "small muted", text: `${count} held · ${LP.short(g.address)}` }))),
      LP.trustChip(g.entry));
    const grid = el("div", { className: "nft-grid" }, ...ids.slice(0, MAX_SHOWN).map((id) => tokenCard(g, id, gen)));
    const notes = [];
    if (count > MAX_SHOWN) notes.push(`Showing the newest ${MAX_SHOWN} of ${count}.`);
    if (BigInt(count) < g.balance) notes.push("This collection is very large: only its newest tokens were scanned.");
    return el("section", { className: "my-group", dataset: { c: g.address } }, head, grid,
      notes.length ? el("p", { className: "small muted", text: notes.join(" ") }) : null);
  }

  function connectPrompt() {
    $("mySummary").hidden = true;
    progress(null);
    msg("Connect your wallet to see your NFTs, or paste any wallet address above.");
    $("myGroups").replaceChildren(el("div", { className: "row-wrap my-connect" },
      el("button", { type: "button", className: "btn btn-primary", text: "Connect wallet", on: { click: () => LP.openWalletDialog() } })));
  }

  async function load(target) {
    const gen = ++st.gen;
    st.target = target;
    st.total = 0;
    st.cols = 0;
    queue.length = 0;
    $("myGroups").replaceChildren();
    $("mySummary").hidden = true;
    if (!LP.factories.length) { progress(null); msg("The launchpad is not live yet."); return; }
    msg("Reading the launchpad's collections…");
    progress(3);
    try {
      const entries = await allEntries();
      if (gen !== st.gen) return;
      msg(`Checking ${entries.length.toLocaleString("en-US")} collections…`);
      progress(15);
      const bal = await LP.rpcMany("starknet_call", entries.map((e) => LP.callReq(e.collection, LP.SEL.balance_of, [target])));
      if (gen !== st.gen) return;
      const owned = [];
      entries.forEach((e, k) => {
        const r = bal[k];
        const b = r && r.result && r.result.length >= 2 ? LP.u256(r.result[0], r.result[1]) : 0n;
        if (b > 0n) owned.push({ entry: e, balance: b });
      });
      progress(30);
      if (!owned.length) {
        progress(null);
        renderSummary();
        msg(isOwn() ? "You do not hold any NFT from this launchpad yet. Explore the live collections to mint your first one." : "This wallet does not hold any NFT from this launchpad.");
        return;
      }
      const details = await LP.loadCollections(owned.map((o) => o.entry.collection));
      if (gen !== st.gen) return;
      const groups = [];
      owned.forEach((o, k) => {
        const d = details[k];
        if (d && LP.tokenOk(d.info)) groups.push({ ...o, address: d.address, info: d.info, name: d.name, contractUri: d.contractUri, uris: new Map() });
      });
      msg(groups.length ? "" : "This wallet does not hold any NFT from this launchpad.");
      for (let k = 0; k < groups.length; k++) {
        const g = groups[k];
        const ids = await scanIds(g, target, gen);
        if (ids === null || gen !== st.gen) return;
        if (ids.length) {
          await loadUris(g, ids);
          if (gen !== st.gen) return;
          st.total += ids.length;
          st.cols += 1;
          renderSummary();
          $("myGroups").append(groupNode(g, ids, gen));
        }
        progress(30 + (70 * (k + 1)) / groups.length);
      }
      progress(null);
      renderSummary();
      if (!st.total) msg("This wallet does not hold any NFT from this launchpad.");
    } catch (e) {
      console.warn("my nfts failed", e);
      if (gen !== st.gen) return;
      progress(null);
      msg("Starknet could not be reached. Please try again in a moment.");
    }
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  function fromWallet() {
    if (paramAddr) return;
    if (!LP.wallet.account) { st.target = ""; st.gen++; connectPrompt(); return; }
    if (!LP.sameAddr(LP.wallet.account, st.target)) load(LP.addr64(LP.wallet.account));
  }

  function init() {
    LP.initChrome();
    const go = () => {
      const a = String($("lookupAddr").value || "").trim();
      if (!LP.isAddress(a)) { LP.toast("Not a valid Starknet address.", "err"); return; }
      location.href = "mynfts.html?a=" + LP.addr64(a);
    };
    $("lookupBtn").addEventListener("click", go);
    $("lookupAddr").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    LP.onWallet(() => { if (paramAddr) renderSummaryIfLoaded(); else fromWallet(); });
    if (paramAddr) {
      $("lookupAddr").value = paramAddr;
      $("mySub").textContent = "NFTs held by this wallet across the collections of this launchpad, read straight from Starknet.";
      load(paramAddr);
    } else {
      connectPrompt();
    }
  }

  function renderSummaryIfLoaded() {
    if (!$("mySummary").hidden) renderSummary();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
