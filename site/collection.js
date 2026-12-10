/* Collection page: profile, paid STRK mint and the on-chain gallery for ?c=<address>.
 * The page refuses to mint unless the factory lists the address, the collection is not
 * hidden, and its payment token is the configured STRK. */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const REFRESH_MS = 15000;
  const address = LP.isAddress(LP.getParam("c")) ? LP.addr64(LP.getParam("c")) : "";

  const st = {
    entry: null,
    info: null,
    name: "",
    symbol: "",
    contractUri: "",
    meta: null,
    blocked: "",     // non-empty: minting disabled with this reason
    qty: 1,
    mintedByMe: 0,
    balance: null,
    busy: "",
    rpcDown: false,
    walletFor: "",   // account whose minted_by / balance are loaded
    trust: null,     // v2 trust pack (trust_info), null for v1 collections
    sponsor: null,   // gas-free mint settings, null when off
  };

  /** True when the platform pays the network fee for the current order. */
  const gasFree = () => !st.blocked && LP.sponsorCovers(st.sponsor, st.entry, st.info, st.qty);

  // ------------------------------------------------------------------
  // Search engines: one canonical URL per collection; keep missing, foreign
  // and removed collections out of search results.
  // ------------------------------------------------------------------
  function headTag(selector, create) {
    let n = document.head.querySelector(selector);
    if (!n) { n = create(); document.head.append(n); }
    return n;
  }

  function seoIndexable(name) {
    const site = typeof (window.LPCONFIG || {}).siteUrl === "string" ? window.LPCONFIG.siteUrl.replace(/\/+$/, "") : "";
    if (/^https:\/\/[^/]+$/.test(site)) {
      headTag('link[rel="canonical"]', () => el("link", { rel: "canonical" })).href = `${site}/collection?c=${address}`;
    }
    const label = (name || "this collection").slice(0, 64);
    headTag('meta[name="description"]', () => el("meta", { name: "description" }))
      .setAttribute("content", `Mint ${label} NFTs on Starknet with STRK on ${LP.platformName}. Paid mints only, settled straight to the creator in one transaction.`);
  }

  function seoNoindex() {
    headTag('meta[name="robots"]', () => el("meta", { name: "robots" })).setAttribute("content", "noindex");
  }

  // ------------------------------------------------------------------
  // Banners & profile
  // ------------------------------------------------------------------
  function banner(kind, icon, title, text) {
    $("banners").append(el("div", { className: "banner banner-" + kind, role: kind === "danger" ? "alert" : null },
      el("span", { className: "icon", text: icon }), el("div", null, el("b", { text: title }), el("p", { text }))));
  }

  function fatal(title, text) {
    $("banners").replaceChildren();
    banner("danger", "✕", title, text);
    $("cName").textContent = "Collection unavailable";
    for (const id of ["mint", "details", "gallery"]) $(id).hidden = true;
    document.querySelector(".profile-head").hidden = true;
    $("bannerMedia").hidden = true;
  }

  function renderProfile() {
    $("cName").textContent = st.name || "Untitled collection";
    document.title = `${st.name || "Collection"} — ${LP.platformName}`;
    if (!st.entry.hidden) seoIndexable(st.name);
    $("cTrust").replaceChildren(LP.trustChip(st.entry));
    const chips = [];
    if (st.symbol) chips.push(el("span", { className: "symbol", text: st.symbol }));
    chips.push(el("span", { className: "small muted" }, "by ",
      el("a", { className: "mono", href: LP.explorerContract(st.entry.creator), target: "_blank", rel: "noopener noreferrer", text: LP.short(st.entry.creator) })));
    $("cChips").replaceChildren(...chips);
    if ($("cActions")) {
      $("cActions").replaceChildren(
        LP.copyButton(location.href, "Share link"),
        el("a", { className: "btn-copy", href: LP.explorerContract(address), target: "_blank", rel: "noopener noreferrer", text: "Voyager ↗" }));
    }
    LP.monogram($("avatarMedia"), st.name, address);
    LP.monogram($("previewMedia"), st.name, address);
  }

  function renderMeta() {
    const m = st.meta;
    if (!m) return;
    $("cDesc").textContent = m.description;
    if (m.images.length) {
      LP.setImage($("avatarImg"), m.images);
      LP.setImage($("previewImg"), m.images);
    }
    if (m.banner.length) {
      $("bannerMedia").classList.remove("empty");
      LP.setImage($("bannerImg"), m.banner);
    }
    const links = [];
    const add = (url, label) => {
      if (url) links.push(el("a", { className: "btn btn-ghost btn-sm", href: url, target: "_blank", rel: "noopener noreferrer nofollow ugc", text: label }));
    };
    add(m.website, "Website ↗");
    add(m.x, "X ↗");
    add(m.discord, "Discord ↗");
    $("cLinks").replaceChildren(...links);
  }

  function renderDetails() {
    const i = st.info;
    if (!i) return;
    const link = (a, label) => el("a", { href: LP.explorerContract(a), target: "_blank", rel: "noopener noreferrer", text: label || a });
    const metaState = i.frozen ? "Revealed · frozen forever" : i.revealed ? "Revealed (can still change)" : "Hidden until reveal";
    const rows = [
      ["Contract", el("span", { className: "addr-cell" }, link(address), LP.copyButton(address))],
      ["Creator", link(st.entry.creator)],
      ["Current owner", link(i.owner)],
      ["Payout wallet", link(i.treasury)],
      ["Payment token", el("span", null, LP.symbol + " · ", link(i.token, LP.short(i.token)))],
      ["Platform fee", LP.fmtBps(i.feeBps) + " of each mint (fixed at launch)"],
      ["Royalty", LP.fmtBps(i.royaltyBps) + " on secondary sales"],
      ["Wallet limit", i.maxPerWallet > 0 ? String(i.maxPerWallet) : "Unlimited"],
      ["Per transaction", "Up to " + LP.LIMITS.maxPerTx],
      ["Mint start", i.mintStart ? LP.fmtDate(i.mintStart) : "At launch"],
      ["Metadata", metaState],
      ["Launched", LP.fmtDate(st.entry.createdAt)],
      ...LP.trustRows(st.trust, i),
    ];
    $("detailsList").replaceChildren(...rows.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", null, v)]));
  }

  // ------------------------------------------------------------------
  // Data
  // ------------------------------------------------------------------
  async function loadInfo() {
    try {
      const [d] = await LP.loadCollections([address]);
      if (!d) throw new Error("read failed");
      const first = !st.info;
      Object.assign(st, { info: d.info, name: d.name, symbol: d.symbol });
      if (LP.isV2(d.info)) {
        st.trust = (await LP.loadTrust(address)) || st.trust;
        if (st.trust && $("rulePaid")) {
          const r = st.trust.reserve;
          $("rulePaid").replaceChildren(el("b", { text: "Paid public mint" }),
            `Everyone pays the same price. The creator's wallets can only mint the reserve declared at launch: ${r ? `${r} NFT${r === 1 ? "" : "s"}, ${st.trust.reserveMinted} used so far` : "none"}.`);
        }
      }
      if (d.contractUri !== st.contractUri) {
        st.contractUri = d.contractUri;
        LP.fetchJson(d.contractUri).then((j) => { st.meta = LP.parseCollectionMeta(j); renderMeta(); });
      }
      if (!LP.tokenOk(d.info) && !st.blocked) {
        st.blocked = "Wrong payment token";
        banner("danger", "✕", "Minting disabled", "This collection does not use the official STRK token of this launchpad.");
      }
      const account = LP.wallet.account;
      if (account) {
        const res = await LP.rpcMany("starknet_call", [
          LP.callReq(address, LP.SEL.minted_by, [account]),
          LP.callReq(LP.paymentToken, LP.SEL.balance_of, [account]),
        ]);
        if (account === LP.wallet.account && res[0] && res[0].result) {
          st.mintedByMe = LP.num(res[0].result[0]);
          st.balance = res[1] && res[1].result ? LP.u256(res[1].result[0], res[1].result[1]) : null;
          st.walletFor = account;
        }
      } else {
        st.mintedByMe = 0;
        st.balance = null;
        st.walletFor = "";
      }
      st.rpcDown = false;
      if (first) renderProfile();
      renderDetails();
    } catch (e) {
      console.warn("read failed", e);
      st.rpcDown = true;
    }
    render();
    syncGallery();
    syncRarity();
  }

  // ------------------------------------------------------------------
  // Mint
  // ------------------------------------------------------------------
  function maxQty() {
    const i = st.info;
    if (!i) return 1;
    let m = LP.LIMITS.maxPerTx;
    const left = i.supply - i.minted;
    if (left < BigInt(m)) m = Number(left);
    if (i.maxPerWallet > 0) m = Math.min(m, i.maxPerWallet - st.mintedByMe);
    return Math.max(m, 0);
  }

  function split(total) {
    const fee = (total * BigInt(st.info ? st.info.feeBps : 0)) / 10000n;
    return { fee, creator: total - fee };
  }

  function render() {
    const i = st.info;
    const status = LP.statusOf(i);
    const chip = $("saleChip");
    chip.className = "chip chip-" + status;
    chip.textContent = LP.STATUS_LABEL[status];
    chip.hidden = !!st.blocked;

    if (i) {
      $("price").textContent = LP.fmtToken(i.price);
      $("mintedText").textContent = `${i.minted.toLocaleString("en-US")} / ${i.supply.toLocaleString("en-US")}`;
      const pct = i.supply > 0n ? Number((i.minted * 10000n) / i.supply) / 100 : 0;
      $("progressFill").style.width = pct + "%";
      $("progressBar").setAttribute("aria-valuenow", String(Math.round(pct)));
    }

    const mq = maxQty();
    if (st.qty > mq && mq > 0) st.qty = mq;
    if (st.qty < 1) st.qty = 1;
    $("qty").textContent = String(st.qty);
    $("qtyMinus").disabled = st.qty <= 1 || !!st.busy || !!st.blocked;
    $("qtyPlus").disabled = st.qty >= mq || !!st.busy || !!st.blocked;
    if ($("qtyMax")) $("qtyMax").disabled = st.qty >= mq || mq <= 1 || !!st.busy || !!st.blocked;

    if (i) {
      const total = i.price * BigInt(st.qty);
      const { fee, creator } = split(total);
      $("bdQty").textContent = String(st.qty);
      $("bdTotal").textContent = LP.fmtToken(total);
      $("bdCreator").textContent = LP.fmtToken(creator);
      $("bdFee").textContent = LP.fmtToken(fee);
      $("bdFeePct").textContent = LP.fmtBps(i.feeBps);
      $("bdPay").textContent = LP.fmtToken(total);
      const free = gasFree();
      $("bdGasRow").hidden = !free;
      $("bdGasBy").textContent = LP.platformName;
      $("bdPayLabel").textContent = free ? "You pay (no network fee)" : "You pay (+ network fee)";
      $("approveHint").textContent = free
        ? `Your wallet asks you to sign exactly this STRK approval and mint; ${LP.platformName}'s paymaster sends it and pays the network fee. Nothing else is approved.`
        : "Your wallet shows an exact STRK approval and the mint as one transaction. Nothing else is approved.";
      const feePct = Math.max(0, Math.min(100, i.feeBps / 100));
      if ($("bdSplitCreator")) $("bdSplitCreator").style.width = (100 - feePct) + "%";
      if ($("bdSplitFee")) $("bdSplitFee").style.width = feePct + "%";
    }

    const w = LP.wallet;
    const walletReady = !w.account || st.walletFor === w.account;
    if (w.account && i && walletReady) {
      const lim = i.maxPerWallet > 0 ? ` of ${i.maxPerWallet}` : "";
      const bal = st.balance !== null ? ` · Balance: ${LP.fmtToken(st.balance)}` : "";
      const wl = $("walletLine");
      wl.replaceChildren(document.createTextNode(`You minted ${st.mintedByMe}${lim}${bal}`));
      if (LP.network === "sepolia" && st.balance !== null && st.balance < i.price * BigInt(st.qty)) {
        wl.append(" · ", el("a", { href: "https://starknet-faucet.vercel.app/", target: "_blank", rel: "noopener noreferrer", text: "Get Sepolia STRK ↗" }));
      }
    } else {
      $("walletLine").textContent = "";
    }
    $("manageLink").hidden = !(w.account && i && LP.sameAddr(w.account, i.owner));
    $("manageLink").href = "manage.html?c=" + address;

    const btn = $("mintBtn");
    btn.classList.toggle("busy", !!st.busy);
    let label;
    let enabled = false;
    if (st.blocked) {
      label = "Minting disabled";
    } else if (st.busy === "confirm") {
      label = "Confirm in wallet…";
    } else if (st.busy === "pending") {
      label = "Minting…";
    } else if (!i) {
      label = st.rpcDown ? "Network unreachable" : "Loading…";
    } else if (status === "soldout") {
      label = "Sold out";
    } else if (status === "paused") {
      label = "Sale paused";
    } else if (status === "upcoming") {
      label = "Not started yet";
    } else if (!w.account) {
      label = "Connect wallet";
      enabled = true;
    } else if (!w.chainOk) {
      label = `Switch to ${LP.NETWORK_NAMES[LP.network]}`;
      enabled = true;
    } else if (!walletReady) {
      label = "Loading wallet…";
    } else if (mq <= 0) {
      label = "Wallet limit reached";
    } else if (st.balance !== null && st.balance < i.price * BigInt(st.qty)) {
      label = `Not enough ${LP.symbol}`;
    } else {
      label = `Mint ${st.qty}`;
      enabled = true;
    }
    btn.textContent = label;
    btn.disabled = !enabled;
    tickCountdown();
  }

  function tickCountdown() {
    const i = st.info;
    const c = $("countdown");
    if (i && LP.statusOf(i) === "upcoming") {
      c.textContent = "Starts in " + LP.fmtCountdown(i.mintStart - LP.chainNow(i));
      c.hidden = false;
    } else {
      c.hidden = true;
      if (i && c.dataset.wasUpcoming === "1" && LP.statusOf(i) === "live") render();
    }
    c.dataset.wasUpcoming = i && LP.statusOf(i) === "upcoming" ? "1" : "0";
  }

  async function mint() {
    const i = st.info;
    if (!i || st.busy || st.blocked || !LP.tokenOk(i) || LP.statusOf(i) !== "live") return;
    if (!(await LP.ensureReady())) return;
    const qty = st.qty;
    const total = i.price * BigInt(qty);
    const calls = [
      // Exact allowance only: never an unlimited approval.
      { contract_address: LP.paymentToken, entry_point: "approve", calldata: [address, ...LP.u256Calldata(total)] },
      { contract_address: address, entry_point: "mint", calldata: [LP.toHex(qty)] },
    ];
    st.busy = "confirm";
    render();
    let hash = "";
    let sponsored = false;
    const s0 = $("mintStatus");
    if (gasFree()) {
      try {
        hash = await LP.sponsoredInvoke(calls, (stage) => {
          if (stage === "build") LP.setStatus(s0, "Preparing your gas-free mint…");
          else if (stage === "sign") LP.setStatus(s0, "Sign in your wallet. There is no network fee to pay.");
          else LP.setStatus(s0, "Sending…");
        });
        sponsored = true;
      } catch (e) {
        if (e.kind === "declined" || e.kind === "failed") {
          st.busy = "";
          LP.setStatus(s0, e.kind === "declined"
            ? "Signature cancelled. Press Mint again to pay the network fee from your wallet."
            : `Gas-free mint failed (${e.message}). Check your wallet's activity first; then press Mint again to pay the network fee yourself.`, "err");
          render();
          return;
        }
        // Nothing was signed: continue as a normal transaction.
        LP.setStatus(s0, (e.message && e.message !== "unavailable" ? e.message + ". " : "") + "Confirm in your wallet (network fee applies)…");
      }
    }
    if (!hash) {
      try {
        hash = await LP.invoke(calls);
      } catch (_) {
        st.busy = "";
        LP.setStatus(s0, "Transaction cancelled.", "err");
        render();
        return;
      }
    }
    st.busy = "pending";
    LP.setStatus($("mintStatus"), "Transaction sent: ", "", LP.explorerTx(hash), LP.short(hash));
    render();
    const receipt = await LP.waitForReceipt(hash);
    st.busy = "";
    const s = $("mintStatus");
    if (!receipt) {
      LP.setStatus(s, "Confirmation is slow, check the explorer: ", "err", LP.explorerTx(hash), LP.short(hash));
    } else if (receipt.execution_status === "SUCCEEDED") {
      const ids = mintedIds(receipt);
      const paid = mintedPayment(receipt);
      LP.setStatus(s, "Minted! " + (ids.length ? ids.map((n) => "#" + n).join(", ") + " · " : ""), "ok", LP.explorerTx(hash), LP.short(hash));
      const see = el("button", { type: "button", className: "linklike", text: "See in gallery" });
      see.addEventListener("click", () => {
        gal.filter = "mine";
        gal.shown = GALLERY_PAGE;
        gal.search = "";
        $("galSearch").value = "";
        renderGallery();
        if (gal.mine === null) scanMine();
        $("gallery").scrollIntoView({ behavior: "smooth" });
      });
      const rcpt = {
        address, name: st.name || "Collection", ids, qty,
        total: paid ? paid.total : total,
        fee: paid ? paid.fee : split(total).fee,
        hash, account: LP.wallet.account, at: Date.now(), sponsored,
        images: st.meta ? st.meta.images : [],
      };
      const again = el("button", { type: "button", className: "linklike", text: "Receipt" });
      again.addEventListener("click", () => { if (window.LPReceipt) window.LPReceipt.open(rcpt); });
      s.append(" · ", see, " · ", again);
      if (window.LPReceipt) window.LPReceipt.open(rcpt);
    } else {
      LP.setStatus(s, `Transaction failed: ${LP.friendlyRevert(receipt.revert_reason)} · `, "err", LP.explorerTx(hash), LP.short(hash));
    }
    await loadInfo();
  }

  function mintedIds(receipt) {
    const out = [];
    for (const ev of receipt.events || []) {
      if (!LP.sameAddr(ev.from_address, address) || !ev.keys || !LP.sameAddr(ev.keys[0], LP.SEL.Minted)) continue;
      if (LP.wallet.account && ev.keys[1] && !LP.sameAddr(ev.keys[1], LP.wallet.account)) continue;
      const first = LP.u256(ev.data[0], ev.data[1]);
      const n = LP.num(ev.data[2]);
      for (let k = 0n; k < BigInt(n) && out.length < 50; k++) out.push((first + k).toString());
    }
    return out;
  }

  /** Amount paid and platform fee summed over this wallet's Minted events. */
  function mintedPayment(receipt) {
    let total = 0n;
    let fee = 0n;
    let found = false;
    for (const ev of receipt.events || []) {
      if (!LP.sameAddr(ev.from_address, address) || !ev.keys || !LP.sameAddr(ev.keys[0], LP.SEL.Minted)) continue;
      if (LP.wallet.account && ev.keys[1] && !LP.sameAddr(ev.keys[1], LP.wallet.account)) continue;
      if (!ev.data || ev.data.length < 7) continue;
      total += LP.u256(ev.data[3], ev.data[4]);
      fee += LP.u256(ev.data[5], ev.data[6]);
      found = true;
    }
    return found ? { total, fee } : null;
  }

  function onMintClick() {
    if (!LP.wallet.account) return LP.openWalletDialog();
    if (!LP.wallet.chainOk) return LP.switchChain();
    mint();
  }

  // ------------------------------------------------------------------
  // Gallery: minted tokens read straight from the chain (owner_of, token_uri).
  // ------------------------------------------------------------------
  const GALLERY_PAGE = 24;
  const gal = {
    filter: "all",
    sort: "desc",
    search: "",
    shown: GALLERY_PAGE,
    minted: -1,
    revealed: null,
    owners: new Map(),
    uris: new Map(),
    cards: new Map(),
    mine: null,
    mineFor: "",
    scanning: false,
    gen: 0,
    currentId: 0,
    navIds: null,
  };

  function getCard(id) {
    let c = gal.cards.get(id);
    if (c) return c;
    const img = el("img", { alt: "", loading: "lazy", decoding: "async" });
    const media = el("div", { className: "media" }, img);
    media.dataset.mono = "#" + id;
    const owner = el("span", { className: "owner" });
    const node = el("button", { type: "button", className: "nft-card", dataset: { id: String(id) } },
      media, el("div", { className: "nft-info" }, el("span", { className: "id", text: "#" + id }), owner));
    node.addEventListener("click", () => openToken(id));
    c = { el: node, img, media, owner, uri: "" };
    gal.cards.set(id, c);
    return c;
  }

  function paintOwner(id) {
    const c = gal.cards.get(id);
    const o = gal.owners.get(id);
    if (!c || !o) return;
    const mine = LP.wallet.account && LP.sameAddr(o, LP.wallet.account);
    c.owner.textContent = mine ? "You" : LP.short(o);
    c.el.classList.toggle("is-mine", !!mine);
  }

  async function paintMeta(id) {
    const c = gal.cards.get(id);
    const uri = gal.uris.get(id);
    if (!c || !uri || c.uri === uri) return;
    c.uri = uri;
    const m = LP.parseTokenMeta(await LP.fetchJson(uri));
    if (c.uri !== uri) return;
    if (!m) { c.uri = ""; c.media.classList.add("broken"); return; }
    LP.setImage(c.img, m.images);
    c.img.alt = m.name || "#" + id;
  }

  async function hydrate(ids, gen) {
    const needUri = ids.filter((id) => !gal.uris.has(id));
    const reqs = [
      ...ids.map((id) => LP.callReq(address, LP.SEL.owner_of, [LP.toHex(id), "0x0"])),
      ...needUri.map((id) => LP.callReq(address, LP.SEL.token_uri, [LP.toHex(id), "0x0"])),
    ];
    let res;
    try { res = await LP.rpcMany("starknet_call", reqs); } catch (_) { return; }
    if (gen !== gal.gen) return;
    ids.forEach((id, k) => {
      const r = res[k];
      if (r && r.result && r.result[0]) { gal.owners.set(id, LP.addr64(r.result[0])); paintOwner(id); }
    });
    needUri.forEach((id, k) => {
      const r = res[ids.length + k];
      const uri = r && r.result ? LP.decodeByteArray(r.result) : null;
      if (uri) gal.uris.set(id, uri);
    });
    let next = 0;
    const worker = async () => { while (next < ids.length) { const id = ids[next++]; await paintMeta(id); } };
    await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
  }

  function galleryIds() {
    const minted = st.info ? Number(st.info.minted) : 0;
    if (gal.search) {
      const n = Number(gal.search);
      return Number.isInteger(n) && n >= 1 && n <= minted ? [n] : [];
    }
    const ids = gal.filter === "mine" ? (gal.mine || []).slice() : Array.from({ length: minted }, (_, k) => k + 1);
    ids.sort((a, b) => (gal.sort === "asc" ? a - b : b - a));
    return ids;
  }

  function galMessage(text) {
    $("galMsg").textContent = text || "";
    $("galMsg").hidden = !text;
  }

  function skeleton(n) {
    $("galGrid").replaceChildren(...Array.from({ length: n }, () =>
      el("div", { className: "nft-card skeleton", "aria-hidden": "true" }, el("div", { className: "media" }), el("div", { className: "nft-info" }))));
  }

  function renderGallery() {
    const gen = ++gal.gen;
    const minted = st.info ? Number(st.info.minted) : 0;
    $("galCount").textContent = st.info ? `${minted.toLocaleString("en-US")} minted` : "";
    for (const [id, on] of [["galAll", gal.filter === "all"], ["galMine", gal.filter === "mine"]]) {
      $(id).classList.toggle("is-active", on);
      $(id).setAttribute("aria-selected", String(on));
    }
    $("galMineCount").textContent = gal.mine && LP.wallet.account ? `(${gal.mine.length})` : "";
    $("galMore").hidden = true;
    if (!st.info) { skeleton(6); galMessage(""); return; }
    if (gal.filter === "mine") {
      if (!LP.wallet.account) { $("galGrid").replaceChildren(); galMessage("Connect your wallet to see your NFTs."); return; }
      if (gal.mine === null || gal.scanning) { skeleton(4); galMessage("Looking for your NFTs…"); return; }
    }
    const ids = galleryIds();
    if (!ids.length) {
      $("galGrid").replaceChildren();
      galMessage(gal.search ? `#${gal.search} has not been minted yet.` : gal.filter === "mine" ? "This wallet does not hold any NFT of this collection yet." : "Nothing minted yet. Be the first.");
      return;
    }
    galMessage("");
    const visible = ids.slice(0, gal.shown);
    $("galGrid").replaceChildren(...visible.map((id) => getCard(id).el));
    visible.forEach(paintOwner);
    $("galMore").hidden = ids.length <= visible.length;
    hydrate(visible, gen);
  }

  async function scanMine() {
    if (!LP.wallet.account || !st.info || gal.scanning) return;
    const account = LP.wallet.account;
    gal.scanning = true;
    renderGallery();
    try {
      const minted = Number(st.info.minted);
      const bal = await LP.call(address, LP.SEL.balance_of, [account]);
      const mine = [];
      if (LP.u256(bal[0], bal[1]) > 0n) {
        const ids = Array.from({ length: minted }, (_, k) => k + 1);
        const res = await LP.rpcMany("starknet_call", ids.map((id) => LP.callReq(address, LP.SEL.owner_of, [LP.toHex(id), "0x0"])));
        ids.forEach((id, k) => {
          const r = res[k];
          if (r && r.result && r.result[0]) {
            gal.owners.set(id, LP.addr64(r.result[0]));
            if (LP.sameAddr(r.result[0], account)) mine.push(id);
          }
        });
      }
      if (account === LP.wallet.account) { gal.mine = mine; gal.mineFor = account; }
    } catch (e) {
      console.warn("scan failed", e);
      gal.mine = null;
    } finally {
      gal.scanning = false;
    }
    renderGallery();
  }

  function syncGallery() {
    if (!st.info) { renderGallery(); return; }
    const minted = Number(st.info.minted);
    const revealed = st.info.revealed;
    if (gal.revealed !== null && gal.revealed !== revealed) { gal.uris.clear(); gal.cards.clear(); }
    const changed = minted !== gal.minted || revealed !== gal.revealed;
    const accountChanged = gal.mineFor !== LP.wallet.account;
    gal.minted = minted;
    gal.revealed = revealed;
    if (changed || accountChanged) {
      gal.mine = null;
      gal.mineFor = LP.wallet.account;
      renderGallery();
    }
    if (gal.filter === "mine" && gal.mine === null && LP.wallet.account) scanMine();
  }

  function stepToken(delta) {
    const ids = gal.navIds || galleryIds();
    const pos = ids.indexOf(gal.currentId);
    if (pos === -1) return;
    const target = ids[pos + delta];
    if (target !== undefined) openToken(target, gal.navIds);
  }

  /** navIds: the list ← / → walk through (the rarity grid passes its own order). */
  async function openToken(id, navIds) {
    gal.currentId = id;
    gal.navIds = navIds || null;
    const ids = gal.navIds || galleryIds();
    const pos = ids.indexOf(id);
    if ($("tdPrev")) $("tdPrev").disabled = pos <= 0;
    if ($("tdNext")) $("tdNext").disabled = pos === -1 || pos >= ids.length - 1;

    const d = $("tokenDialog");
    $("tdId").textContent = "#" + id;
    $("tdName").textContent = "…";
    $("tdDesc").textContent = "";
    $("tdAttrs").replaceChildren();
    const img = $("tdImg");
    img.removeAttribute("src");
    img.alt = "";
    img.closest(".media").classList.remove("loaded", "broken");
    const owner = gal.owners.get(id);
    const ownerEl = $("tdOwner");
    const unminted = st.info && BigInt(id) > st.info.minted;
    ownerEl.textContent = owner ? (LP.wallet.account && LP.sameAddr(owner, LP.wallet.account) ? `You · ${LP.short(owner)}` : owner) : unminted ? "Not minted yet" : "—";
    if (owner) ownerEl.href = LP.explorerContract(owner); else ownerEl.removeAttribute("href");
    const tpl = typeof LP.C.tokenUrlTemplate === "string" ? LP.C.tokenUrlTemplate : "";
    const market = tpl ? LP.safeUrl(tpl.replace("{contract}", address).replace("{id}", String(id))) : "";
    $("tdMarket").hidden = !market;
    if (market) $("tdMarket").href = market;
    if (!d.open) d.showModal();

    let uri = gal.uris.get(id);
    if (!uri) {
      try {
        const res = await LP.call(address, LP.SEL.token_uri, [LP.toHex(id), "0x0"]);
        uri = LP.decodeByteArray(res) || "";
        if (uri) gal.uris.set(id, uri);
      } catch (_) {}
    }
    const m = uri ? LP.parseTokenMeta(await LP.fetchJson(uri)) : null;
    if ($("tdId").textContent !== "#" + id) return;
    if (!m) { $("tdName").textContent = "Metadata could not be loaded. Try again shortly."; img.closest(".media").classList.add("broken"); return; }
    $("tdName").textContent = m.name || "#" + id;
    $("tdDesc").textContent = m.description;
    img.alt = m.name || "";
    LP.setImage(img, m.images);
    const tok = rar.tokens.get(id);
    const attrRows = m.attrs.map(([k, v]) => {
      const counts = rar.traits.get(k);
      const pct = tok && counts && counts.has(v) ? ` · ${fmtPct(counts.get(v))}` : "";
      return el("div", null, el("dt", { text: k }), el("dd", { text: v + pct }));
    });
    if (tok) attrRows.unshift(el("div", { className: "attr-rank" }, el("dt", { text: "Rarity rank" }), el("dd", { text: `#${tok.rank} of ${rar.tokens.size.toLocaleString("en-US")}` })));
    $("tdAttrs").replaceChildren(...attrRows);
  }

  function initGallery() {
    $("galAll").addEventListener("click", () => { gal.filter = "all"; gal.shown = GALLERY_PAGE; renderGallery(); });
    $("galMine").addEventListener("click", () => {
      gal.filter = "mine";
      gal.shown = GALLERY_PAGE;
      renderGallery();
      if (!LP.wallet.account) { LP.openWalletDialog(); return; }
      if (gal.mine === null) scanMine();
    });
    $("galSort").addEventListener("change", (e) => { gal.sort = e.target.value === "asc" ? "asc" : "desc"; gal.shown = GALLERY_PAGE; renderGallery(); });
    let timer = 0;
    $("galSearch").addEventListener("input", (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => { gal.search = String(e.target.value).replace(/[^0-9]/g, "").slice(0, 7); renderGallery(); }, 250);
    });
    $("galMore").addEventListener("click", () => { gal.shown += GALLERY_PAGE; renderGallery(); });
    const d = $("tokenDialog");
    $("tdClose").addEventListener("click", () => d.close());
    if ($("tdPrev")) $("tdPrev").addEventListener("click", () => stepToken(-1));
    if ($("tdNext")) $("tdNext").addEventListener("click", () => stepToken(1));
    document.addEventListener("keydown", (e) => {
      if (!d.open) return;
      if (e.key === "ArrowLeft") { e.preventDefault(); stepToken(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); stepToken(1); }
    });
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
    renderGallery();
  }

  // ------------------------------------------------------------------
  // Rarity: trait frequencies and rank, computed in the browser from the
  // revealed metadata folder (base URI + id). Only on demand: one JSON per token.
  // Score per token = sum over trait types of N / count(its value); a missing
  // trait counts as the value "None". Equal scores share a rank.
  // ------------------------------------------------------------------
  const RAR_MAX = 10000;
  const RAR_PAGE = 48;
  const rar = {
    state: "idle",       // idle | loading | done
    tokens: new Map(),   // id -> { traits: Map<type, value>, name, images, score, rank }
    traits: new Map(),   // type -> Map<value, count>
    filters: new Map(),  // type -> Set<value>
    cards: new Map(),
    sort: "rare",
    mintedOnly: false,
    shown: RAR_PAGE,
    total: 0,
    failed: 0,
    gen: 0,
  };

  const fmtPct = (count) => {
    const p = rar.tokens.size ? (count * 100) / rar.tokens.size : 0;
    return (p < 1 ? p.toFixed(2) : p.toFixed(1)) + "%";
  };

  /** How many tokens the ranking covers: the whole collection up to 10,000. */
  function rarScope() {
    const i = st.info;
    if (!i || !i.revealed) return 0;
    const supply = Number(i.supply);
    return supply <= RAR_MAX ? supply : Math.min(Number(i.minted), RAR_MAX);
  }

  function syncRarity() {
    const n = rarScope();
    $("rarity").hidden = !n;
    if (n && rar.state === "idle") $("rarBtn").textContent = `Compute rarity (${n.toLocaleString("en-US")} NFTs)`;
  }

  const valueOf = (tok, type) => (tok.traits.has(type) ? tok.traits.get(type) : "None");

  function rankTokens(metas) {
    const tokens = new Map();
    const traits = new Map();
    metas.forEach((j, id) => {
      const m = j ? LP.parseTokenMeta(j) : null;
      if (!m) return;
      const t = new Map();
      for (const [k, v] of m.attrs) if (k && !t.has(k)) t.set(k, v === "" ? "None" : v);
      tokens.set(id, { traits: t, name: m.name, images: m.images, score: 0, rank: 0 });
      for (const k of t.keys()) if (!traits.has(k)) traits.set(k, new Map());
    });
    for (const tok of tokens.values()) {
      for (const [k, counts] of traits) { const v = valueOf(tok, k); counts.set(v, (counts.get(v) || 0) + 1); }
    }
    const n = tokens.size;
    for (const tok of tokens.values()) {
      let s = 0;
      for (const [k, counts] of traits) s += n / counts.get(valueOf(tok, k));
      tok.score = s;
    }
    const order = [...tokens.entries()].sort((a, b) => b[1].score - a[1].score || a[0] - b[0]);
    order.forEach(([, tok], k) => {
      const prev = k > 0 ? order[k - 1][1] : null;
      tok.rank = prev && Math.abs(prev.score - tok.score) < 1e-9 ? prev.rank : k + 1;
    });
    return { tokens, traits };
  }

  async function computeRarity() {
    if (rar.state === "loading" || !rarScope()) return;
    const gen = ++rar.gen;
    rar.state = "loading";
    const btn = $("rarBtn");
    btn.disabled = true;
    btn.classList.add("busy");
    const fill = $("rarFill");
    const bar = $("rarProgress");
    const setPct = (p) => { fill.style.width = p + "%"; bar.setAttribute("aria-valuenow", String(Math.round(p))); };
    const stop = (text, kind) => {
      rar.state = "idle";
      btn.disabled = false;
      btn.classList.remove("busy");
      bar.hidden = true;
      LP.setStatus($("rarStatus"), text, kind);
    };
    let base = "";
    try { base = LP.decodeByteArray(await LP.call(address, LP.SEL.base_uri)) || ""; } catch (_) {}
    if (gen !== rar.gen) return;
    if (!base) { stop("The metadata folder could not be read. Try again shortly.", "err"); return; }
    const n = rarScope();
    const metas = new Map();
    let next = 1;
    let done = 0;
    let ok = 0;
    bar.hidden = false;
    setPct(1);
    LP.setStatus($("rarStatus"), `Reading metadata… 0 / ${n.toLocaleString("en-US")}`);
    const worker = async () => {
      while (next <= n && gen === rar.gen) {
        // A folder that serves nothing: stop instead of waiting on every token.
        if (done >= 24 && ok === 0) return;
        const id = next++;
        const j = await LP.fetchJson(base + id);
        if (gen !== rar.gen) return;
        metas.set(id, j);
        done++;
        if (j) ok++;
        if (done % 10 === 0 || done === n) {
          setPct((done * 100) / n);
          LP.setStatus($("rarStatus"), `Reading metadata… ${done.toLocaleString("en-US")} / ${n.toLocaleString("en-US")}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, n) }, worker));
    if (gen !== rar.gen) return;
    if (!ok) { stop("The metadata of this collection could not be loaded from IPFS. Try again shortly.", "err"); return; }
    const { tokens, traits } = rankTokens(metas);
    Object.assign(rar, { tokens, traits, total: n, failed: n - tokens.size, state: "done", shown: RAR_PAGE });
    // Revealed token_uri is base + id: lets the token dialog open unminted tokens too.
    for (const id of tokens.keys()) if (!gal.uris.has(id)) gal.uris.set(id, base + id);
    rar.filters.clear();
    rar.cards.clear();
    btn.hidden = true;
    bar.hidden = true;
    LP.setStatus($("rarStatus"), traits.size ? "" : "This collection's metadata has no traits, so every NFT is equally rare.");
    $("rarBody").hidden = !traits.size;
    renderTraits();
    renderRarity();
  }

  function rarIds() {
    let ids = [...rar.tokens.keys()];
    if (rar.mintedOnly && st.info) ids = ids.filter((id) => BigInt(id) <= st.info.minted);
    for (const [type, set] of rar.filters) {
      if (set.size) ids = ids.filter((id) => set.has(valueOf(rar.tokens.get(id), type)));
    }
    const rank = (id) => rar.tokens.get(id).rank;
    if (rar.sort === "rare") ids.sort((a, b) => rank(a) - rank(b) || a - b);
    else if (rar.sort === "common") ids.sort((a, b) => rank(b) - rank(a) || a - b);
    else ids.sort((a, b) => a - b);
    return ids;
  }

  function rarCard(id) {
    let node = rar.cards.get(id);
    if (node) return node;
    const tok = rar.tokens.get(id);
    const img = el("img", { alt: tok.name || "#" + id, loading: "lazy", decoding: "async" });
    const media = el("div", { className: "media" }, img);
    media.dataset.mono = "#" + id;
    const minted = st.info && BigInt(id) <= st.info.minted;
    node = el("button", { type: "button", className: "nft-card rar-card", dataset: { id: String(id) } },
      media,
      el("div", { className: "nft-info" }, el("span", { className: "id", text: "#" + id }), el("span", { className: "rar-rank", text: "Rank " + tok.rank })),
      minted ? null : el("span", { className: "rar-tag", text: "Unminted" }));
    node.addEventListener("click", () => openToken(id, rarIds()));
    if (tok.images.length) LP.setImage(img, tok.images.slice()); else media.classList.add("broken");
    rar.cards.set(id, node);
    return node;
  }

  function renderTraits() {
    const types = [...rar.traits.keys()].sort((a, b) => a.localeCompare(b));
    $("rarTraits").replaceChildren(...types.map((type, k) => {
      const counts = rar.traits.get(type);
      const values = [...counts.entries()].sort((a, b) => a[1] - b[1] || String(a[0]).localeCompare(String(b[0])));
      const sel = rar.filters.get(type) || new Set();
      return el("details", { className: "rar-type", open: k < 4 || sel.size > 0 },
        el("summary", null, el("span", { text: type }), el("span", { className: "rar-n", text: String(counts.size) })),
        el("div", { className: "rar-values" }, ...values.map(([v, c]) => {
          const on = sel.has(v);
          const b = el("button", { type: "button", className: "rar-val" + (on ? " is-on" : ""), "aria-pressed": String(on), title: `${c} of ${rar.tokens.size}` },
            el("span", { className: "rar-v", text: v }), el("span", { className: "rar-pct", text: fmtPct(c) }));
          b.addEventListener("click", () => {
            const set = rar.filters.get(type) || new Set();
            if (set.has(v)) set.delete(v); else set.add(v);
            rar.filters.set(type, set);
            rar.shown = RAR_PAGE;
            b.classList.toggle("is-on", set.has(v));
            b.setAttribute("aria-pressed", String(set.has(v)));
            renderRarity();
          });
          return b;
        })));
    }));
  }

  function renderRarity() {
    if (rar.state !== "done") return;
    const ids = rarIds();
    const active = [...rar.filters.values()].reduce((n, s) => n + s.size, 0);
    const parts = [`${rar.tokens.size.toLocaleString("en-US")} ranked`];
    if (rar.total > rar.tokens.size) parts.push(`${rar.failed.toLocaleString("en-US")} could not be loaded`);
    if (active || rar.mintedOnly) parts.push(`${ids.length.toLocaleString("en-US")} match`);
    $("rarInfo").textContent = parts.join(" · ");
    $("rarClear").hidden = !active;
    const visible = ids.slice(0, rar.shown);
    $("rarGrid").replaceChildren(...visible.map(rarCard));
    $("rarMsg").textContent = ids.length ? "" : "No NFT matches these traits.";
    $("rarMsg").hidden = !!ids.length;
    $("rarMore").hidden = ids.length <= visible.length;
  }

  function initRarity() {
    $("rarBtn").addEventListener("click", computeRarity);
    $("rarSort").addEventListener("change", (e) => { rar.sort = ["rare", "common", "id"].includes(e.target.value) ? e.target.value : "rare"; rar.shown = RAR_PAGE; renderRarity(); });
    $("rarMintedOnly").addEventListener("change", (e) => { rar.mintedOnly = e.target.checked; rar.shown = RAR_PAGE; renderRarity(); });
    $("rarMore").addEventListener("click", () => { rar.shown += RAR_PAGE; renderRarity(); });
    $("rarClear").addEventListener("click", () => { rar.filters.clear(); rar.shown = RAR_PAGE; renderTraits(); renderRarity(); });
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  async function init() {
    LP.initChrome();
    if (!LP.factory) { fatal("Launchpad not live yet", "The launchpad factory has not been configured on this site."); return; }
    if (!address) { seoNoindex(); fatal("No collection selected", "This link is missing a valid collection address. Pick a collection from the home page."); return; }

    let v;
    try {
      v = await LP.verifyCollection(address);
    } catch (_) {
      fatal("Network unreachable", "Starknet could not be reached. Please reload the page in a moment.");
      return;
    }
    if (!v.ok) {
      seoNoindex();
      fatal("Not a collection of this launchpad",
        "This address was not created by the launchpad factory. The site will not interact with it. If someone sent you this link, it may be a scam.");
      return;
    }
    st.entry = v.entry;
    if (st.entry.hidden) {
      st.blocked = "Removed";
      seoNoindex();
      banner("danger", "✕", "Removed by the platform",
        "This collection was reported as unsafe and removed from the launchpad. Minting from this site is disabled.");
    } else if (!st.entry.verified) {
      banner("warn", "!", "Unverified collection",
        "Anyone can launch on this platform. This collection has not been verified: anyone can copy a name or artwork. Confirm this contract address on the creator's official channels before minting.");
    }
    document.querySelector(".mint-head").prepend(LP.trustChip(st.entry));

    $("mintBtn").addEventListener("click", onMintClick);
    $("qtyMinus").addEventListener("click", () => { st.qty = Math.max(1, st.qty - 1); render(); });
    $("qtyPlus").addEventListener("click", () => { st.qty = Math.min(maxQty(), st.qty + 1); render(); });
    if ($("qtyMax")) $("qtyMax").addEventListener("click", () => { st.qty = Math.max(1, maxQty()); render(); });
    LP.onWallet(() => { render(); loadInfo(); });
    initGallery();
    initRarity();
    LP.sponsorStatus().then((s) => { st.sponsor = s; render(); });
    await loadInfo();
    // Shared links (mint receipts) open on one token: collection.html?c=…&t=7
    const t = Number(LP.getParam("t"));
    if (st.info && Number.isInteger(t) && t >= 1 && t <= Number(st.info.minted)) openToken(t);
    setInterval(() => { if (!document.hidden && !st.busy) loadInfo(); }, REFRESH_MS);
    setInterval(tickCountdown, 1000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
