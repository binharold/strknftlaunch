/* Launch wizard: validates everything the contract will check, builds the collection
 * profile as an on-chain data: URI, then calls factory.create_collection. */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const UI_MAX_PRICE = LP.parseUnits("10000000"); // typo guard: 10M STRK per NFT
  const DESC_MAX = 900;
  let platform = null;
  let busy = false;

  const val = (id) => String($(id).value || "").trim();
  const radio = (name) => (document.querySelector(`input[name="${name}"]:checked`) || {}).value;

  /** ipfs:// / ar:// / https:// URL check for user-entered links. */
  function uriError(u, { required, image, folder } = {}) {
    if (!u) return required ? "Required." : "";
    if (/\s/.test(u)) return "Remove spaces.";
    const okScheme = /^ipfs:\/\//.test(u) || /^ar:\/\//.test(u) || LP.safeUrl(u);
    if (!okScheme) return "Use an ipfs://, ar:// or https:// link.";
    if (image && !LP.httpCandidates(u, true).length) return "This link is not a valid image location.";
    if (folder && !u.endsWith("/")) return "Must end with “/”.";
    if (LP.utf8Len(u) > LP.LIMITS.maxUri) return `Too long (max ${LP.LIMITS.maxUri} bytes).`;
    return "";
  }

  function intField(v, min, max) {
    if (!/^\d{1,9}$/.test(v)) return null;
    const n = Number(v);
    return n >= min && n <= max ? n : null;
  }

  /** Reads and validates the form. Returns { errors, params, summary }. */
  function collect() {
    const errors = {};
    const name = val("fName");
    const symbol = val("fSymbol");
    const description = val("fDesc");
    if (!name) errors.Name = "Required.";
    else if (LP.utf8Len(name) > LP.LIMITS.maxName) errors.Name = `Max ${LP.LIMITS.maxName} bytes.`;
    if (!symbol) errors.Symbol = "Required.";
    else if (LP.utf8Len(symbol) > LP.LIMITS.maxSymbol) errors.Symbol = `Max ${LP.LIMITS.maxSymbol} bytes.`;
    else if (!/^[A-Za-z0-9_\-]+$/.test(symbol)) errors.Symbol = "Letters, numbers, - and _ only.";
    if (description.length > DESC_MAX) errors.Desc = `Max ${DESC_MAX} characters.`;

    const image = val("fImage");
    const bannerUrl = val("fBanner");
    const website = val("fWebsite");
    const x = val("fX");
    const discord = val("fDiscord");
    const e1 = uriError(image, { required: true, image: true }); if (e1) errors.Image = e1;
    const e2 = uriError(bannerUrl, { image: true }); if (e2) errors.Banner = e2;
    if (website && !LP.safeUrl(website)) errors.Website = "Use a full https:// link.";
    if (x && !/^@?[A-Za-z0-9_]{1,30}$/.test(x) && !LP.safeUrl(x)) errors.X = "Use @handle or an https:// link.";
    if (discord && !LP.safeUrl(discord)) errors.Discord = "Use a full https:// link.";

    // Collection profile, stored on-chain as compact JSON.
    const profile = { name };
    if (description) profile.description = description;
    if (image) profile.image = image;
    if (bannerUrl) profile.banner_image = bannerUrl;
    if (website) profile.external_link = website;
    if (x) profile.x = x;
    if (discord) profile.discord = discord;
    const contractUri = LP.jsonDataUri(profile);
    if (!errors.Desc && LP.utf8Len(contractUri) > LP.LIMITS.maxContractUri) {
      errors.Desc = "Description and links are too long to store on-chain. Please shorten the description.";
    }

    const mode = radio("mode");
    let hiddenUri = "";
    let baseUri = "";
    if (mode === "revealed") {
      baseUri = val("fBaseUri");
      const e = uriError(baseUri, { required: true, folder: true }); if (e) errors.BaseUri = e;
    }
    if (mode === "revealed" || radio("hiddenSrc") !== "custom") {
      hiddenUri = LP.jsonDataUri({ name: `${name} (unrevealed)`, description: "Artwork will be revealed soon.", image });
      if (LP.utf8Len(hiddenUri) > LP.LIMITS.maxUri) errors.Image = "Image link is too long.";
    } else {
      hiddenUri = val("fHiddenUri");
      const e = uriError(hiddenUri, { required: true }); if (e) errors.HiddenUri = e;
    }

    let price = 0n;
    try {
      price = LP.parseUnits(val("fPrice"));
      if (price <= 0n) errors.Price = "Must be above 0.";
      else if (price < LP.MIN_PRICE) errors.Price = `Minimum is ${LP.MIN_PRICE_TEXT} ${LP.symbol}.`;
      else if (price > UI_MAX_PRICE) errors.Price = "That looks too high. Check the amount.";
    } catch (e) {
      errors.Price = val("fPrice") ? e.message : "Required.";
    }
    const supply = intField(val("fSupply"), 1, LP.LIMITS.maxSupply);
    if (supply === null) errors.Supply = "Whole number from 1 to 100,000.";
    const limit = intField(val("fLimit") || "0", 0, LP.MAX_U32);
    if (limit === null) errors.Limit = "Whole number, 0 = unlimited.";

    let start = 0;
    if (radio("start") === "later") {
      const t = Date.parse(val("fStart"));
      if (!val("fStart") || !Number.isFinite(t)) errors.Start = "Pick a date and time.";
      else if (t < Date.now() - 60000) errors.Start = "This time is in the past.";
      else start = Math.floor(t / 1000);
    }

    let royaltyBps = null;
    const r = val("fRoyalty") || "0";
    if (/^\d{1,2}(\.\d{1,2})?$/.test(r)) {
      royaltyBps = Math.round(Number(r) * 100);
      if (royaltyBps > LP.LIMITS.maxRoyaltyBps) royaltyBps = null;
    }
    if (royaltyBps === null) errors.Royalty = "From 0 to 10 (e.g. 5 or 2.5).";

    const treasuryIn = val("fTreasury");
    let treasury = "0x0";
    if (treasuryIn) {
      if (!LP.isAddress(treasuryIn)) errors.Treasury = "Not a valid Starknet address.";
      else if (LP.sameAddr(treasuryIn, LP.paymentToken) || LP.factories.some((f) => LP.sameAddr(treasuryIn, f))) errors.Treasury = "This address cannot receive payouts.";
      else treasury = LP.addr64(treasuryIn);
    }

    // v2 trust pack: declared creator reserve + locked reveal (sha256 of the final folder).
    const v2 = !!LP.factoryV2;
    let reserve = 0;
    let lockBase = "";
    if (v2) {
      const rv = intField(val("fReserve") || "0", 0, LP.MAX_U32);
      if (rv === null) errors.Reserve = "Whole number, 0 = no reserve.";
      else if (supply !== null && rv * 10000 > supply * LP.LIMITS.maxReserveBps) {
        errors.Reserve = `Max 10% of supply (${Math.floor((supply * LP.LIMITS.maxReserveBps) / 10000)} for ${supply.toLocaleString("en-US")}).`;
      } else reserve = rv;
      if (mode === "revealed") lockBase = baseUri;
      else {
        lockBase = val("fLockBase");
        const e = uriError(lockBase, { folder: true }); if (e) errors.LockBase = e;
      }
    }

    if (!$("ack1").checked || !$("ack2").checked) errors.Ack = "Please confirm both statements.";

    const calldata = errors.Price || errors.Supply || errors.Limit || errors.Royalty ? null : [
      ...LP.encodeByteArray(name),
      ...LP.encodeByteArray(symbol),
      ...LP.encodeByteArray(contractUri),
      ...LP.encodeByteArray(hiddenUri),
      ...LP.encodeByteArray(baseUri),
      ...LP.u256Calldata(BigInt(supply)),
      ...LP.u256Calldata(price),
      LP.toHex(limit),
      LP.toHex(start),
      LP.toHex(royaltyBps),
      treasury,
    ];
    return { errors, calldata, name, symbol, image, price, supply, limit, start, royaltyBps, treasury, mode, v2, reserve, lockBase };
  }

  const FIELDS = ["Name", "Symbol", "Desc", "Image", "Banner", "Website", "X", "Discord", "HiddenUri", "BaseUri", "Price", "Supply", "Limit", "Start", "Royalty", "Treasury", "Reserve", "LockBase", "Ack"];
  const touched = new Set();

  function showErrors(errors, all) {
    for (const f of FIELDS) {
      const msg = all || touched.has(f) ? errors[f] || "" : "";
      const e = $("e" + f);
      if (e) e.textContent = msg;
      const input = $("f" + f);
      if (input) input.classList.toggle("invalid", !!msg);
    }
  }

  function updatePreview(c) {
    $("pvName").textContent = c.name || "Your collection";
    $("pvPrice").textContent = c.errors.Price ? "—" : LP.fmtToken(c.price);
    $("pvSupply").textContent = "0 / " + (c.supply ? c.supply.toLocaleString("en-US") : "—");
    $("pvStatus").textContent = c.start ? "Starts " + LP.fmtDate(c.start) : "Live at launch";
    const fee = platform ? platform.feeBps : 500;
    $("pvFeePct").textContent = LP.fmtBps(fee);
    const feePct = Math.max(0, Math.min(100, fee / 100));
    if ($("pvSplitCreator")) $("pvSplitCreator").style.width = (100 - feePct) + "%";
    if ($("pvSplitFee")) $("pvSplitFee").style.width = feePct + "%";
    if (!c.errors.Price) {
      const f = (c.price * BigInt(fee)) / 10000n;
      $("pvPay").textContent = LP.fmtToken(c.price);
      $("pvFee").textContent = LP.fmtToken(f);
      $("pvYou").textContent = LP.fmtToken(c.price - f);
    } else {
      for (const id of ["pvPay", "pvFee", "pvYou"]) $(id).textContent = "—";
    }
    $("cDesc").textContent = `${val("fDesc").length} / ${DESC_MAX}`;
    $("cDesc").classList.toggle("over", val("fDesc").length > DESC_MAX);
  }

  let lastImage = null;
  function updateImage() {
    const u = val("fImage");
    if (u === lastImage) return;
    lastImage = u;
    const media = $("pvMedia");
    media.classList.remove("loaded", "broken");
    LP.monogram(media, val("fName") || "?", "preview");
    const list = LP.httpCandidates(u, true);
    if (list.length) LP.setImage($("pvImg"), list); else $("pvImg").removeAttribute("src");
  }

  const DRAFT_KEY = "lp_create_draft";
  const DRAFT_IDS = ["fName", "fSymbol", "fDesc", "fImage", "fBanner", "fWebsite", "fX", "fDiscord", "fHiddenUri", "fBaseUri", "fPrice", "fSupply", "fLimit", "fStart", "fRoyalty", "fTreasury", "fReserve", "fLockBase"];

  function saveDraft() {
    try {
      const data = {};
      let hasAny = false;
      for (const id of DRAFT_IDS) {
        const v = String($(id).value || "");
        data[id] = v;
        if (v && id !== "fLimit" && id !== "fRoyalty" && !(id === "fReserve" && v === "0")) hasAny = true;
      }
      data.mode = radio("mode");
      data.hiddenSrc = radio("hiddenSrc");
      data.start = radio("start");
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(data));
      if ($("clearDraftBtn")) $("clearDraftBtn").hidden = !hasAny;
    } catch (_) {}
  }

  function clearDraft() {
    try { sessionStorage.removeItem(DRAFT_KEY); } catch (_) {}
    if ($("clearDraftBtn")) $("clearDraftBtn").hidden = true;
  }

  function applyQueryOrDraft() {
    const q = new URLSearchParams(location.search);
    const qMap = { name: "fName", symbol: "fSymbol", desc: "fDesc", image: "fImage", banner: "fBanner", base: "fBaseUri", supply: "fSupply", price: "fPrice", lock: "fLockBase" };
    let usedQuery = false;
    for (const [param, id] of Object.entries(qMap)) {
      const v = q.get(param);
      if (v !== null && v !== "") {
        $(id).value = id === "fSymbol" ? v.toUpperCase() : v;
        usedQuery = true;
      }
    }
    if (q.get("base")) {
      const r = document.querySelector('input[name="mode"][value="revealed"]');
      if (r) r.checked = true;
    }
    if (usedQuery) return;
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (!d || typeof d !== "object") return;
      for (const id of DRAFT_IDS) {
        if (typeof d[id] === "string" && $(id)) $(id).value = d[id];
      }
      for (const [name, valStr] of [["mode", d.mode], ["hiddenSrc", d.hiddenSrc], ["start", d.start]]) {
        if (valStr) {
          const r = document.querySelector(`input[name="${name}"][value="${valStr}"]`);
          if (r) r.checked = true;
        }
      }
      if ($("clearDraftBtn")) $("clearDraftBtn").hidden = false;
    } catch (_) {}
  }

  function refresh() {
    $("hiddenBox").hidden = radio("mode") === "revealed";
    $("baseBox").hidden = radio("mode") !== "revealed";
    $("fHiddenUri").hidden = radio("hiddenSrc") !== "custom";
    if ($("testHiddenBtn")) $("testHiddenBtn").hidden = radio("hiddenSrc") !== "custom";
    $("fStart").hidden = radio("start") !== "later";
    const v2 = !!LP.factoryV2;
    $("lockBox").hidden = !v2;
    $("baseLockHint").hidden = !v2;
    $("reserveField").hidden = !v2;
    const c = collect();
    showErrors(c.errors, false);
    updatePreview(c);
    updateImage();
    return c;
  }

  function banner(kind, title, text) {
    $("banners").replaceChildren(el("div", { className: "banner banner-" + kind },
      el("span", { className: "icon", text: kind === "ok" ? "✓" : "!" }), el("div", null, el("b", { text: title }), el("p", { text }))));
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const c = collect();
    showErrors(c.errors, true);
    const first = FIELDS.find((f) => c.errors[f]);
    if (first) {
      const node = $("f" + first) || $("e" + first);
      if (node) node.scrollIntoView({ behavior: "smooth", block: "center" });
      LP.setStatus($("createStatus"), "Please fix the highlighted fields.", "err");
      return;
    }
    if (!LP.factory) { LP.setStatus($("createStatus"), "The launchpad is not live yet.", "err"); return; }
    if (!(await LP.ensureReady())) return;
    try {
      platform = await LP.loadPlatform();
    } catch (_) {
      LP.setStatus($("createStatus"), "Starknet could not be reached. Try again.", "err");
      return;
    }
    if (platform.paused) { LP.setStatus($("createStatus"), "Creating new collections is paused by the platform right now.", "err"); return; }
    if (!LP.sameAddr(platform.token, LP.paymentToken)) { LP.setStatus($("createStatus"), "Factory payment token mismatch. Not launching.", "err"); return; }

    let calldata = c.calldata;
    const trustRows = [];
    if (c.v2) {
      // CollectionParamsV2 = the v1 fields + reveal_commitment (u256) + creator_reserve (u32).
      const commit = c.lockBase ? await LP.sha256Uint(c.lockBase) : 0n;
      calldata = [...calldata, ...LP.u256Calldata(commit), LP.toHex(c.reserve)];
      trustRows.push(
        ["Creator reserve", c.reserve ? `${c.reserve} free NFTs for you (shown publicly)` : "None: your wallets cannot mint"],
        ["Reveal", c.lockBase ? `Locked to ${c.lockBase.length > 60 ? c.lockBase.slice(0, 57) + "…" : c.lockBase}` : "Not locked"],
        ["Price lock", "After the first public mint the price can only go down"],
        ["Auto-freeze", "Metadata freezes 7 days after the reveal"],
      );
    }
    const fee = (c.price * BigInt(platform.feeBps)) / 10000n;
    const ok = await LP.confirmDialog("Launch this collection?", [
      ["Name", `${c.name} (${c.symbol})`],
      ["Price", LP.fmtToken(c.price)],
      ["You receive per mint", `${LP.fmtToken(c.price - fee)} (platform fee ${LP.fmtBps(platform.feeBps)})`],
      ["Supply", c.supply.toLocaleString("en-US")],
      ["Max per wallet", c.limit ? String(c.limit) : "Unlimited"],
      ["Mint start", c.start ? LP.fmtDate(c.start) : "Right after launch"],
      ["Royalty", LP.fmtBps(c.royaltyBps)],
      ["Payout wallet", c.treasury === "0x0" ? LP.wallet.account : c.treasury],
      ["Metadata", c.mode === "revealed" ? "Revealed from the start" : "Hidden until reveal"],
      ...trustRows,
    ], { note: "The platform fee and the payment token (STRK) are fixed forever for this collection.", okText: "Launch" });
    if (!ok) return;

    busy = true;
    $("createBtn").disabled = true;
    $("createBtn").classList.add("busy");
    const receipt = await LP.runTx([{ contract_address: LP.factory, entry_point: "create_collection", calldata }], $("createStatus"), {
      pending: "Deploying your collection… ",
      done: "Launched · ",
    });
    busy = false;
    $("createBtn").disabled = false;
    $("createBtn").classList.remove("busy");
    if (!receipt) return;

    clearDraft();
    const ev = (receipt.events || []).find((x) => LP.sameAddr(x.from_address, LP.factory) && x.keys && LP.sameAddr(x.keys[0], LP.SEL.CollectionCreated));
    const addr = ev && LP.isAddress(LP.toHex(ev.keys[1])) ? LP.addr64(ev.keys[1]) : "";
    if (!addr) { banner("ok", "Launched", "Your collection was created. Find it under My collections."); return; }
    // Remember the locked folder on this device so the creator panel can prefill the reveal.
    if (c.v2 && c.mode !== "revealed" && c.lockBase) {
      try { localStorage.setItem("lp_lock_" + addr, c.lockBase); } catch (_) {}
    }
    $("newAddress").textContent = addr;
    $("viewLink").href = "collection.html?c=" + addr;
    $("manageLink").href = "manage.html?c=" + addr;
    $("successPanel").hidden = false;
    $("successPanel").scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function bindInlineTools() {
    const LPT = window.LPTools;
    if (!LPT) return;
    if ($("inlinePinataJwt")) $("inlinePinataJwt").value = LPT.getPinataJwt();
    if ($("inlinePinataSave")) {
      $("inlinePinataSave").addEventListener("click", () => {
        const saved = LPT.setPinataJwt($("inlinePinataJwt").value);
        LP.setStatus($("inlinePinataStatus"), saved ? "Pinata JWT saved for this session." : "JWT cleared.", saved ? "ok" : "");
      });
    }
    const wireUpload = (btnId, fileId, targetInputId, fieldKey) => {
      const btn = $(btnId);
      const fileInput = $(fileId);
      if (!btn || !fileInput) return;
      btn.addEventListener("click", () => {
        const jwt = LPT.getPinataJwt() || LPT.setPinataJwt($("inlinePinataJwt") ? $("inlinePinataJwt").value : "");
        if (!jwt) {
          if ($("inlinePinataBox")) $("inlinePinataBox").open = true;
          LP.setStatus($("inlinePinataStatus"), "Paste and save your Pinata JWT to upload directly.", "err");
          return;
        }
        fileInput.click();
      });
      fileInput.addEventListener("change", async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const jwt = LPT.getPinataJwt();
        if (!jwt) return;
        btn.disabled = true;
        btn.classList.add("busy");
        try {
          const uri = await LPT.pinFile(file, jwt, file.name);
          $(targetInputId).value = uri;
          touched.add(fieldKey);
          refresh();
          saveDraft();
          LP.toast("Image uploaded to IPFS.", "ok");
        } catch (err) {
          LP.toast(err.message || "Upload failed.", "err");
        } finally {
          btn.disabled = false;
          btn.classList.remove("busy");
          fileInput.value = "";
        }
      });
    };
    wireUpload("uploadImageBtn", "uploadImageFile", "fImage", "Image");
    wireUpload("uploadBannerBtn", "uploadBannerFile", "fBanner", "Banner");

    const wireTest = (btnId, inputId, boxId, folder) => {
      const btn = $(btnId);
      if (!btn) return;
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        btn.classList.add("busy");
        const res = await LPT.inspectUri($(inputId).value, { folder, tokenId: 1 });
        btn.disabled = false;
        btn.classList.remove("busy");
        LPT.renderInspectBox($(boxId), res);
      });
    };
    wireTest("testHiddenBtn", "fHiddenUri", "hiddenVerifyResult", false);
    wireTest("testBaseBtn", "fBaseUri", "baseVerifyResult", true);
  }

  function init() {
    LP.initChrome();
    if (!LP.factory) banner("warn", "Launching soon", "The launchpad factory is not configured on this site yet. You can fill in the form, but launching is disabled.");
    applyQueryOrDraft();
    // Arriving from the 60-second launch: art and metadata are already on IPFS.
    if (LP.getParam("quick") === "1" && LP.factory) {
      banner("ok", "Your collection is ready to launch",
        "Images and metadata are pinned on IPFS and filled in below. Check the symbol, set your price, tick the two boxes and launch.");
      setTimeout(() => { $("fPrice").focus(); $("fPrice").scrollIntoView({ behavior: "smooth", block: "center" }); }, 50);
    }
    if (LP.factoryV2) {
      $("ack2Text").textContent = "I understand the rules: public mints are paid in STRK, my own wallets can only mint the reserve declared here (max 10%, shown publicly), the platform fee is fixed at launch, the price can only go down after the first public mint, and supply can only go down.";
    }
    const form = $("createForm");
    form.addEventListener("input", (e) => {
      const id = (e.target.id || "").replace(/^f/, "");
      if (id) touched.add(id);
      if (e.target.id === "fSymbol") {
        const up = e.target.value.toUpperCase();
        if (up !== e.target.value) e.target.value = up;
      }
      saveDraft();
      refresh();
    });
    form.addEventListener("change", (e) => {
      if (e.target.id === "ack1" || e.target.id === "ack2") touched.add("Ack");
      saveDraft();
      refresh();
    });
    form.addEventListener("submit", submit);
    if ($("clearDraftBtn")) {
      $("clearDraftBtn").addEventListener("click", () => {
        for (const id of DRAFT_IDS) if ($(id)) $(id).value = id === "fLimit" ? "5" : id === "fRoyalty" ? "5" : id === "fReserve" ? "0" : "";
        for (const [n, v] of [["mode", "hidden"], ["hiddenSrc", "auto"], ["start", "now"]]) {
          const r = document.querySelector(`input[name="${n}"][value="${v}"]`);
          if (r) r.checked = true;
        }
        $("ack1").checked = false;
        $("ack2").checked = false;
        touched.clear();
        clearDraft();
        refresh();
        LP.toast("Draft cleared.");
      });
    }
    const copyBtn = $("copyNewAddr");
    if (copyBtn) {
      let copyTimer = 0;
      copyBtn.addEventListener("click", async () => {
        const addr = $("newAddress").textContent.trim();
        if (!addr) return;
        const ok = await LP.copyText(addr);
        if (ok) {
          copyBtn.textContent = "Copied";
          copyBtn.classList.add("is-copied");
          clearTimeout(copyTimer);
          copyTimer = setTimeout(() => { copyBtn.textContent = "Copy"; copyBtn.classList.remove("is-copied"); }, 1600);
          LP.toast("Contract address copied.", "ok");
        } else {
          LP.toast("Could not copy address.", "err");
        }
      });
    }
    bindInlineTools();
    refresh();
    if (LP.factory) {
      LP.loadPlatform().then((p) => {
        platform = p;
        refresh();
        if (p.paused) banner("warn", "Creation paused", "The platform has temporarily paused new launches. Existing collections are not affected.");
      }).catch(() => {});
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
