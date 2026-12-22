/* Collection page: profile, paid STRK mint and the on-chain gallery for ?c=<address>.
 * The page refuses to mint unless the factory lists the address, the collection is not
 * hidden, and its payment token is the configured STRK. */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const REFRESH_MS = 15000;
  const GALLERY_PAGE = 24;
  const SCAN_CHUNK = 40;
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
  };

  let upcomingRefreshSent = false;
  let mintBtnVisible = false;
  let postMintGen = 0;
  let shareRenderGen = 0;

  // ------------------------------------------------------------------
  // Search engines & OpenGraph: one canonical URL per collection; keep
  // missing, foreign and removed collections out of search results.
  // ------------------------------------------------------------------
  function headTag(selector, create) {
    let n = document.head.querySelector(selector);
    if (!n) { n = create(); document.head.append(n); }
    return n;
  }

  function setMeta(attr, key, content) {
    if (!content) return;
    headTag(`meta[${attr}="${key}"]`, () => el("meta", { [attr]: key })).setAttribute("content", content);
  }

  function seoIndexable(name) {
    const site = typeof (window.LPCONFIG || {}).siteUrl === "string" ? window.LPCONFIG.siteUrl.replace(/\/+$/, "") : "";
    const canonicalUrl = /^https:\/\/[^/]+$/.test(site) ? `${site}/collection?c=${address}` : "";
    if (canonicalUrl) {
      headTag('link[rel="canonical"]', () => el("link", { rel: "canonical" })).href = canonicalUrl;
      setMeta("property", "og:url", canonicalUrl);
    } else if (LP.safeUrl(location.href)) {
      setMeta("property", "og:url", location.href);
    }
    const label = (name || "this collection").slice(0, 64);
    const defaultDesc = `Mint ${label} NFTs on Starknet with STRK on ${LP.platformName}. Paid mints only, settled straight to the creator in one transaction.`;
    setMeta("name", "description", defaultDesc);

    const pageTitle = `${name || "Collection"} — ${LP.platformName}`;
    setMeta("property", "og:title", pageTitle);
    setMeta("name", "twitter:title", pageTitle);

    const cleanMetaDesc = st.meta && st.meta.description
      ? LP.clip(st.meta.description.replace(/\s+/g, " ").trim(), 200)
      : "";
    setMeta("property", "og:description", cleanMetaDesc || defaultDesc);
    setMeta("name", "twitter:description", cleanMetaDesc || defaultDesc);
  }

  function seoNoindex() {
    headTag('meta[name="robots"]', () => el("meta", { name: "robots" })).setAttribute("content", "noindex");
  }

  // ------------------------------------------------------------------
  // Banners & profile
  // ------------------------------------------------------------------
  function banner(kind, icon, title, text) {
    for (const b of $("banners").querySelectorAll(".banner b")) {
      if (b.textContent === title) return;
    }
    $("banners").append(el("div", { className: "banner banner-" + kind, role: kind === "danger" ? "alert" : null },
      el("span", { className: "icon", text: icon }), el("div", null, el("b", { text: title }), el("p", { text }))));
  }

  function fatal(title, text) {
    $("banners").replaceChildren();
    banner("danger", "✕", title, text);
    $("cName").textContent = "Collection unavailable";
    for (const id of ["mint", "details", "gallery"]) $(id).hidden = true;
    if ($("mobileMintBar")) $("mobileMintBar").hidden = true;
    document.querySelector(".profile-head").hidden = true;
    $("bannerMedia").hidden = true;
  }

  function renderProfile() {
    $("cName").textContent = st.name || "Untitled collection";
    document.title = `${st.name || "Collection"} — ${LP.platformName}`;
    if (!st.entry.hidden) seoIndexable(st.name);
    const chips = [LP.trustChip(st.entry)];
    if (st.symbol) chips.push(LP.chip(st.symbol));
    chips.push(el("span", { className: "small muted" }, "by ",
      el("a", { className: "mono", href: "creator.html?a=" + st.entry.creator, title: "View creator profile", text: LP.short(st.entry.creator) })));
    $("cChips").replaceChildren(...chips);
    if ($("cActions")) {
      const shareCardBtn = el("button", { type: "button", className: "btn-copy", id: "shareCardBtn", text: "Share card" });
      shareCardBtn.addEventListener("click", () => openShareDialog());
      $("cActions").replaceChildren(
        LP.copyButton(location.href, "Share link"),
        shareCardBtn,
        el("a", { className: "btn-copy", href: LP.explorerContract(address), target: "_blank", rel: "noopener noreferrer", text: "Voyager ↗" }),
      );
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

    if (!st.entry || !st.entry.hidden) {
      const cleanDesc = m.description ? LP.clip(m.description.replace(/\s+/g, " ").trim(), 200) : "";
      if (cleanDesc) {
        setMeta("property", "og:description", cleanDesc);
        setMeta("name", "twitter:description", cleanDesc);
      }
      const ogImg = (m.images || []).find((u) => LP.safeUrl(u));
      if (ogImg) {
        const alt = `${st.name || "Collection"} — ${LP.platformName}`;
        setMeta("property", "og:image", ogImg);
        setMeta("name", "twitter:image", ogImg);
        setMeta("property", "og:image:alt", alt);
        setMeta("name", "twitter:image:alt", alt);
      }
    }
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
      ["Per transaction", "Up to " + (i.maxPerWallet > 0 ? Math.min(i.maxPerWallet, LP.LIMITS.maxPerTx) : LP.LIMITS.maxPerTx)],
      ["Mint start", i.mintStart ? LP.fmtDate(i.mintStart) : "At launch"],
      ["Metadata", metaState],
      ["Launched", LP.fmtDate(st.entry.createdAt)],
    ];
    $("detailsList").replaceChildren(...rows.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", null, v)]));
  }

  // ------------------------------------------------------------------
  // Data
  // ------------------------------------------------------------------
  let loadInfoGen = 0;

  async function loadInfo() {
    const myGen = ++loadInfoGen;
    try {
      const [d] = await LP.loadCollections([address]);
      if (!d) throw new Error("read failed");
      if (myGen !== loadInfoGen) return;
      const first = !st.info;
      const nameChanged = d.name && d.name !== st.name;
      Object.assign(st, { info: d.info, name: d.name, symbol: d.symbol });
      if (d.contractUri !== st.contractUri) {
        st.contractUri = d.contractUri;
        LP.fetchJson(d.contractUri).then((j) => {
          if (st.contractUri !== d.contractUri) return; // changed again meanwhile
          st.meta = LP.parseCollectionMeta(j);
          renderMeta();
          if (!j) st.contractUri = ""; // not readable (IPFS gateways down?): try again on a later refresh
        });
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
        if (myGen !== loadInfoGen) return;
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
      if (first || nameChanged) renderProfile();
      renderDetails();
    } catch (e) {
      if (myGen !== loadInfoGen) return;
      console.warn("read failed", e);
      st.rpcDown = true;
    }
    render();
    syncGallery();
  }

  // ------------------------------------------------------------------
  // Mint & Mobile Sticky Mint Bar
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

  function syncMobileBar(label, enabled) {
    const bar = $("mobileMintBar");
    if (!bar) return;
    const i = st.info;
    const mintSec = $("mint");
    bar.hidden = !i || !!st.blocked || Boolean(mintSec && mintSec.hidden) || mintBtnVisible;
    if (i) {
      const status = LP.statusOf(i);
      if ($("mmStatus")) {
        $("mmStatus").textContent = status === "upcoming"
          ? "Starts in " + LP.fmtCountdown(i.mintStart - LP.chainNow(i))
          : `${LP.STATUS_LABEL[status]} · ${i.minted.toLocaleString("en-US")} / ${i.supply.toLocaleString("en-US")}`;
      }
      if ($("mmPrice")) {
        $("mmPrice").textContent = st.qty > 1
          ? `${LP.fmtToken(i.price * BigInt(st.qty))} (${st.qty}×)`
          : LP.fmtToken(i.price);
      }
    }
    const mmBtn = $("mmActionBtn");
    if (mmBtn && label !== undefined) {
      mmBtn.textContent = label;
      mmBtn.disabled = !enabled;
      mmBtn.classList.toggle("busy", !!st.busy);
    }
  }

  function render() {
    const i = st.info;
    const status = LP.statusOf(i);
    const chip = $("saleChip");
    chip.className = "chip chip-" + status;
    chip.textContent = LP.STATUS_LABEL[status];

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
    $("qtyMinus").disabled = st.qty <= 1 || !!st.busy;
    $("qtyPlus").disabled = st.qty >= mq || !!st.busy;
    if ($("qtyMax")) $("qtyMax").disabled = st.qty >= mq || mq <= 1 || !!st.busy;

    if (i) {
      const total = i.price * BigInt(st.qty);
      const { fee, creator } = split(total);
      $("bdQty").textContent = String(st.qty);
      $("bdTotal").textContent = LP.fmtToken(total);
      $("bdCreator").textContent = LP.fmtToken(creator);
      $("bdFee").textContent = LP.fmtToken(fee);
      $("bdFeePct").textContent = LP.fmtBps(i.feeBps);
      $("bdPay").textContent = LP.fmtToken(total);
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
    } else if (st.busy === "checking") {
      label = "Checking…";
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
    syncMobileBar(label, enabled);
    tickCountdown(true);
  }

  function tickCountdown(fromRender = false) {
    const i = st.info;
    const c = $("countdown");
    if (!c) return;
    const status = LP.statusOf(i);
    const wasUpcoming = c.dataset.wasUpcoming === "1";
    const isUpcoming = !!(i && status === "upcoming");
    c.dataset.wasUpcoming = isUpcoming ? "1" : "0";
    if (isUpcoming) {
      upcomingRefreshSent = false;
      const text = "Starts in " + LP.fmtCountdown(i.mintStart - LP.chainNow(i));
      c.textContent = text;
      c.hidden = false;
      if ($("mmStatus")) $("mmStatus").textContent = text;
    } else {
      c.hidden = true;
      if (i && wasUpcoming && status === "live") {
        if (!fromRender) render();
        if (!upcomingRefreshSent && !st.busy && Date.now() - (i.fetchedAt || 0) > 1500) {
          upcomingRefreshSent = true;
          loadInfo();
        }
      }
    }
  }

  async function showPostMintCard(ids, openReceipt) {
    const card = $("postMintCard");
    if (!card || !ids || !ids.length) return;
    const myGen = ++postMintGen;
    const firstId = Number(ids[0]);

    const badgeItems = [LP.chip("Just minted", "live")];
    const maxBadges = 6;
    for (const id of ids.slice(0, maxBadges)) badgeItems.push(LP.chip("#" + id));
    if (ids.length > maxBadges) badgeItems.push(LP.chip("+" + (ids.length - maxBadges) + " more"));

    const dismissBtn = el("button", { type: "button", className: "dialog-x", "aria-label": "Dismiss", text: "×" });
    dismissBtn.addEventListener("click", () => { card.hidden = true; });

    const thumbImg = el("img", { alt: `${st.name || "NFT"} #${firstId}` });
    const thumbMedia = el("div", { className: "media post-mint-media" }, thumbImg);
    LP.monogram(thumbMedia, st.name || "#" + firstId, address);
    if (st.meta && st.meta.images && st.meta.images.length) {
      LP.setImage(thumbImg, st.meta.images);
    }

    const revealText = st.info && st.info.frozen
      ? "Revealed · metadata frozen"
      : st.info && st.info.revealed
        ? "Revealed on-chain"
        : "Placeholder · hidden until reveal";
    const titleEl = el("b", { text: `${st.name || "Token"} #${firstId}` });
    const subEl = el("p", { className: "small muted", text: revealText });

    const inspectBtn = el("button", { type: "button", className: "btn btn-ghost btn-sm", text: "Inspect NFT" });
    inspectBtn.addEventListener("click", () => {
      if (Number.isInteger(firstId) && firstId > 0) openToken(firstId);
    });
    const shareBtn = el("button", { type: "button", className: "btn btn-ghost btn-sm", text: "Receipt & share" });
    shareBtn.addEventListener("click", openReceipt);

    card.replaceChildren(
      el("div", { className: "mint-head post-mint-head" },
        el("div", { className: "row-wrap post-mint-badges" }, ...badgeItems),
        dismissBtn,
      ),
      el("div", { className: "post-mint-grid" },
        thumbMedia,
        el("div", { className: "post-mint-copy" }, titleEl, subEl),
      ),
      el("div", { className: "row-wrap post-mint-actions" }, inspectBtn, shareBtn),
    );
    card.hidden = false;

    if (!Number.isInteger(firstId) || firstId <= 0) return;
    let uri = gal.uris.get(firstId) || "";
    if (!uri) {
      try {
        const res = await LP.call(address, LP.SEL.token_uri, [LP.toHex(firstId), "0x0"]);
        uri = LP.decodeByteArray(res) || "";
        if (uri) gal.uris.set(firstId, uri);
      } catch (_) {}
    }
    if (myGen !== postMintGen || !uri) return;
    let tm = null;
    try { tm = LP.parseTokenMeta(await LP.fetchJson(uri)); } catch (_) {}
    if (myGen !== postMintGen || !tm) return;
    if (tm.name) titleEl.textContent = tm.name;
    if (tm.images && tm.images.length) {
      thumbImg.alt = tm.name || "#" + firstId;
      LP.setImage(thumbImg, tm.images);
    }
    if (tm.attrs && tm.attrs.length) {
      subEl.textContent = `${revealText} · ${tm.attrs.length} ${tm.attrs.length === 1 ? "trait" : "traits"}`;
    }
  }

  async function mint() {
    const i = st.info;
    if (!i || st.busy || st.blocked || !LP.tokenOk(i) || LP.statusOf(i) !== "live") return;
    const seenPrice = i.price;
    const qty = st.qty;
    if (!(await LP.ensureReady())) return;
    if (st.busy || st.blocked) return;

    st.busy = "checking";
    render();

    const account = LP.wallet.account;
    let v, fresh, freshMintedByMe = 0, freshBalance = null;
    try {
      const [ver, cols, walletRes] = await Promise.all([
        LP.verifyCollection(address),
        LP.loadCollections([address]),
        LP.rpcMany("starknet_call", [
          LP.callReq(address, LP.SEL.minted_by, [account]),
          LP.callReq(LP.paymentToken, LP.SEL.balance_of, [account]),
        ]),
      ]);
      v = ver;
      if (!v) throw new Error("verify failed");
      if (v.ok && !v.entry.hidden) {
        fresh = cols && cols[0];
        if (!fresh || !fresh.info || !walletRes[0] || !walletRes[0].result || !walletRes[1] || !walletRes[1].result) {
          throw new Error("state read failed");
        }
        freshMintedByMe = LP.num(walletRes[0].result[0]);
        freshBalance = LP.u256(walletRes[1].result[0], walletRes[1].result[1]);
      }
    } catch (_) {
      st.busy = "";
      render();
      LP.setStatus($("mintStatus"), "Could not verify current sale state. Please try again.", "err");
      return;
    }

    if (!v.ok || v.entry.hidden) {
      st.entry = v.entry || st.entry;
      st.blocked = v.ok ? "Removed" : "Invalid";
      st.busy = "";
      seoNoindex();
      if (st.entry) renderProfile();
      if (v.ok) {
        banner("danger", "✕", "Removed by the platform",
          "This collection was reported as unsafe and removed from the launchpad. Minting from this site is disabled.");
        LP.setStatus($("mintStatus"), "This collection was removed from the launchpad.", "err");
      } else {
        banner("danger", "✕", "Not a collection of this launchpad",
          "This address is not registered in the launchpad factory. Minting from this site is disabled.");
        LP.setStatus($("mintStatus"), "This address is not a valid launchpad collection.", "err");
      }
      render();
      return;
    }

    if (!LP.wallet.account || !LP.sameAddr(LP.wallet.account, account)) {
      st.busy = "";
      render();
      LP.setStatus($("mintStatus"), "Wallet account changed. Please click Mint again.", "err");
      return;
    }

    st.entry = v.entry;
    st.info = fresh.info;
    if (fresh.name) st.name = fresh.name;
    if (fresh.symbol) st.symbol = fresh.symbol;
    st.mintedByMe = freshMintedByMe;
    st.balance = freshBalance;
    st.walletFor = LP.wallet.account;
    renderDetails();

    if (!LP.tokenOk(st.info)) {
      st.blocked = "Wrong payment token";
      st.busy = "";
      banner("danger", "✕", "Minting disabled", "This collection does not use the official STRK token of this launchpad.");
      render();
      LP.setStatus($("mintStatus"), "This collection does not use the official STRK token of this launchpad.", "err");
      return;
    }

    const freshStatus = LP.statusOf(st.info);
    if (freshStatus !== "live") {
      st.busy = "";
      render();
      const msg = freshStatus === "soldout"
        ? "This collection has sold out."
        : freshStatus === "upcoming"
          ? "Sale has not started on-chain yet."
          : "Sale is no longer active.";
      LP.setStatus($("mintStatus"), msg, "err");
      return;
    }

    if (qty > maxQty()) {
      st.busy = "";
      render();
      LP.setStatus($("mintStatus"), "Not enough remaining supply or wallet limit reached.", "err");
      return;
    }

    if (st.balance !== null && st.balance < st.info.price * BigInt(qty)) {
      st.busy = "";
      render();
      LP.setStatus($("mintStatus"), `Insufficient ${LP.symbol} balance.`, "err");
      return;
    }

    const verifiedPrice = st.info.price;
    if (verifiedPrice !== seenPrice) {
      st.busy = "";
      render();
      const ok = await LP.confirmDialog(
        "Price updated on-chain",
        [
          ["Previous price", LP.fmtToken(seenPrice)],
          ["Current price", LP.fmtToken(verifiedPrice)],
          ["Total for " + qty, LP.fmtToken(verifiedPrice * BigInt(qty))],
        ],
        {
          note: "The creator changed the mint price while this page was open. Confirm to mint at the updated price.",
          okText: "Mint at new price",
        },
      );
      if (!ok) {
        LP.setStatus($("mintStatus"), "Price changed on-chain. Review the updated total above.", "err");
        return;
      }
      if (!(await LP.ensureReady())) return;
      if (!LP.wallet.account || !LP.sameAddr(LP.wallet.account, account)) {
        LP.setStatus($("mintStatus"), "Wallet account changed. Please click Mint again.", "err");
        render();
        return;
      }
    }

    const total = verifiedPrice * BigInt(qty);
    const calls = [
      // Exact allowance only: never an unlimited approval.
      { contract_address: LP.paymentToken, entry_point: "approve", calldata: [address, ...LP.u256Calldata(total)] },
      { contract_address: address, entry_point: "mint", calldata: [LP.toHex(qty)] },
    ];
    st.busy = "confirm";
    render();
    let hash;
    try {
      hash = await LP.invoke(calls);
    } catch (_) {
      st.busy = "";
      LP.setStatus($("mintStatus"), "Transaction cancelled.", "err");
      render();
      return;
    }
    if ($("postMintCard")) $("postMintCard").hidden = true;
    st.busy = "pending";
    LP.setStatus($("mintStatus"), "Transaction sent: ", "", LP.explorerTx(hash), LP.short(hash));
    render();
    const receipt = await LP.waitForReceipt(hash);
    st.busy = "";
    const s = $("mintStatus");
    if (!receipt) {
      LP.setStatus(s, "Confirmation is slow, check the explorer: ", "err", LP.explorerTx(hash), LP.short(hash));
    } else if (receipt.execution_status === "SUCCEEDED") {
      const ids = mintedIds(receipt, account);
      for (const rawId of ids) {
        const numId = Number(rawId);
        if (Number.isInteger(numId) && numId > 0) gal.owners.set(numId, account);
      }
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
      const paid = mintedPayment(receipt, account) || split(total);
      const record = {
        address, name: st.name || "Collection", ids, qty, total: paid.total, fee: paid.fee, hash, account, at: Date.now(),
        images: (st.meta && st.meta.images) || [],
        loadImage: loadCorsSafeImage,
        draw: { emblem: drawBrandEmblem, brackets: drawHudBrackets, monogram: drawQuantumMonogram },
      };
      const openReceipt = () => window.LPReceipt.open(record);
      const again = el("button", { type: "button", className: "linklike", text: "Receipt" });
      again.addEventListener("click", openReceipt);
      s.append(" · ", see, " · ", again);
      if (ids.length) showPostMintCard(ids, openReceipt);
      openReceipt();
    } else {
      LP.setStatus(s, `Transaction failed: ${LP.friendlyRevert(receipt.revert_reason)} · `, "err", LP.explorerTx(hash), LP.short(hash));
    }
    await loadInfo();
  }

  function mintedIds(receipt, account) {
    const out = [];
    for (const ev of receipt.events || []) {
      if (!LP.sameAddr(ev.from_address, address) || !ev.keys || !LP.sameAddr(ev.keys[0], LP.SEL.Minted)) continue;
      if (ev.keys[1] && !LP.sameAddr(ev.keys[1], account)) continue;
      const first = LP.u256(ev.data[0], ev.data[1]);
      const n = LP.num(ev.data[2]);
      for (let k = 0n; k < BigInt(n) && out.length < 50; k++) out.push((first + k).toString());
    }
    return out;
  }

  /** Amount paid and platform fee from this wallet's Minted events, or null. */
  function mintedPayment(receipt, account) {
    let total = 0n, fee = 0n;
    for (const ev of receipt.events || []) {
      if (!LP.sameAddr(ev.from_address, address) || !ev.keys || !LP.sameAddr(ev.keys[0], LP.SEL.Minted)) continue;
      if ((ev.keys[1] && !LP.sameAddr(ev.keys[1], account)) || !ev.data || ev.data.length < 7) continue;
      total += LP.u256(ev.data[3], ev.data[4]);
      fee += LP.u256(ev.data[5], ev.data[6]);
    }
    return total > 0n ? { total, fee } : null;
  }

  function onMintClick() {
    if (!LP.wallet.account) return LP.openWalletDialog();
    if (!LP.wallet.chainOk) return LP.switchChain();
    mint();
  }

  function initMobileBar() {
    const infoBox = document.querySelector("#mobileMintBar .mobile-mint-info");
    if (infoBox) {
      infoBox.addEventListener("click", () => {
        if ($("mint")) $("mint").scrollIntoView({ behavior: "smooth" });
      });
    }
    if ($("mmActionBtn")) {
      $("mmActionBtn").addEventListener("click", () => {
        if (!LP.wallet.account) {
          if ($("mint")) $("mint").scrollIntoView({ behavior: "smooth" });
          LP.openWalletDialog();
          return;
        }
        onMintClick();
      });
    }
    if ("IntersectionObserver" in window && $("mintBtn")) {
      const io = new IntersectionObserver((entries) => {
        for (const entry of entries) mintBtnVisible = entry.isIntersecting;
        syncMobileBar();
      }, { threshold: 0.1 });
      io.observe($("mintBtn"));
    }
  }

  // ------------------------------------------------------------------
  // 1200x630 Quantum HUD Social Share Card Generator
  // ------------------------------------------------------------------
  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function drawHudBrackets(ctx, x, y, w, h, len, color, lineWidth = 2) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    // top-left
    ctx.moveTo(x, y + len); ctx.lineTo(x, y); ctx.lineTo(x + len, y);
    // top-right
    ctx.moveTo(x + w - len, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + len);
    // bottom-left
    ctx.moveTo(x, y + h - len); ctx.lineTo(x, y + h); ctx.lineTo(x + len, y + h);
    // bottom-right
    ctx.moveTo(x + w - len, y + h); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w, y + h - len);
    ctx.stroke();
    ctx.restore();
  }

  function drawBrandEmblem(ctx, x, y, size) {
    const s = size / 32;
    ctx.save();
    ctx.translate(x, y);
    roundRectPath(ctx, s, s, 30 * s, 30 * s, 8 * s);
    ctx.fillStyle = "#060b14";
    ctx.fill();
    ctx.strokeStyle = "rgba(244, 247, 252, 0.22)";
    ctx.lineWidth = 1.2 * s;
    ctx.stroke();

    ctx.save();
    ctx.translate(16 * s, 16 * s);
    ctx.rotate((-32 * Math.PI) / 180);
    ctx.beginPath();
    ctx.ellipse(0, 0, 11 * s, 4.8 * s, 0, 0, Math.PI * 2);
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.7 * s;
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.moveTo(16 * s, 7.4 * s);
    ctx.lineTo(17.95 * s, 14.05 * s);
    ctx.lineTo(24.6 * s, 16 * s);
    ctx.lineTo(17.95 * s, 17.95 * s);
    ctx.lineTo(16 * s, 24.6 * s);
    ctx.lineTo(14.05 * s, 17.95 * s);
    ctx.lineTo(7.4 * s, 16 * s);
    ctx.lineTo(14.05 * s, 14.05 * s);
    ctx.closePath();
    ctx.fillStyle = "#ec796b";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(16 * s, 16 * s, 2.1 * s, 0, Math.PI * 2);
    ctx.fillStyle = "#f4f7fc";
    ctx.fill();
    ctx.restore();
  }

  function drawQuantumMonogram(ctx, x, y, size, name, addr) {
    const palettes = [
      ["#1b1b6e", "#08081c"],
      ["#4d2520", "#120808"],
      ["#17405a", "#070f17"],
      ["#2b1f55", "#0b0817"],
      ["#123b38", "#060f0e"],
      ["#3d2a4a", "#0e0a12"],
    ];
    let h = 0;
    for (const ch of String(addr || name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const [c1, c2] = palettes[h % palettes.length];
    const cx = x + size / 2;
    const cy = y + size / 2;

    const grad = ctx.createRadialGradient(x + size * 0.32, y + size * 0.28, size * 0.05, cx, cy, size * 0.78);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, size, size);

    // Subtle crosshair axes
    ctx.strokeStyle = "rgba(222, 228, 255, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, y); ctx.lineTo(cx, y + size);
    ctx.moveTo(x, cy); ctx.lineTo(x + size, cy);
    ctx.stroke();

    // Quantum orbital rings
    ctx.save();
    ctx.translate(cx, cy);
    ctx.beginPath();
    ctx.arc(0, 0, size * 0.34, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(143, 213, 255, 0.18)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.save();
    ctx.rotate((-32 * Math.PI) / 180);
    ctx.beginPath();
    ctx.ellipse(0, 0, size * 0.39, size * 0.16, 0, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(143, 213, 255, 0.45)";
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(size * 0.39, 0, 4, 0, Math.PI * 2);
    ctx.fillStyle = "#8fd5ff";
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.rotate((54 * Math.PI) / 180);
    ctx.beginPath();
    ctx.ellipse(0, 0, size * 0.36, size * 0.14, 0, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(236, 121, 107, 0.42)";
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-size * 0.36, 0, 4, 0, Math.PI * 2);
    ctx.fillStyle = "#ec796b";
    ctx.fill();
    ctx.restore();
    ctx.restore();

    const letters = String(name || "?").trim().slice(0, 2).toUpperCase() || "?";
    ctx.fillStyle = "rgba(242, 243, 248, 0.92)";
    ctx.font = '600 96px "Space Grotesk", ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(letters, cx, cy + 4);
  }

  function drawChip(ctx, x, y, text, borderColor, textColor, bgColor = "rgba(10, 12, 20, 0.85)") {
    ctx.save();
    ctx.font = '500 14px "JetBrains Mono", ui-monospace, monospace';
    const padX = 12;
    const h = 28;
    const w = Math.ceil(ctx.measureText(text).width) + padX * 2;
    roundRectPath(ctx, x, y, w, h, 5);
    ctx.fillStyle = bgColor;
    ctx.fill();
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = textColor;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + padX, y + h / 2 + 0.5);
    ctx.restore();
    return w;
  }

  function wrapLines(ctx, text, maxWidth, maxLines) {
    const raw = String(text || "").trim() || "Untitled Collection";
    const words = raw.split(/\s+/);
    const lines = [];
    let cur = "";
    const pushBroken = (word) => {
      let chunk = "";
      for (const ch of word) {
        const test = chunk + ch;
        if (ctx.measureText(test).width > maxWidth && chunk) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk = test;
        }
      }
      return chunk;
    };
    for (const word of words) {
      const candidate = cur ? cur + " " + word : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        cur = candidate;
      } else {
        if (cur) lines.push(cur);
        cur = ctx.measureText(word).width > maxWidth ? pushBroken(word) : word;
      }
    }
    if (cur) lines.push(cur);
    if (lines.length <= maxLines) return lines;
    const out = lines.slice(0, maxLines);
    let last = out[maxLines - 1];
    while (last.length > 1 && ctx.measureText(last + "…").width > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    out[maxLines - 1] = last + "…";
    return out;
  }

  function drawShareCard(artImg = null) {
    const canvas = $("shareCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = 1200;
    const H = 630;
    ctx.clearRect(0, 0, W, H);

    // Base dark StarkQuanta background
    ctx.fillStyle = "#05060b";
    ctx.fillRect(0, 0, W, H);

    // Navy radial glow
    const gNavy = ctx.createRadialGradient(340, 60, 20, 380, 140, 640);
    gNavy.addColorStop(0, "rgba(18, 18, 104, 0.72)");
    gNavy.addColorStop(1, "rgba(5, 6, 11, 0)");
    ctx.fillStyle = gNavy;
    ctx.fillRect(0, 0, W, H);

    // Coral radial glow
    const gCoral = ctx.createRadialGradient(1080, 90, 20, 1040, 140, 480);
    gCoral.addColorStop(0, "rgba(236, 121, 107, 0.16)");
    gCoral.addColorStop(1, "rgba(5, 6, 11, 0)");
    ctx.fillStyle = gCoral;
    ctx.fillRect(0, 0, W, H);

    // Faint quantum lattice dots
    ctx.fillStyle = "rgba(222, 228, 255, 0.055)";
    for (let gx = 44; gx < W - 36; gx += 28) {
      for (let gy = 44; gy < H - 36; gy += 28) {
        ctx.fillRect(gx, gy, 1.3, 1.3);
      }
    }

    // Outer HUD panel border + coral corner brackets
    const pad = 28;
    ctx.strokeStyle = "rgba(222, 228, 255, 0.12)";
    ctx.lineWidth = 1;
    ctx.strokeRect(pad, pad, W - pad * 2, H - pad * 2);
    drawHudBrackets(ctx, pad, pad, W - pad * 2, H - pad * 2, 22, "#ec796b", 2);

    // Top brand header
    const leftX = 64;
    const rightEdge = W - 64;
    drawBrandEmblem(ctx, leftX, 54, 30);
    ctx.fillStyle = "#f2f3f8";
    ctx.font = '600 22px "Space Grotesk", ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(LP.platformName, leftX + 42, 69);

    const brandW = ctx.measureText(LP.platformName).width;
    ctx.fillStyle = "#636a80";
    ctx.font = '500 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("// ON-CHAIN NFT LAUNCHPAD", leftX + 56 + brandW, 70);

    // Network badge on top-right
    const netLabel = LP.network === "sepolia" ? "● SEPOLIA" : "● MAINNET";
    const netColor = LP.network === "sepolia" ? "#f4b860" : "#4ade9a";
    const netBorder = LP.network === "sepolia" ? "rgba(244, 184, 96, 0.38)" : "rgba(74, 222, 154, 0.34)";
    ctx.font = '500 13px "JetBrains Mono", ui-monospace, monospace';
    const netW = Math.ceil(ctx.measureText(netLabel).width) + 24;
    drawChip(ctx, rightEdge - netW, 55, netLabel, netBorder, netColor, "rgba(7, 8, 14, 0.9)");

    // Header divider hairline
    ctx.strokeStyle = "rgba(222, 228, 255, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(leftX, 102);
    ctx.lineTo(rightEdge, 102);
    ctx.stroke();

    // Left square artwork frame
    const artX = leftX;
    const artY = 126;
    const artSize = 440;
    ctx.save();
    roundRectPath(ctx, artX, artY, artSize, artSize, 10);
    ctx.clip();
    if (artImg) {
      const iw = artImg.naturalWidth || artSize;
      const ih = artImg.naturalHeight || artSize;
      const scale = Math.max(artSize / iw, artSize / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      ctx.drawImage(artImg, artX + (artSize - dw) / 2, artY + (artSize - dh) / 2, dw, dh);
    } else {
      drawQuantumMonogram(ctx, artX, artY, artSize, st.name, address);
    }
    ctx.restore();

    roundRectPath(ctx, artX, artY, artSize, artSize, 10);
    ctx.strokeStyle = "rgba(222, 228, 255, 0.16)";
    ctx.lineWidth = 1;
    ctx.stroke();
    drawHudBrackets(ctx, artX - 1, artY - 1, artSize + 2, artSize + 2, 14, "rgba(236, 121, 107, 0.85)", 1.5);

    // Right-side typography & telemetry
    const colX = 544;
    const colW = rightEdge - colX;
    const i = st.info;
    const status = LP.statusOf(i);

    ctx.fillStyle = "#ec796b";
    ctx.fillRect(colX, 141, 16, 1.5);
    ctx.fillStyle = "#a2a7ba";
    ctx.font = '500 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("STARKNET COLLECTION · PAID MINT ONLY", colX + 26, 142);

    // Verified + Status + Symbol chips row
    let chipX = colX;
    const chipY = 170;
    if (st.entry) {
      const isVer = Boolean(st.entry.verified);
      const w1 = drawChip(
        ctx,
        chipX,
        chipY,
        isVer ? "✓ VERIFIED" : "UNVERIFIED",
        isVer ? "rgba(74, 222, 154, 0.36)" : "rgba(255, 107, 107, 0.38)",
        isVer ? "#4ade9a" : "#ff9d9d",
      );
      chipX += w1 + 10;
    }
    const statusStyles = {
      live: ["● LIVE", "rgba(74, 222, 154, 0.36)", "#4ade9a"],
      upcoming: ["UPCOMING", "rgba(143, 213, 255, 0.36)", "#8fd5ff"],
      soldout: ["SOLD OUT", "rgba(236, 121, 107, 0.38)", "#f39486"],
      paused: ["PAUSED", "rgba(222, 228, 255, 0.16)", "#a2a7ba"],
      unknown: ["ON-CHAIN", "rgba(222, 228, 255, 0.16)", "#a2a7ba"],
    };
    const [stText, stBorder, stColor] = statusStyles[status] || statusStyles.unknown;
    chipX += drawChip(ctx, chipX, chipY, stText, stBorder, stColor) + 10;
    if (st.symbol) {
      drawChip(ctx, chipX, chipY, "$" + st.symbol.slice(0, 12), "rgba(222, 228, 255, 0.18)", "#f2f3f8");
    }

    // Collection title (clean 2-line wrap)
    ctx.font = '600 48px "Space Grotesk", ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = "#f2f3f8";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const titleLines = wrapLines(ctx, st.name || "Untitled Collection", colW, 2);
    titleLines.forEach((line, idx) => {
      ctx.fillText(line, colX, 220 + idx * 56);
    });

    // Metric boxes: Price & Minted/Supply
    const boxY = 358;
    const boxH = 96;
    const boxGap = 18;
    const boxW = (colW - boxGap) / 2;

    for (let b = 0; b < 2; b++) {
      const bx = colX + b * (boxW + boxGap);
      roundRectPath(ctx, bx, boxY, boxW, boxH, 8);
      ctx.fillStyle = "#0a0c14";
      ctx.fill();
      ctx.strokeStyle = "rgba(222, 228, 255, 0.12)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.fillStyle = "#636a80";
    ctx.font = '500 12px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "top";
    ctx.fillText("MINT PRICE", colX + 18, boxY + 16);
    ctx.fillText("MINTED / SUPPLY", colX + boxW + boxGap + 18, boxY + 16);

    const priceStr = i ? LP.fmtToken(i.price) : "—";
    const mintedStr = i ? `${i.minted.toLocaleString("en-US")} / ${i.supply.toLocaleString("en-US")}` : "— / —";
    ctx.fillStyle = "#f2f3f8";
    ctx.font = '600 28px "Space Grotesk", ui-sans-serif, system-ui, sans-serif';
    ctx.fillText(priceStr, colX + 18, boxY + 46);
    ctx.fillText(mintedStr, colX + boxW + boxGap + 18, boxY + 46);

    // Progress bar
    const pct = i && i.supply > 0n ? Math.max(0, Math.min(100, Number((i.minted * 10000n) / i.supply) / 100)) : 0;
    const barY = 478;
    const barH = 8;
    roundRectPath(ctx, colX, barY, colW, barH, 4);
    ctx.fillStyle = "rgba(222, 228, 255, 0.11)";
    ctx.fill();
    if (pct > 0) {
      const fillW = Math.max(8, (colW * pct) / 100);
      roundRectPath(ctx, colX, barY, fillW, barH, 4);
      ctx.fillStyle = "#ec796b";
      ctx.fill();
    }

    ctx.font = '500 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = "#a2a7ba";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(`${pct.toFixed(pct % 1 === 0 ? 0 : 1)}% MINTED`, colX, barY + 18);
    if (i && i.maxPerWallet > 0) {
      ctx.textAlign = "right";
      ctx.fillText(`LIMIT ${i.maxPerWallet} / WALLET`, rightEdge, barY + 18);
    }

    // Bottom contract & settlement line
    ctx.strokeStyle = "rgba(222, 228, 255, 0.08)";
    ctx.beginPath();
    ctx.moveTo(colX, 534);
    ctx.lineTo(rightEdge, 534);
    ctx.stroke();

    ctx.font = '500 14px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "#636a80";
    ctx.fillText("CONTRACT", colX, 554);
    ctx.fillStyle = "#f2f3f8";
    ctx.fillText(LP.short(address), colX + 86, 554);

    ctx.textAlign = "right";
    ctx.fillStyle = "#8fd5ff";
    ctx.fillText("DIRECT STRK SETTLEMENT", rightEdge, 554);
  }

  function loadOneCorsImage(src, ms = 4500) {
    return new Promise((resolve) => {
      const img = new Image();
      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        resolve(val);
      };
      const timer = setTimeout(() => finish(null), ms);
      if (!src.startsWith("data:")) {
        img.crossOrigin = "anonymous";
        img.referrerPolicy = "no-referrer";
      }
      img.onload = () => {
        if (!img.naturalWidth || !img.naturalHeight) return finish(null);
        try {
          const probe = el("canvas", { width: 1, height: 1 });
          const pctx = probe.getContext("2d");
          pctx.drawImage(img, 0, 0, 1, 1);
          pctx.getImageData(0, 0, 1, 1);
          finish(img);
        } catch (_) {
          finish(null);
        }
      };
      img.onerror = () => finish(null);
      img.src = src;
    });
  }

  async function loadCorsSafeImage(candidates) {
    for (const u of candidates || []) {
      if (!u) continue;
      const img = await loadOneCorsImage(u);
      if (img) return img;
    }
    return null;
  }

  async function openShareDialog() {
    const d = $("shareDialog");
    if (!d) return;
    const gen = ++shareRenderGen;

    const colName = st.name || "NFT Collection";
    const tweetText = `${colName}${st.info ? " · " + LP.fmtToken(st.info.price) : ""} — Mint with ${LP.symbol} on ${LP.platformName} (Starknet)`;
    if ($("sharePostXBtn")) {
      $("sharePostXBtn").href = `https://x.com/intent/tweet?text=${encodeURIComponent(tweetText)}&url=${encodeURIComponent(location.href)}`;
    }

    let loadedImg = null;
    drawShareCard();
    if (!d.open) d.showModal();

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (gen === shareRenderGen && !loadedImg) drawShareCard();
      }).catch(() => {});
    }

    const candidates = (st.meta && st.meta.images) || [];
    if (candidates.length) {
      loadedImg = await loadCorsSafeImage(candidates);
      if (gen === shareRenderGen && loadedImg) {
        drawShareCard(loadedImg);
      }
    }
  }

  function initShareDialog() {
    const d = $("shareDialog");
    if (!d) return;
    if ($("shareClose")) $("shareClose").addEventListener("click", () => d.close());
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });

    if ($("shareDownloadBtn")) {
      $("shareDownloadBtn").addEventListener("click", () => {
        const canvas = $("shareCanvas");
        if (!canvas) return;
        try {
          canvas.toBlob((blob) => {
            if (!blob) { LP.toast("Could not export PNG.", "err"); return; }
            const brandSlug = String(LP.platformName || "starkquanta").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "starkquanta";
            const slug = String(st.name || "collection").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "collection";
            const url = URL.createObjectURL(blob);
            const a = el("a", { href: url, download: `${brandSlug}-${slug}-card.png` });
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 5000);
            LP.toast("Share card downloaded.", "ok");
          }, "image/png");
        } catch (_) {
          LP.toast("Could not export PNG.", "err");
        }
      });
    }

    if ($("shareCopyBtn")) {
      let copyTimer = 0;
      const btn = $("shareCopyBtn");
      btn.addEventListener("click", async () => {
        const ok = await LP.copyText(location.href);
        if (ok) {
          btn.textContent = "Copied";
          clearTimeout(copyTimer);
          copyTimer = setTimeout(() => { btn.textContent = "Copy link"; }, 1600);
          LP.toast("Copied to clipboard.", "ok");
        } else {
          LP.toast("Could not copy to clipboard.", "err");
        }
      });
    }
  }

  // ------------------------------------------------------------------
  // Gallery: minted tokens read straight from the chain (owner_of, token_uri).
  // O(1) mathematical indexing for 3,333 - 100,000+ token collections.
  // ------------------------------------------------------------------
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
    scanGen: 0,
    scanFor: "",
    scanMinted: -1,
    gen: 0,
    currentId: 0,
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

  function galleryTotalCount() {
    const minted = st.info ? Number(st.info.minted) : 0;
    if (gal.search) {
      const n = Number(gal.search);
      return Number.isInteger(n) && n >= 1 && n <= minted ? 1 : 0;
    }
    if (gal.filter === "mine") {
      return gal.mine ? gal.mine.length : 0;
    }
    return Math.max(0, minted);
  }

  function galleryAt(idx) {
    const total = galleryTotalCount();
    if (idx < 0 || idx >= total) return undefined;
    if (gal.search) return Number(gal.search);
    if (gal.filter === "mine") {
      const mine = gal.mine || [];
      return gal.sort === "asc" ? mine[mine.length - 1 - idx] : mine[idx];
    }
    const minted = st.info ? Number(st.info.minted) : 0;
    return gal.sort === "asc" ? 1 + idx : minted - idx;
  }

  function gallerySlice(offset, count) {
    const total = galleryTotalCount();
    const start = Math.max(0, offset);
    const end = Math.min(total, start + Math.max(0, count));
    const out = [];
    for (let idx = start; idx < end; idx++) out.push(galleryAt(idx));
    return out;
  }

  function galleryIndexOf(id) {
    const total = galleryTotalCount();
    if (!Number.isInteger(id) || total <= 0) return -1;
    if (gal.search) return Number(gal.search) === id ? 0 : -1;
    if (gal.filter === "mine") {
      if (!gal.mine) return -1;
      const pos = gal.mine.indexOf(id);
      if (pos === -1) return -1;
      return gal.sort === "asc" ? gal.mine.length - 1 - pos : pos;
    }
    const minted = st.info ? Number(st.info.minted) : 0;
    if (id < 1 || id > minted) return -1;
    return gal.sort === "asc" ? id - 1 : minted - id;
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
    const total = galleryTotalCount();
    if (!total) {
      $("galGrid").replaceChildren();
      galMessage(gal.search ? `#${gal.search} has not been minted yet.` : gal.filter === "mine" ? "This wallet does not hold any NFT of this collection yet." : "Nothing minted yet. Be the first.");
      return;
    }
    galMessage("");
    const visible = gallerySlice(0, gal.shown);
    $("galGrid").replaceChildren(...visible.map((id) => getCard(id).el));
    visible.forEach(paintOwner);
    $("galMore").hidden = total <= visible.length;
    hydrate(visible, gen);
  }

  async function scanMine() {
    if (!LP.wallet.account || !st.info) return;
    const account = LP.wallet.account;
    const minted = Number(st.info.minted);
    if (gal.scanning && gal.scanFor === account && gal.scanMinted === minted) return;

    const myGen = ++gal.scanGen;
    gal.scanning = true;
    gal.scanFor = account;
    gal.scanMinted = minted;
    renderGallery();

    try {
      const bal = await LP.call(address, LP.SEL.balance_of, [account]);
      if (myGen !== gal.scanGen || account !== LP.wallet.account) return;
      const targetCount = Number(LP.u256(bal[0], bal[1]));
      const mine = [];
      if (targetCount > 0 && minted > 0) {
        for (let hi = minted; hi >= 1 && mine.length < targetCount; hi -= SCAN_CHUNK) {
          const lo = Math.max(1, hi - SCAN_CHUNK + 1);
          const chunkIds = [];
          for (let id = hi; id >= lo; id--) chunkIds.push(id);
          const res = await LP.rpcMany(
            "starknet_call",
            chunkIds.map((id) => LP.callReq(address, LP.SEL.owner_of, [LP.toHex(id), "0x0"])),
          );
          if (myGen !== gal.scanGen || account !== LP.wallet.account) return;
          chunkIds.forEach((id, k) => {
            const r = res[k];
            if (r && r.result && r.result[0]) {
              const owner = LP.addr64(r.result[0]);
              gal.owners.set(id, owner);
              paintOwner(id);
              if (LP.sameAddr(owner, account)) mine.push(id);
            }
          });
          if (mine.length >= targetCount) break;
          if (gal.filter === "mine" && gal.scanning) {
            galMessage(`Looking for your NFTs… (${mine.length}/${targetCount} found)`);
          }
        }
        // Pick up any tokens minted while a long scan was running
        const latestMinted = st.info ? Number(st.info.minted) : minted;
        if (latestMinted > minted) {
          const deltaIds = [];
          for (let id = latestMinted; id > minted; id--) deltaIds.push(id);
          const res = await LP.rpcMany(
            "starknet_call",
            deltaIds.map((id) => LP.callReq(address, LP.SEL.owner_of, [LP.toHex(id), "0x0"])),
          );
          if (myGen !== gal.scanGen || account !== LP.wallet.account) return;
          deltaIds.forEach((id, k) => {
            const r = res[k];
            if (r && r.result && r.result[0]) {
              const owner = LP.addr64(r.result[0]);
              gal.owners.set(id, owner);
              paintOwner(id);
              if (LP.sameAddr(owner, account) && !mine.includes(id)) mine.push(id);
            }
          });
        }
      }
      mine.sort((a, b) => b - a);
      gal.mine = mine;
      gal.mineFor = account;
    } catch (e) {
      if (myGen !== gal.scanGen) return;
      console.warn("scan failed", e);
      gal.mine = null;
    } finally {
      if (myGen === gal.scanGen) {
        gal.scanning = false;
        renderGallery();
      }
    }
  }

  function syncGallery() {
    if (!st.info) { renderGallery(); return; }
    const minted = Number(st.info.minted);
    const revealed = st.info.revealed;
    const revealedChanged = gal.revealed !== null && gal.revealed !== revealed;
    if (revealedChanged) { gal.uris.clear(); gal.cards.clear(); }
    const mintedChanged = minted !== gal.minted;
    const accountChanged = gal.mineFor !== LP.wallet.account;
    gal.minted = minted;
    gal.revealed = revealed;
    if (accountChanged || revealedChanged) {
      ++gal.scanGen;
      gal.scanning = false;
      gal.mine = null;
      gal.mineFor = LP.wallet.account;
      renderGallery();
    } else if (mintedChanged) {
      if (!gal.scanning) {
        gal.mine = null;
        gal.mineFor = LP.wallet.account;
      }
      renderGallery();
    }
    if (gal.filter === "mine" && gal.mine === null && !gal.scanning && LP.wallet.account) scanMine();
  }

  function stepToken(delta) {
    const pos = galleryIndexOf(gal.currentId);
    if (pos === -1) return;
    const target = galleryAt(pos + delta);
    if (target !== undefined) openToken(target);
  }

  async function openToken(id) {
    gal.currentId = id;
    const total = galleryTotalCount();
    const pos = galleryIndexOf(id);
    if ($("tdPrev")) $("tdPrev").disabled = pos <= 0;
    if ($("tdNext")) $("tdNext").disabled = pos === -1 || pos >= total - 1;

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
    ownerEl.textContent = owner ? (LP.wallet.account && LP.sameAddr(owner, LP.wallet.account) ? `You · ${LP.short(owner)}` : owner) : "—";
    if (owner) ownerEl.href = LP.explorerContract(owner);
    else {
      ownerEl.removeAttribute("href");
      // Portfolio deep links can open a token outside the hydrated gallery page.
      LP.call(address, LP.SEL.owner_of, [LP.toHex(id), "0x0"]).then(([account]) => {
        if (!LP.isAddress(account) || gal.currentId !== id) return;
        gal.owners.set(id, LP.addr64(account));
        ownerEl.textContent = LP.sameAddr(LP.wallet.account, account) ? "You · " + LP.short(account) : LP.addr64(account);
        ownerEl.href = LP.explorerContract(account);
      }).catch(() => { /* Keep the unknown owner label. */ });
    }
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
    $("tdAttrs").replaceChildren(...m.attrs.map(([k, v]) => el("div", null, el("dt", { text: k }), el("dd", { text: v }))));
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
  // Init
  // ------------------------------------------------------------------
  async function init() {
    LP.initChrome();
    initShareDialog();
    initMobileBar();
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

    $("mintBtn").addEventListener("click", onMintClick);
    $("qtyMinus").addEventListener("click", () => { st.qty = Math.max(1, st.qty - 1); render(); });
    $("qtyPlus").addEventListener("click", () => { st.qty = Math.min(maxQty(), st.qty + 1); render(); });
    if ($("qtyMax")) $("qtyMax").addEventListener("click", () => { st.qty = Math.max(1, maxQty()); render(); });
    LP.onWallet(() => { render(); loadInfo(); });
    initGallery();
    await loadInfo();
    const token = LP.getParam("token");
    if (!st.blocked && st.info && /^[1-9]\d{0,5}$/.test(token) && BigInt(token) <= st.info.minted) {
      openToken(Number(token));
    }
    document.addEventListener("visibilitychange", () => { if (!document.hidden && !st.busy) loadInfo(); });
    setInterval(() => { if (!document.hidden && !st.busy) loadInfo(); }, REFRESH_MS);
    setInterval(() => tickCountdown(false), 1000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
