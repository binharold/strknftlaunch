/* Creator Studio page logic: tabs, Pinata IPFS uploader, offline ZIP generator,
 * live metadata verifier, and STRK launch economics calculator.
 * The Generative tab's logic lives in generative.js. */
(() => {
  "use strict";
  const LP = window.LP;
  const LPT = window.LPTools;
  const { $ } = LP;

  const TABS = ["upload", "gen", "zip", "verify", "calc"];

  function setTab(name) {
    const active = TABS.includes(name) ? name : "upload";
    for (const t of TABS) {
      const cap = t[0].toUpperCase() + t.slice(1);
      const btn = $("tab" + cap);
      const panel = $("panel" + cap);
      const on = t === active;
      if (btn) {
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-selected", String(on));
      }
      if (panel) panel.hidden = !on;
    }
  }

  // ------------------------------------------------------------------
  // 1. Pinata IPFS Upload
  // ------------------------------------------------------------------
  function refreshJwtUi() {
    const jwt = LPT.getPinataJwt();
    $("pinataJwt").value = jwt;
    const badge = $("jwtBadge");
    badge.textContent = jwt ? "Active in session" : "Not set";
    badge.className = "chip " + (jwt ? "chip-verified" : "");
  }

  function bindCopy(btnId, textId, label) {
    let timer = 0;
    $(btnId).addEventListener("click", async () => {
      const v = $(textId).textContent.trim();
      if (!v) return;
      if (await LP.copyText(v)) {
        $(btnId).textContent = "Copied";
        $(btnId).classList.add("is-copied");
        clearTimeout(timer);
        timer = setTimeout(() => { $(btnId).textContent = label || "Copy"; $(btnId).classList.remove("is-copied"); }, 1600);
        LP.toast("Copied to clipboard.", "ok");
      }
    });
  }

  function naturalSort(files) {
    return [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  }

  function initUpload() {
    refreshJwtUi();
    $("saveJwtBtn").addEventListener("click", () => {
      const saved = LPT.setPinataJwt($("pinataJwt").value);
      refreshJwtUi();
      LP.setStatus($("jwtStatus"), saved ? "Pinata JWT saved for this browser tab." : "JWT cleared.", saved ? "ok" : "");
    });
    $("clearJwtBtn").addEventListener("click", () => {
      LPT.setPinataJwt("");
      refreshJwtUi();
      LP.setStatus($("jwtStatus"), "JWT cleared from session.");
    });

    $("singleFile").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      $("singleFileName").textContent = `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`;
      try {
        const dataUrl = await LPT.readFileAsDataUrl(file);
        $("singlePreviewImg").src = dataUrl;
        $("singlePreviewMedia").hidden = false;
        $("singlePreviewMedia").classList.add("loaded");
      } catch (_) {}
    });

    $("singleUploadBtn").addEventListener("click", async () => {
      const file = $("singleFile").files && $("singleFile").files[0];
      const jwt = LPT.getPinataJwt() || LPT.setPinataJwt($("pinataJwt").value);
      refreshJwtUi();
      if (!file) return LP.setStatus($("singleStatus"), "Pick an image file first.", "err");
      if (!jwt) return LP.setStatus($("singleStatus"), "Paste and save your Pinata JWT above.", "err");
      $("singleUploadBtn").disabled = true;
      $("singleUploadBtn").classList.add("busy");
      LP.setStatus($("singleStatus"), "Uploading to Pinata IPFS…");
      try {
        const uri = await LPT.pinFile(file, jwt, file.name);
        $("singleCid").textContent = uri;
        $("singleUseLink").href = "create.html?image=" + encodeURIComponent(uri);
        $("singleResult").hidden = false;
        LP.setStatus($("singleStatus"), "Pinned to IPFS.", "ok");
      } catch (err) {
        LP.setStatus($("singleStatus"), err.message || "Upload failed.", "err");
      } finally {
        $("singleUploadBtn").disabled = false;
        $("singleUploadBtn").classList.remove("busy");
      }
    });

    $("multiFiles").addEventListener("change", (e) => {
      const n = e.target.files ? e.target.files.length : 0;
      $("multiCount").textContent = n ? `${n} image${n > 1 ? "s" : ""} ready` : "Select multiple images…";
    });

    $("multiUploadBtn").addEventListener("click", async () => {
      const files = naturalSort($("multiFiles").files || []);
      const jwt = LPT.getPinataJwt() || LPT.setPinataJwt($("pinataJwt").value);
      refreshJwtUi();
      const name = String($("upName").value || "").trim() || "Collection";
      const desc = String($("upDesc").value || "").trim();
      if (!files.length) return LP.setStatus($("multiStatus"), "Select one or more artwork files.", "err");
      if (!jwt) return LP.setStatus($("multiStatus"), "Paste and save your Pinata JWT above.", "err");

      $("multiUploadBtn").disabled = true;
      $("multiUploadBtn").classList.add("busy");
      LP.setStatus($("multiStatus"), `Step 1/2: Pinning ${files.length} images to IPFS…`);
      try {
        const imgEntries = files.map((file, idx) => {
          const dot = file.name.lastIndexOf(".");
          const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : "";
          return { relPath: `${idx + 1}${ext}`, blob: file, ext };
        });
        const imgBaseUri = await LPT.pinDirectory(imgEntries, jwt, name + "-images");
        LP.setStatus($("multiStatus"), `Step 2/2: Generating & pinning ${files.length} extensionless metadata files…`);
        const metaEntries = imgEntries.map((item, idx) => {
          const i = idx + 1;
          const obj = { name: `${name} #${i}`, image: imgBaseUri + item.relPath };
          if (desc) obj.description = desc;
          return { relPath: String(i), blob: new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }) };
        });
        const metaBaseUri = await LPT.pinDirectory(metaEntries, jwt, name + "-metadata");
        $("multiImagesCid").textContent = imgBaseUri;
        $("multiMetaCid").textContent = metaBaseUri;
        const q = new URLSearchParams({
          name,
          desc,
          supply: String(files.length),
          image: imgBaseUri + imgEntries[0].relPath,
          base: metaBaseUri,
        });
        $("multiLaunchLink").href = "create.html?" + q.toString();
        $("multiResult").hidden = false;
        LP.setStatus($("multiStatus"), "Images and extensionless metadata pinned!", "ok");
      } catch (err) {
        LP.setStatus($("multiStatus"), err.message || "Collection upload failed.", "err");
      } finally {
        $("multiUploadBtn").disabled = false;
        $("multiUploadBtn").classList.remove("busy");
      }
    });

    bindCopy("singleCopyBtn", "singleCid", "Copy");
    bindCopy("copyMultiImages", "multiImagesCid", "Copy");
    bindCopy("copyMultiMeta", "multiMetaCid", "Copy");
  }

  // ------------------------------------------------------------------
  // 2. Offline Metadata ZIP Generator
  // ------------------------------------------------------------------
  function zipOptions() {
    const mode = (document.querySelector('input[name="zMode"]:checked') || {}).value || "folder";
    return {
      name: $("zName").value,
      description: $("zDesc").value,
      supply: $("zSupply").value,
      imageMode: mode,
      imagesBaseUri: $("zImgBase").value,
      imageExt: $("zExt").value,
      singleImageUri: $("zSingleImg").value,
      attributes: $("zTraits").value,
      seed: $("zSeed").value,
    };
  }

  function refreshZipPreview() {
    const opts = zipOptions();
    const isGenesis = opts.imageMode === "pq-genesis";
    $("zImgBaseBox").hidden = opts.imageMode === "single";
    $("zSingleImgBox").hidden = opts.imageMode !== "single";
    $("zGenesisNote").hidden = !isGenesis;
    $("zSeedBox").hidden = !isGenesis;
    $("zUnrevealedBtn").hidden = !isGenesis;
    $("zSupply").disabled = isGenesis;
    if (isGenesis) $("zSupply").value = "3333";
    const first = isGenesis
      ? LPT.genesisPreviewEntry(opts)
      : LPT.generateMetadataFiles({ ...opts, supply: 1 })[0];
    $("zPreview").textContent = first ? first.jsonString : "{}";
  }

  async function downloadGenesisZip(opts) {
    let seed = String(opts.seed || "").trim();
    let randomSeed = false;
    if (!seed) {
      seed = LPT.randomGenesisSeed();
      randomSeed = true;
    }
    const norm = LPT.normalizeGenesisSeed(seed);
    if (!norm.ok) return LP.setStatus($("zStatus"), norm.error, "err");
    const btn = $("zDownloadBtn");
    btn.disabled = true;
    btn.classList.add("busy");
    LP.setStatus($("zStatus"), "Shuffling 3,333 tokens from the seed…");
    try {
      const out = await LPT.generateGenesisMetadataFiles({ ...opts, seed: norm.seed });
      const slug = "starkquanta-genesis-metadata.zip";
      LPT.downloadBlob(LPT.buildZip(out.files), slug);
      if (randomSeed) $("zSeed").value = out.seed;
      $("gvSeed").value = out.seed;
      LP.setStatus(
        $("zStatus"),
        `Built metadata/1..3333 in ${slug} (unrevealed.json is NOT inside). Seed: ${out.seed} · Fingerprint: ${out.fingerprint}`
          + (randomSeed ? " · Random seed: fine for a private test, not verifiable in advance." : ""),
        "ok"
      );
    } catch (err) {
      LP.setStatus($("zStatus"), (err && err.message) || "Could not build the Genesis metadata.", "err");
    } finally {
      btn.disabled = false;
      btn.classList.remove("busy");
    }
  }

  function initZip() {
    for (const id of ["zName", "zDesc", "zSupply", "zImgBase", "zExt", "zSingleImg", "zTraits"]) {
      $(id).addEventListener("input", refreshZipPreview);
      $(id).addEventListener("change", refreshZipPreview);
    }
    document.querySelectorAll('input[name="zMode"]').forEach((r) => r.addEventListener("change", refreshZipPreview));
    $("zDownloadBtn").addEventListener("click", () => {
      const opts = zipOptions();
      const isGenesis = opts.imageMode === "pq-genesis";
      const rawSupply = isGenesis ? LPT.GENESIS_SUPPLY : Math.floor(Number(opts.supply));
      if (!Number.isFinite(rawSupply) || rawSupply < 1 || rawSupply > 10000) {
        return LP.setStatus($("zStatus"), "Enter a whole supply between 1 and 10,000.", "err");
      }
      if (opts.imageMode !== "single" && !String(opts.imagesBaseUri || "").trim()) {
        return LP.setStatus($("zStatus"), "Enter your images folder URI.", "err");
      }
      if (opts.imageMode === "single" && !String(opts.singleImageUri || "").trim()) {
        return LP.setStatus($("zStatus"), "Enter your single image URI.", "err");
      }
      if (isGenesis) return downloadGenesisZip(opts);
      const files = LPT.generateMetadataFiles(opts);
      const slug = (String(opts.name || "metadata").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "collection") + "-metadata.zip";
      LPT.downloadBlob(LPT.buildZip(files), slug);
      LP.setStatus($("zStatus"), `Generated ${files.length} extensionless files (metadata/1..${files.length}) in ${slug}.`, "ok");
    });
    $("zUnrevealedBtn").addEventListener("click", () => {
      const opts = zipOptions();
      if (!String(opts.imagesBaseUri || "").trim()) return LP.setStatus($("zStatus"), "Enter your images folder URI.", "err");
      const file = LPT.genesisUnrevealedFile(opts);
      LPT.downloadBlob(new Blob([file.data], { type: "application/json" }), file.name);
      LP.setStatus($("zStatus"), "Downloaded unrevealed.json. Upload it as a single file (not inside the metadata folder) and use its ipfs:// link as the hidden metadata.", "ok");
    });
    refreshZipPreview();
  }

  // ------------------------------------------------------------------
  // Genesis fairness check: seed + token ID -> tier
  // ------------------------------------------------------------------
  function initGenesisVerify() {
    let seq = 0;
    let timer = 0;
    const run = async (fromInput) => {
      const my = ++seq;
      const seedRaw = $("gvSeed").value;
      const tokenRaw = String($("gvToken").value || "").trim();
      const norm = LPT.normalizeGenesisSeed(seedRaw);
      $("gvResult").hidden = true;
      if (!norm.ok) {
        LP.setStatus($("gvStatus"), fromInput && norm.empty ? "" : norm.error, fromInput && norm.empty ? "" : "err");
        return;
      }
      if (!/^\d{1,4}$/.test(tokenRaw) || Number(tokenRaw) < 1 || Number(tokenRaw) > LPT.GENESIS_SUPPLY) {
        LP.setStatus($("gvStatus"), "Token ID must be a whole number from 1 to 3,333.", "err");
        return;
      }
      LP.setStatus($("gvStatus"), "Recomputing the shuffle…");
      try {
        const r = await LPT.genesisTierOf(norm.seed, Number(tokenRaw));
        if (my !== seq) return;
        const t = r.tier;
        $("gvResult").replaceChildren(...[
          ["Token", "#" + r.tokenId],
          ["Scheme", t.name],
          ["Rarity", `${t.tier} (${t.count.toLocaleString("en-US")} of 3,333 · ${t.share})`],
          ["Standard", `${t.nist} · ${t.level}`],
          ["Seed used", r.seed],
          ["Shuffle fingerprint", r.fingerprint],
        ].flatMap(([k, v]) => [LP.el("dt", { text: k }), LP.el("dd", { text: v, className: k === "Seed used" || k === "Shuffle fingerprint" ? "mono" : null })]));
        $("gvResult").hidden = false;
        LP.setStatus($("gvStatus"), `Token #${r.tokenId} is ${t.name} (${t.tier}).`, "ok");
      } catch (err) {
        if (my !== seq) return;
        LP.setStatus($("gvStatus"), (err && err.message) || "Could not compute the tier.", "err");
      }
    };
    $("gvBtn").addEventListener("click", () => run(false));
    for (const id of ["gvSeed", "gvToken"]) {
      $(id).addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => run(true), 250); });
      $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") { clearTimeout(timer); run(false); } });
    }
  }

  // ------------------------------------------------------------------
  // 3. Live Reveal & URI Verifier
  // ------------------------------------------------------------------
  function initVerify() {
    const syncMode = () => {
      const mode = (document.querySelector('input[name="vMode"]:checked') || {}).value || "folder";
      $("vTokenBox").hidden = mode !== "folder";
    };
    document.querySelectorAll('input[name="vMode"]').forEach((r) => r.addEventListener("change", syncMode));
    $("vBtn").addEventListener("click", async () => {
      const mode = (document.querySelector('input[name="vMode"]:checked') || {}).value || "folder";
      const uri = $("vUri").value.trim();
      const tokenId = Number($("vTokenId").value) || 1;
      $("vBtn").disabled = true;
      $("vBtn").classList.add("busy");
      const res = await LPT.inspectUri(uri, { folder: mode === "folder", tokenId });
      $("vBtn").disabled = false;
      $("vBtn").classList.remove("busy");
      LPT.renderInspectBox($("vResult"), res);
    });
    syncMode();
  }

  // ------------------------------------------------------------------
  // 4. STRK Launch Economics Calculator
  // ------------------------------------------------------------------
  function numVal(id, fallback = 0) {
    const n = Number(String($(id).value || "").trim());
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  }

  function fmtStrk(n) {
    return n.toLocaleString("en-US", { maximumFractionDigits: 4 }) + " " + LP.symbol;
  }

  function refreshCalc() {
    const price = numVal("cPrice", 0);
    const supply = Math.floor(numVal("cSupply", 0));
    const feePct = Math.min(10, Math.max(0, numVal("cFee", 5)));
    const royaltyPct = Math.min(10, Math.max(0, numVal("cRoyalty", 5)));
    const secVol = numVal("cSecVol", 0);

    const feePerNft = price * (feePct / 100);
    const creatorPerNft = price - feePerNft;
    const grossTotal = price * supply;
    const feeTotal = feePerNft * supply;
    const netTotal = creatorPerNft * supply;
    const royaltyEst = secVol * (royaltyPct / 100);

    $("cBuyerPays").textContent = fmtStrk(price);
    $("cCreatorPerNft").textContent = fmtStrk(creatorPerNft);
    $("cFeePerNft").textContent = fmtStrk(feePerNft);
    $("cSplitCreator").style.width = (100 - feePct) + "%";
    $("cSplitFee").style.width = feePct + "%";
    $("cGrossTotal").textContent = fmtStrk(grossTotal);
    $("cFeeTotal").textContent = fmtStrk(feeTotal);
    $("cNetTotal").textContent = fmtStrk(netTotal);
    $("cRoyaltyEst").textContent = fmtStrk(royaltyEst);
  }

  function initCalc() {
    for (const id of ["cPrice", "cSupply", "cFee", "cRoyalty", "cSecVol"]) {
      $(id).addEventListener("input", refreshCalc);
    }
    refreshCalc();
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  function init() {
    LP.initChrome();
    document.querySelectorAll(".studio-tabs .tab[data-tab]").forEach((b) => {
      b.addEventListener("click", () => {
        const name = b.dataset.tab;
        setTab(name);
        try { history.replaceState(null, "", "#" + name); } catch (_) {}
      });
    });
    const hash = location.hash.replace(/^#/, "");
    setTab(TABS.includes(hash) ? hash : "upload");
    window.addEventListener("hashchange", () => {
      const h = location.hash.replace(/^#/, "");
      if (TABS.includes(h)) setTab(h);
    });

    initUpload();
    initZip();
    initGenesisVerify();
    initVerify();
    initCalc();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
