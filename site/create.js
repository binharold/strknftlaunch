/* Launch wizard & Quick Launch: validates everything the contract will check, builds the
 * collection profile as an on-chain data: URI, then calls factory.create_collection. */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const UI_MAX_PRICE = LP.parseUnits("10000000"); // typo guard: 10M STRK per NFT
  const DESC_MAX = 900;
  let platform = null;
  let busy = false;
  let launchedKey = ""; // the last launched form, so a second click cannot deploy it again
  let quickMode = false;
  let symbolAuto = true;
  let activeStep = 1;
  let manualScrollLockUntil = 0;
  let lastCollected = null;

  const val = (id) => String($(id).value || "").trim();
  const radio = (name) => (document.querySelector(`input[name="${name}"]:checked`) || {}).value;

  /** Derives a clean 3–6 character uppercase [A-Z0-9] ticker symbol from a collection name. */
  function deriveSymbol(rawName) {
    const trimmed = String(rawName || "").trim();
    if (!trimmed) return "";
    const words = (trimmed.toUpperCase().match(/[A-Z0-9]+/g) || []).filter(Boolean);
    if (!words.length) return "NFT";
    if (words.length >= 3) {
      return words.slice(0, 6).map((w) => w[0]).join("");
    }
    if (words.length === 2) {
      const [w1, w2] = words;
      const c2 = w2[0] + w2.slice(1).replace(/[AEIOU]/g, "");
      const candidate = (w1[0] + c2).slice(0, 6);
      if (candidate.length >= 3) return candidate;
      const joined = (w1.slice(0, 3) + w2.slice(0, 3)).slice(0, 6);
      return joined.length >= 3 ? joined : (joined + "NFT").slice(0, 5);
    }
    const w = words[0];
    if (w.length >= 3) return w.slice(0, 5);
    return (w + "NFT").slice(0, 5);
  }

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

  /** Reads and validates the form. Returns { errors, calldata, ... }. */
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

    const supply = intField(val("fSupply"), 1, LP.LIMITS.maxSupply);

    const mode = quickMode ? "hidden" : radio("mode");
    let hiddenUri = "";
    let baseUri = "";
    if (quickMode) {
      const fallbackDesc = `${name} — Edition of ${supply || "limited"} on Starknet.`;
      let tokenDesc = description || fallbackDesc;
      hiddenUri = LP.jsonDataUri({ name, description: tokenDesc, image });
      while (tokenDesc.length > 0 && LP.utf8Len(hiddenUri) > LP.LIMITS.maxUri) {
        const nextLen = Math.max(0, Math.floor(tokenDesc.length * 0.75) - 8);
        tokenDesc = Array.from(tokenDesc).slice(0, nextLen).join("");
        hiddenUri = LP.jsonDataUri(tokenDesc ? { name, description: tokenDesc, image } : { name, image });
      }
      if (LP.utf8Len(hiddenUri) > LP.LIMITS.maxUri) errors.Image = "Image link is too long.";
    } else {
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
      else if (LP.sameAddr(treasuryIn, LP.paymentToken) || LP.sameAddr(treasuryIn, LP.factory)) errors.Treasury = "This address cannot receive payouts.";
      else treasury = LP.addr64(treasuryIn);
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
    return { errors, calldata, name, symbol, image, price, supply, limit, start, royaltyBps, treasury, mode, quickMode };
  }

  const FIELDS = ["Name", "Symbol", "Desc", "Image", "Banner", "Website", "X", "Discord", "HiddenUri", "BaseUri", "Price", "Supply", "Limit", "Start", "Royalty", "Treasury", "Ack"];
  const STEP_FIELDS = {
    1: ["Name", "Symbol", "Desc"],
    2: ["Image", "Banner", "Website", "X", "Discord"],
    3: ["HiddenUri", "BaseUri"],
    4: ["Price", "Supply", "Limit", "Start", "Royalty", "Treasury"],
    5: ["Ack"],
  };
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

  function isStepDone(step, c) {
    const fields = STEP_FIELDS[step] || [];
    if (fields.some((f) => c.errors[f])) return false;
    if (step === 3 && radio("mode") !== "revealed" && radio("hiddenSrc") !== "custom") {
      return Boolean(val("fImage")) && !c.errors.Image;
    }
    return true;
  }

  function updateStepper(c, all) {
    const nav = $("wizardStepper");
    if (!nav) return;
    nav.querySelectorAll(".wizard-step").forEach((btn) => {
      const step = Number(btn.dataset.step);
      const fields = STEP_FIELDS[step] || [];
      const hasErr = fields.some((f) => (all || touched.has(f)) && c.errors[f]);
      const done = !hasErr && isStepDone(step, c);
      const active = step === activeStep;
      btn.classList.toggle("is-active", active);
      btn.classList.toggle("has-error", Boolean(hasErr));
      btn.classList.toggle("is-done", Boolean(done));
      if (active) btn.setAttribute("aria-current", "step");
      else btn.removeAttribute("aria-current");
    });
  }

  function fieldNode(f) {
    if (f === "Ack") return $("ack1") && !$("ack1").checked ? $("ack1") : ($("ack2") || $("eAck"));
    const input = $("f" + f);
    if (input && !input.hidden && !input.closest("[hidden]")) return input;
    if (f === "Start") return document.querySelector('input[name="start"]:checked') || $("eStart");
    if (f === "HiddenUri") return document.querySelector('input[name="hiddenSrc"]:checked') || $("eHiddenUri");
    if (f === "BaseUri") return document.querySelector('input[name="mode"]:checked') || $("eBaseUri");
    return input || $("e" + f);
  }

  function firstStepInput(stepNum) {
    const fs = $("step" + stepNum);
    if (!fs) return null;
    const nodes = fs.querySelectorAll('input:not([type="file"]), textarea, select');
    for (const n of nodes) {
      if (!n.hidden && !n.disabled && !n.closest("[hidden]")) return n;
    }
    return null;
  }

  function jumpToStep(stepNum, focusFirst) {
    const fs = $("step" + stepNum);
    if (!fs || fs.hidden) return;
    activeStep = stepNum;
    manualScrollLockUntil = Date.now() + 700;
    if (lastCollected) updateStepper(lastCollected, false);
    fs.scrollIntoView({ behavior: "smooth", block: "start" });
    if (focusFirst) {
      const target = firstStepInput(stepNum);
      if (target) target.focus({ preventScroll: true });
    }
  }

  function updatePreview(c) {
    const colName = c.name || "Your collection";
    $("pvName").textContent = colName;
    if ($("mpvName")) $("mpvName").textContent = colName;
    $("pvPrice").textContent = c.errors.Price ? "—" : LP.fmtToken(c.price);
    $("pvSupply").textContent = "0 / " + (c.supply ? c.supply.toLocaleString("en-US") : "—");
    $("pvStatus").textContent = c.start ? "Starts " + LP.fmtDate(c.start) : "Live at launch";
    const fee = platform ? platform.feeBps : 500;
    const feeText = LP.fmtBps(fee);
    $("pvFeePct").textContent = feeText;
    if ($("mpvFeePct")) $("mpvFeePct").textContent = feeText;
    const feePct = Math.max(0, Math.min(100, fee / 100));
    if ($("pvSplitCreator")) $("pvSplitCreator").style.width = (100 - feePct) + "%";
    if ($("pvSplitFee")) $("pvSplitFee").style.width = feePct + "%";
    if (!c.errors.Price) {
      const f = (c.price * BigInt(fee)) / 10000n;
      const payTxt = LP.fmtToken(c.price);
      const feeAmtTxt = LP.fmtToken(f);
      const youTxt = LP.fmtToken(c.price - f);
      $("pvPay").textContent = payTxt;
      $("pvFee").textContent = feeAmtTxt;
      $("pvYou").textContent = youTxt;
      if ($("mpvPay")) $("mpvPay").textContent = payTxt;
      if ($("mpvFee")) $("mpvFee").textContent = feeAmtTxt;
      if ($("mpvYou")) $("mpvYou").textContent = youTxt;
    } else {
      for (const id of ["pvPay", "pvFee", "pvYou", "mpvPay", "mpvFee", "mpvYou"]) {
        if ($(id)) $(id).textContent = "—";
      }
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
  const DRAFT_IDS = ["fName", "fSymbol", "fDesc", "fImage", "fBanner", "fWebsite", "fX", "fDiscord", "fHiddenUri", "fBaseUri", "fPrice", "fSupply", "fLimit", "fStart", "fRoyalty", "fTreasury"];

  function saveDraft() {
    try {
      const data = {};
      let hasAny = false;
      for (const id of DRAFT_IDS) {
        const v = String($(id).value || "");
        data[id] = v;
        if (v && id !== "fLimit" && id !== "fRoyalty") hasAny = true;
      }
      data.mode = radio("mode");
      data.hiddenSrc = radio("hiddenSrc");
      data.start = radio("start");
      data.symbolAuto = symbolAuto;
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
    const qMap = { name: "fName", symbol: "fSymbol", desc: "fDesc", image: "fImage", banner: "fBanner", base: "fBaseUri", supply: "fSupply", price: "fPrice" };
    let usedQuery = false;
    for (const [param, id] of Object.entries(qMap)) {
      const v = q.get(param);
      if (v !== null && v !== "") {
        $(id).value = id === "fSymbol" ? v.toUpperCase() : v;
        usedQuery = true;
      }
    }
    if (q.get("symbol")) symbolAuto = false;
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
      if (typeof d.symbolAuto === "boolean") symbolAuto = d.symbolAuto;
      else if (val("fSymbol")) symbolAuto = false;
      for (const [name, valStr] of [["mode", d.mode], ["hiddenSrc", d.hiddenSrc], ["start", d.start]]) {
        if (valStr) {
          const r = document.querySelector(`input[name="${name}"][value="${valStr}"]`);
          if (r) r.checked = true;
        }
      }
      if ($("clearDraftBtn")) $("clearDraftBtn").hidden = false;
    } catch (_) {}
  }

  const OPTIONAL_IDS = ["optDescField", "optLimitField", "optRoyaltyRow", "optStartField", "optBannerField", "optSocialRow", "optStep2Hint"];
  const optionalItems = [];

  function initOptionalAnchors() {
    for (const id of OPTIONAL_IDS) {
      const node = $(id);
      if (!node || !node.parentNode) continue;
      const anchor = document.createComment("anchor:" + id);
      node.parentNode.insertBefore(anchor, node);
      optionalItems.push({ id, node, anchor });
    }
  }

  function syncModeUrl(isQuick) {
    try {
      const u = new URL(location.href);
      u.searchParams.delete("mode");
      if (isQuick) u.hash = "quick";
      else if (u.hash === "#quick") u.hash = "";
      const next = u.pathname + u.search + u.hash;
      if (next !== location.pathname + location.search + location.hash) {
        history.replaceState(null, "", next);
      }
    } catch (_) {}
  }

  function setLaunchMode(isQuick, updateUrl = true) {
    quickMode = Boolean(isQuick);
    const fullBtn = $("modeFullBtn");
    const quickBtn = $("modeQuickBtn");
    if (fullBtn) {
      fullBtn.classList.toggle("is-active", !quickMode);
      fullBtn.setAttribute("aria-selected", String(!quickMode));
    }
    if (quickBtn) {
      quickBtn.classList.toggle("is-active", quickMode);
      quickBtn.setAttribute("aria-selected", String(quickMode));
    }
    if ($("wizardStepper")) $("wizardStepper").hidden = quickMode;
    document.querySelectorAll(".wizard-nav").forEach((n) => { n.hidden = quickMode; });
    if ($("step3")) $("step3").hidden = quickMode;

    const adv = $("quickAdvanced");
    const advBody = $("quickAdvancedBody");
    if (adv && advBody) {
      if (quickMode) {
        for (const item of optionalItems) advBody.appendChild(item.node);
        adv.hidden = false;
      } else {
        for (const item of optionalItems) {
          if (item.anchor.parentNode) item.anchor.parentNode.insertBefore(item.node, item.anchor);
        }
        adv.hidden = true;
      }
    }
    if ($("salePrimaryRow")) $("salePrimaryRow").classList.toggle("three", !quickMode);
    if ($("legTitle2")) $("legTitle2").textContent = quickMode ? "Artwork" : "Artwork & links";
    if ($("legNum4")) $("legNum4").textContent = quickMode ? "3" : "4";
    if ($("legNum5")) $("legNum5").textContent = quickMode ? "4" : "5";

    if (quickMode && !val("fSymbol")) {
      symbolAuto = true;
      if (val("fName")) {
        $("fSymbol").value = deriveSymbol(val("fName"));
        saveDraft();
      }
    }
    if (updateUrl) syncModeUrl(quickMode);
    refresh();
  }

  function refresh() {
    $("hiddenBox").hidden = radio("mode") === "revealed";
    $("baseBox").hidden = radio("mode") !== "revealed";
    $("fHiddenUri").hidden = radio("hiddenSrc") !== "custom";
    if ($("testHiddenBtn")) $("testHiddenBtn").hidden = radio("hiddenSrc") !== "custom";
    $("fStart").hidden = radio("start") !== "later";
    const c = collect();
    lastCollected = c;
    showErrors(c.errors, false);
    updatePreview(c);
    updateImage();
    updateStepper(c, false);
    return c;
  }

  function banner(kind, title, text) {
    $("banners").replaceChildren(el("div", { className: "banner banner-" + kind },
      el("span", { className: "icon", text: kind === "ok" ? "✓" : "!" }), el("div", null, el("b", { text: title }), el("p", { text }))));
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try { await launch(); } finally { busy = false; }
  }

  async function launch() {
    const c = collect();
    lastCollected = c;
    showErrors(c.errors, true);
    updateStepper(c, true);
    const first = FIELDS.find((f) => c.errors[f]);
    if (first) {
      const node = $("f" + first) || $("e" + first);
      if (node) {
        const details = node.closest("details");
        if (details) details.open = true;
        const fs = node.closest("fieldset[id^='step']");
        if (fs) {
          activeStep = Number(fs.id.slice(4)) || activeStep;
          updateStepper(c, true);
        }
        node.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      LP.setStatus($("createStatus"), "Please fix the highlighted fields.", "err");
      return;
    }
    if (!LP.factory) { LP.setStatus($("createStatus"), "The launchpad is not live yet.", "err"); return; }
    if (!(await LP.ensureReady())) return;
    const key = JSON.stringify([LP.wallet.account, c.calldata]);
    if (key === launchedKey) { LP.setStatus($("createStatus"), "This collection is already launched. Change the form to launch another one.", "err"); return; }
    try {
      platform = await LP.loadPlatform();
    } catch (_) {
      LP.setStatus($("createStatus"), "Starknet could not be reached. Try again.", "err");
      return;
    }
    if (platform.paused) { LP.setStatus($("createStatus"), "Creating new collections is paused by the platform right now.", "err"); return; }
    if (!LP.sameAddr(platform.token, LP.paymentToken)) { LP.setStatus($("createStatus"), "Factory payment token mismatch. Not launching.", "err"); return; }

    const fee = (c.price * BigInt(platform.feeBps)) / 10000n;
    const metaSummary = c.quickMode
      ? "On-chain edition (can be updated via Reveal later)"
      : (c.mode === "revealed" ? "Revealed from the start" : "Hidden until reveal");
    const ok = await LP.confirmDialog("Launch this collection?", [
      ["Name", `${c.name} (${c.symbol})`],
      ["Price", LP.fmtToken(c.price)],
      ["You receive per mint", `${LP.fmtToken(c.price - fee)} (platform fee ${LP.fmtBps(platform.feeBps)})`],
      ["Supply", c.supply.toLocaleString("en-US")],
      ["Max per wallet", c.limit ? String(c.limit) : "Unlimited"],
      ["Mint start", c.start ? LP.fmtDate(c.start) : "Right after launch"],
      ["Royalty", LP.fmtBps(c.royaltyBps)],
      ["Payout wallet", c.treasury === "0x0" ? LP.wallet.account : c.treasury],
      ["Metadata", metaSummary],
    ], { note: "The platform fee and the payment token (STRK) are fixed forever for this collection.", okText: "Launch" });
    if (!ok) return;

    $("createBtn").disabled = true;
    $("createBtn").classList.add("busy");
    const receipt = await LP.runTx([{ contract_address: LP.factory, entry_point: "create_collection", calldata: c.calldata }], $("createStatus"), {
      pending: "Deploying your collection… ",
      done: "Launched · ",
    });
    $("createBtn").disabled = false;
    $("createBtn").classList.remove("busy");
    if (!receipt) return;

    launchedKey = key;
    clearDraft();
    const ev = (receipt.events || []).find((x) => LP.sameAddr(x.from_address, LP.factory) && x.keys && LP.sameAddr(x.keys[0], LP.SEL.CollectionCreated));
    const addr = ev && LP.isAddress(LP.toHex(ev.keys[1])) ? LP.addr64(ev.keys[1]) : "";
    if (!addr) { banner("ok", "Launched", "Your collection was created. Find it under My collections."); return; }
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

    const resolveJwt = () => LPT.getPinataJwt() || LPT.setPinataJwt($("inlinePinataJwt") ? $("inlinePinataJwt").value : "");
    const promptForJwt = (msg) => {
      if ($("inlinePinataBox")) $("inlinePinataBox").open = true;
      LP.setStatus($("inlinePinataStatus"), msg || "Paste and save your Pinata JWT to upload directly, or paste an ipfs:// or https:// image URL.", "err");
      if ($("inlinePinataJwt")) $("inlinePinataJwt").focus();
    };
    const hasDraggedFiles = (e) => Boolean(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files"));

    const wireUpload = (btnId, fileId, targetInputId, fieldKey, dropZoneId) => {
      const btn = $(btnId);
      const fileInput = $(fileId);
      if (!btn || !fileInput) return;

      const pinImageFile = async (file, jwt) => {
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
      };

      btn.addEventListener("click", () => {
        const jwt = resolveJwt();
        if (!jwt) {
          promptForJwt("Paste and save your Pinata JWT to upload directly.");
          return;
        }
        fileInput.click();
      });

      fileInput.addEventListener("change", async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const jwt = resolveJwt();
        if (!jwt) {
          promptForJwt("Paste and save your Pinata JWT to upload directly.");
          return;
        }
        await pinImageFile(file, jwt);
      });

      const dropZone = dropZoneId ? $(dropZoneId) : null;
      if (dropZone) {
        dropZone.addEventListener("dragenter", (e) => {
          if (!hasDraggedFiles(e)) return;
          e.preventDefault();
          dropZone.classList.add("is-dragover");
        });
        dropZone.addEventListener("dragover", (e) => {
          if (!hasDraggedFiles(e)) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
          dropZone.classList.add("is-dragover");
        });
        dropZone.addEventListener("dragleave", (e) => {
          if (!e.relatedTarget || !dropZone.contains(e.relatedTarget)) {
            dropZone.classList.remove("is-dragover");
          }
        });
        dropZone.addEventListener("drop", async (e) => {
          if (!hasDraggedFiles(e)) return;
          e.preventDefault();
          dropZone.classList.remove("is-dragover");
          const file = e.dataTransfer.files && e.dataTransfer.files[0];
          if (!file) return;
          if (file.type && !file.type.startsWith("image/")) {
            LP.toast("Please drop an image file (PNG, JPG, WebP, GIF, or SVG).", "err");
            return;
          }
          const jwt = resolveJwt();
          if (!jwt) {
            promptForJwt("Paste and save your Pinata JWT to pin dropped images to IPFS, or paste an ipfs:// or https:// image URL.");
            return;
          }
          await pinImageFile(file, jwt);
        });
      }
    };

    wireUpload("uploadImageBtn", "uploadImageFile", "fImage", "Image", "imageUploadField");
    wireUpload("uploadBannerBtn", "uploadBannerFile", "fBanner", "Banner", "optBannerField");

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

  function bindWizardAndModes() {
    if ($("modeFullBtn")) $("modeFullBtn").addEventListener("click", () => setLaunchMode(false, true));
    if ($("modeQuickBtn")) $("modeQuickBtn").addEventListener("click", () => setLaunchMode(true, true));
    if ($("launchModes")) {
      $("launchModes").addEventListener("keydown", (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const nextQuick = !quickMode;
        setLaunchMode(nextQuick, true);
        const btn = $(nextQuick ? "modeQuickBtn" : "modeFullBtn");
        if (btn) btn.focus();
      });
    }
    window.addEventListener("hashchange", () => {
      if (location.hash === "#quick" && !LP.getParam("base")) setLaunchMode(true, false);
      else if (location.hash !== "#quick" && LP.getParam("mode") !== "quick" && quickMode) setLaunchMode(false, false);
    });

    if ($("wizardStepper")) {
      $("wizardStepper").addEventListener("click", (e) => {
        const btn = e.target.closest(".wizard-step");
        if (!btn) return;
        const step = Number(btn.dataset.step);
        if (step >= 1 && step <= 5) jumpToStep(step, false);
      });
    }

    document.querySelectorAll("[data-next-step]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextStep = Number(btn.dataset.nextStep);
        const curStep = nextStep - 1;
        const fields = STEP_FIELDS[curStep] || [];
        for (const f of fields) touched.add(f);
        const c = refresh();
        const bad = fields.find((f) => c.errors[f]);
        if (bad) {
          activeStep = curStep;
          updateStepper(c, false);
          const target = fieldNode(bad);
          if (target) {
            target.scrollIntoView({ behavior: "smooth", block: "center" });
            if (typeof target.focus === "function") target.focus({ preventScroll: true });
          }
          return;
        }
        jumpToStep(nextStep, true);
      });
    });

    let scrollRaf = 0;
    window.addEventListener("scroll", () => {
      if (quickMode || Date.now() < manualScrollLockUntil || scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        if (quickMode || Date.now() < manualScrollLockUntil) return;
        let best = activeStep;
        for (let s = 1; s <= 5; s++) {
          const fs = $("step" + s);
          if (!fs || fs.hidden) continue;
          const rect = fs.getBoundingClientRect();
          if (rect.top <= 200 && rect.bottom > 120) best = s;
        }
        if (best !== activeStep) {
          activeStep = best;
          if (lastCollected) updateStepper(lastCollected, false);
        }
      });
    }, { passive: true });
  }

  function init() {
    LP.initChrome();
    if (!LP.factory) banner("warn", "Launching soon", "The launchpad factory is not configured on this site yet. You can fill in the form, but launching is disabled.");
    initOptionalAnchors();
    applyQueryOrDraft();

    const form = $("createForm");
    form.addEventListener("focusin", (e) => {
      if (quickMode) return;
      const fs = e.target.closest && e.target.closest("fieldset[id^='step']");
      if (!fs) return;
      const step = Number(fs.id.slice(4));
      if (step >= 1 && step <= 5 && step !== activeStep) {
        activeStep = step;
        if (lastCollected) updateStepper(lastCollected, false);
      }
    });
    form.addEventListener("input", (e) => {
      const id = (e.target.id || "").replace(/^f/, "");
      if (id) touched.add(id);
      if (e.target.id === "fSymbol") {
        symbolAuto = false;
        const up = e.target.value.toUpperCase();
        if (up !== e.target.value) e.target.value = up;
      } else if (e.target.id === "fName" && quickMode && symbolAuto) {
        $("fSymbol").value = deriveSymbol(e.target.value);
      }
      saveDraft();
      refresh();
    });
    if ($("fName")) {
      $("fName").addEventListener("blur", () => {
        if (quickMode && symbolAuto && !val("fSymbol") && val("fName")) {
          $("fSymbol").value = deriveSymbol(val("fName"));
          saveDraft();
          refresh();
        }
      });
    }
    form.addEventListener("change", (e) => {
      if (e.target.id === "ack1" || e.target.id === "ack2") touched.add("Ack");
      saveDraft();
      refresh();
    });
    form.addEventListener("submit", submit);

    if ($("clearDraftBtn")) {
      $("clearDraftBtn").addEventListener("click", () => {
        for (const id of DRAFT_IDS) if ($(id)) $(id).value = id === "fLimit" ? "5" : id === "fRoyalty" ? "5" : "";
        for (const [n, v] of [["mode", "hidden"], ["hiddenSrc", "auto"], ["start", "now"]]) {
          const r = document.querySelector(`input[name="${n}"][value="${v}"]`);
          if (r) r.checked = true;
        }
        $("ack1").checked = false;
        $("ack2").checked = false;
        symbolAuto = true;
        activeStep = 1;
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
    bindWizardAndModes();

    const wantQuick = !LP.getParam("base") && (location.hash === "#quick" || LP.getParam("mode") === "quick");
    setLaunchMode(wantQuick, false);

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
