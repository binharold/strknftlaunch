/* StarkQuanta Creator Studio — Custom Rarity Tier Builder (tools.html#rarity).
 *
 * Lets creators define 2–10 custom rarity tiers (name, exact quantity, ipfs:// or https://
 * image URI) with exact distribution totals, deterministic SHA-256 CTR seeded shuffle,
 * per-ID preview, token ID lookup, config save/export/import, and extensionless
 * metadata/1..N ZIP export compatible with Starknet LaunchCollection reveal tooling.
 *
 * Strict CSP safe: no inline scripts/styles, DOM built with LP.el only, crypto RNG only, zero network calls. */
(() => {
  "use strict";
  const LP = window.LP;
  const LPT = window.LPTools;
  const { $, el } = LP;

  const DOMAIN = "starkquanta-custom-rarity-v1:";
  const MIN_TIERS = 2;
  const MAX_TIERS = 10;
  const MAX_SUPPLY = 10000;
  const CONFIG_VERSION = 1;
  const STORAGE_KEY = "lprarity_config_v1";
  const PREVIEW_PAGE_SIZE = 12;

  const fmtInt = (n) => Number(n).toLocaleString("en-US");

  // ------------------------------------------------------------------
  // 1. Default config, formatting & validation (pure)
  // ------------------------------------------------------------------
  function defaultConfig() {
    return {
      version: CONFIG_VERSION,
      name: "Stark Pioneers",
      description: "Custom rarity NFT collection prepared with StarkQuanta Creator Studio.",
      seed: "stark-pioneers-v1",
      extraTraits: "",
      tiers: [
        { name: "Common", count: "65", image: "" },
        { name: "Rare", count: "25", image: "" },
        { name: "Legendary", count: "10", image: "" },
      ],
    };
  }

  function formatShare(count, total) {
    if (!Number.isFinite(count) || !Number.isFinite(total) || total <= 0) return "0%";
    const pct = (count / total) * 100;
    return pct.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1") + "%";
  }

  function tierColorClass(index) {
    return "r-tier-c" + (Math.abs(Number(index) || 0) % MAX_TIERS);
  }

  /**
   * Validates raw form or imported configuration.
   * Returns:
   *   { ok, canPreview, errors, tierErrors, fieldErrors, totalSupply, config }
   * - canPreview: true when 2..10 tiers, names, integer counts, total <= MAX_SUPPLY and seed are valid.
   * - ok: canPreview AND non-empty collection name AND all tier image URIs are valid ipfs:// or https://.
   */
  function validateConfig(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const name = String(src.name == null ? "" : src.name).trim();
    const description = String(src.description == null ? "" : src.description).trim();
    const extraTraits = String(src.extraTraits == null ? "" : src.extraTraits);
    const seedRes = LPT.normalizeSeed(src.seed, {
      emptyError: "Enter a reproducible seed or click New seed.",
      hexError: "A hex seed is 0x followed by up to 64 hex digits.",
    });

    const errors = [];
    const fieldErrors = {};
    let canPreview = true;

    if (!name) {
      fieldErrors.name = "Enter a collection name.";
      errors.push("Enter a collection name.");
    } else if (name.length > 64) {
      fieldErrors.name = "Collection name must be 64 characters or fewer.";
      errors.push(fieldErrors.name);
    }

    if (description.length > 600) {
      fieldErrors.description = "Description must be 600 characters or fewer.";
      errors.push(fieldErrors.description);
    }

    if (!seedRes.ok) {
      fieldErrors.seed = seedRes.error;
      errors.push(seedRes.error);
      canPreview = false;
    }

    const rawTiers = Array.isArray(src.tiers) ? src.tiers : [];
    if (rawTiers.length < MIN_TIERS || rawTiers.length > MAX_TIERS) {
      const msg = `Define between ${MIN_TIERS} and ${MAX_TIERS} rarity tiers.`;
      fieldErrors.tiers = msg;
      errors.push(msg);
      canPreview = false;
    }

    const tierErrors = rawTiers.map(() => ({}));
    const cleanTiers = [];
    const nameSeen = new Map();
    let totalSupply = 0;

    rawTiers.forEach((item, idx) => {
      const t = item && typeof item === "object" ? item : {};
      const tName = String(t.name == null ? "" : t.name).trim();
      const tCountStr = String(t.count == null ? "" : t.count).trim();
      const tImageRaw = String(t.image == null ? "" : t.image).trim();
      const label = `Tier ${idx + 1}`;

      if (!tName) {
        tierErrors[idx].name = "Enter a tier name.";
        errors.push(`${label}: Enter a tier name.`);
        canPreview = false;
      } else if (tName.length > 48) {
        tierErrors[idx].name = "Tier name must be 48 characters or fewer.";
        errors.push(`${label}: Tier name is too long (48 chars max).`);
        canPreview = false;
      } else {
        const key = tName.toLowerCase();
        if (nameSeen.has(key)) {
          const prevIdx = nameSeen.get(key);
          tierErrors[idx].name = `Duplicate tier name "${tName}".`;
          if (!tierErrors[prevIdx].name) tierErrors[prevIdx].name = `Duplicate tier name "${tName}".`;
          errors.push(`Tier names must be unique (duplicate "${tName}").`);
          canPreview = false;
        } else {
          nameSeen.set(key, idx);
        }
      }

      let parsedCount = 0;
      if (!/^\d+$/.test(tCountStr)) {
        tierErrors[idx].count = "Quantity must be a whole number (at least 1).";
        errors.push(`${label}: Quantity must be a whole number (at least 1).`);
        canPreview = false;
      } else {
        parsedCount = Number(tCountStr);
        if (!Number.isSafeInteger(parsedCount) || parsedCount < 1 || parsedCount > MAX_SUPPLY) {
          tierErrors[idx].count = `Quantity must be between 1 and ${fmtInt(MAX_SUPPLY)}.`;
          errors.push(`${label}: Quantity must be between 1 and ${fmtInt(MAX_SUPPLY)}.`);
          canPreview = false;
        } else {
          totalSupply += parsedCount;
        }
      }

      const imgRes = LPT.validateImageUri(tImageRaw);
      let finalImage = "";
      if (!imgRes.ok) {
        tierErrors[idx].image = imgRes.error;
        errors.push(`${label}${tName ? ` (${tName})` : ""}: ${imgRes.error}`);
      } else {
        finalImage = imgRes.uri;
      }

      cleanTiers.push({
        name: tName || label,
        count: parsedCount,
        image: finalImage,
        rawImage: tImageRaw,
      });
    });

    if (canPreview && (totalSupply < MIN_TIERS || totalSupply > MAX_SUPPLY)) {
      const msg = `Total supply across all tiers must be between ${MIN_TIERS} and ${fmtInt(MAX_SUPPLY)} (currently ${fmtInt(totalSupply)}).`;
      fieldErrors.supply = msg;
      errors.push(msg);
      canPreview = false;
    }

    const ok = canPreview && errors.length === 0;
    return {
      ok,
      canPreview,
      errors,
      tierErrors,
      fieldErrors,
      totalSupply,
      config: {
        version: CONFIG_VERSION,
        name: name || "Untitled",
        description,
        seed: seedRes.ok ? seedRes.seed : "",
        seedKind: seedRes.ok ? seedRes.kind : "",
        extraTraits,
        tiers: cleanTiers,
      },
    };
  }

  // ------------------------------------------------------------------
  // 2. Deterministic SHA-256 CTR shuffle, lookup & metadata generation
  // ------------------------------------------------------------------
  const shuffleCache = new Map();

  function shuffleCacheKey(cfg) {
    return JSON.stringify([
      cfg.seed,
      cfg.tiers.map((t) => [t.name, t.count, t.image]),
    ]);
  }

  /**
   * Shuffles the exact tier deck using LPTools.shuffleDeck (SHA-256 CTR Fisher-Yates).
   * Returns { seed, totalSupply, assignments (Uint8Array of tier indices), counts, fingerprint }.
   */
  async function shuffleTiers(config) {
    const key = shuffleCacheKey(config);
    if (shuffleCache.has(key)) return shuffleCache.get(key);

    const ordered = [];
    for (let ti = 0; ti < config.tiers.length; ti++) {
      const n = config.tiers[ti].count;
      for (let k = 0; k < n; k++) ordered.push(ti);
    }

    const shuffled = await LPT.shuffleDeck(ordered, config.seed, DOMAIN);
    const assignments = new Uint8Array(shuffled.length);
    const counts = config.tiers.map(() => 0);
    const lines = new Array(shuffled.length);

    for (let i = 0; i < shuffled.length; i++) {
      const ti = shuffled[i];
      assignments[i] = ti;
      counts[ti]++;
      const t = config.tiers[ti];
      lines[i] = `${i + 1}:${t.name}:${t.image}`;
    }

    const fingerprint = await LPT.sha256Hex(lines.join("\n"));
    const result = Object.freeze({
      seed: config.seed,
      totalSupply: assignments.length,
      assignments,
      counts: Object.freeze(counts),
      fingerprint,
    });

    if (shuffleCache.size >= 8) shuffleCache.clear();
    shuffleCache.set(key, result);
    return result;
  }

  /** Builds the ERC-721 metadata object + formatted JSON string for a single token ID (1..N). */
  function buildTokenMetadata(config, shuffleResult, tokenId, parsedExtra) {
    const id = Number(tokenId);
    if (!Number.isInteger(id) || id < 1 || id > shuffleResult.totalSupply) {
      throw new Error(`Token ID must be a whole number from 1 to ${fmtInt(shuffleResult.totalSupply)}.`);
    }
    const tierIndex = shuffleResult.assignments[id - 1];
    const tier = config.tiers[tierIndex];
    const share = formatShare(tier.count, shuffleResult.totalSupply);
    const extra = Array.isArray(parsedExtra) ? parsedExtra : LPT.parseAttributesText(config.extraTraits);

    const meta = { name: `${config.name} #${id}` };
    if (config.description) meta.description = config.description;
    if (tier.image) meta.image = tier.image;
    meta.attributes = [
      { trait_type: "Rarity", value: tier.name },
      { trait_type: "Tier Supply", value: `${tier.count} / ${shuffleResult.totalSupply} (${share})` },
      ...extra,
    ];

    return {
      tokenId: id,
      tierIndex,
      tier,
      share,
      meta,
      jsonString: JSON.stringify(meta, null, 2),
    };
  }

  /** Generates extensionless metadata/1..N file entries ready for LPTools.buildZip. */
  function generateMetadataFiles(config, shuffleResult) {
    const enc = new TextEncoder();
    const extra = LPT.parseAttributesText(config.extraTraits);
    const out = new Array(shuffleResult.totalSupply);
    for (let i = 1; i <= shuffleResult.totalSupply; i++) {
      const entry = buildTokenMetadata(config, shuffleResult, i, extra);
      out[i - 1] = {
        name: `metadata/${i}`,
        rawName: String(i),
        tierIndex: entry.tierIndex,
        jsonString: entry.jsonString,
        data: enc.encode(entry.jsonString),
      };
    }
    return out;
  }

  // ------------------------------------------------------------------
  // 3. Config persistence (JSON export/import + localStorage)
  // ------------------------------------------------------------------
  function serializeConfig(state) {
    return JSON.stringify({
      version: CONFIG_VERSION,
      name: String(state.name == null ? "" : state.name).trim(),
      description: String(state.description == null ? "" : state.description).trim(),
      seed: String(state.seed == null ? "" : state.seed).trim(),
      extraTraits: String(state.extraTraits == null ? "" : state.extraTraits),
      tiers: (Array.isArray(state.tiers) ? state.tiers : []).slice(0, MAX_TIERS).map((t) => ({
        name: String(t.name == null ? "" : t.name).trim(),
        count: /^\d+$/.test(String(t.count == null ? "" : t.count).trim())
          ? Number(String(t.count).trim())
          : String(t.count == null ? "" : t.count).trim(),
        image: String(t.image == null ? "" : t.image).trim(),
      })),
    }, null, 2);
  }

  function parseConfigJson(text) {
    let parsed;
    try {
      parsed = JSON.parse(String(text || ""));
    } catch (_) {
      return { ok: false, error: "File is not valid JSON." };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Configuration JSON must be an object." };
    }
    if (!Array.isArray(parsed.tiers) || parsed.tiers.length < MIN_TIERS || parsed.tiers.length > MAX_TIERS) {
      return { ok: false, error: `Configuration must contain between ${MIN_TIERS} and ${MAX_TIERS} rarity tiers.` };
    }
    const tiers = parsed.tiers.map((item) => {
      const t = item && typeof item === "object" ? item : {};
      return {
        name: String(t.name == null ? "" : t.name).slice(0, 48),
        count: String(t.count == null ? "" : t.count).trim(),
        image: String(t.image == null ? "" : t.image).slice(0, 1024),
      };
    });
    return {
      ok: true,
      state: {
        version: CONFIG_VERSION,
        name: String(parsed.name == null ? "" : parsed.name).slice(0, 64),
        description: String(parsed.description == null ? "" : parsed.description).slice(0, 600),
        seed: String(parsed.seed == null ? "" : parsed.seed).slice(0, 200),
        extraTraits: String(parsed.extraTraits == null ? "" : parsed.extraTraits).slice(0, 1200),
        tiers,
      },
    };
  }

  function saveConfigToStorage(state) {
    try {
      localStorage.setItem(STORAGE_KEY, serializeConfig(state));
      return true;
    } catch (_) {
      return false;
    }
  }

  function loadConfigFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = parseConfigJson(raw);
      return parsed.ok ? parsed.state : null;
    } catch (_) {
      return null;
    }
  }

  function clearConfigStorage() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
  }

  // ------------------------------------------------------------------
  // 4. UI Controller (DOM built exclusively with LP.el)
  // ------------------------------------------------------------------
  const ui = {
    state: defaultConfig(),
    validation: null,
    shuffle: null,
    selectedToken: 1,
    previewPage: 0,
    previewFilter: "all",
    renderSeq: 0,
    debounceTimer: 0,
    lookupTimer: 0,
  };

  function setConfigBadge(text, kind) {
    const b = $("rConfigBadge");
    if (!b) return;
    b.textContent = text;
    b.className = "chip" + (kind ? " chip-" + kind : "");
  }

  function syncTopInputsFromState() {
    $("rName").value = ui.state.name;
    $("rDesc").value = ui.state.description;
    $("rSeed").value = ui.state.seed;
    $("rTraits").value = ui.state.extraTraits;
    refreshNameHint();
  }

  function refreshNameHint() {
    const n = String(ui.state.name || "").trim() || "Untitled";
    $("rNameHint").textContent = `Token 1 is named “${n} #1”.`;
  }

  function nextUniqueTierName() {
    const existing = new Set(ui.state.tiers.map((t) => String(t.name || "").trim().toLowerCase()));
    const suggestions = ["Common", "Uncommon", "Rare", "Epic", "Legendary", "Mythic", "Relic", "Celestial", "Apex", "Prime"];
    for (const s of suggestions) {
      if (!existing.has(s.toLowerCase())) return s;
    }
    for (let i = 1; i <= 20; i++) {
      const candidate = `Tier ${i}`;
      if (!existing.has(candidate.toLowerCase())) return candidate;
    }
    return "Custom Tier";
  }

  function renderTierList() {
    const list = $("rTierList");
    const count = ui.state.tiers.length;
    $("rTierCount").textContent = `${count} / ${MAX_TIERS} tiers`;
    $("rAddTierBtn").disabled = count >= MAX_TIERS;

    const nodes = ui.state.tiers.map((tier, idx) => {
      const colorCls = tierColorClass(idx);
      const nameId = `rTierName_${idx}`;
      const countId = `rTierCount_${idx}`;
      const imgId = `rTierImage_${idx}`;

      const nameInput = el("input", {
        id: nameId,
        type: "text",
        maxlength: "48",
        value: tier.name,
        placeholder: `e.g. Tier ${idx + 1}`,
        spellcheck: "false",
        dataset: { tierIdx: String(idx), field: "name" },
        on: {
          input: (e) => {
            ui.state.tiers[idx].name = e.target.value;
            scheduleRecompute();
          },
        },
      });

      const countInput = el("input", {
        id: countId,
        type: "text",
        inputmode: "numeric",
        value: String(tier.count),
        placeholder: "10",
        autocomplete: "off",
        dataset: { tierIdx: String(idx), field: "count" },
        on: {
          input: (e) => {
            ui.state.tiers[idx].count = e.target.value;
            scheduleRecompute();
          },
        },
      });

      const imgInput = el("input", {
        id: imgId,
        type: "text",
        maxlength: "1024",
        value: tier.image,
        placeholder: "ipfs://<CID>/tier.png or https://…",
        spellcheck: "false",
        autocomplete: "off",
        dataset: { tierIdx: String(idx), field: "image" },
        on: {
          input: (e) => {
            ui.state.tiers[idx].image = e.target.value;
            scheduleRecompute();
          },
        },
      });

      const upBtn = el("button", {
        type: "button",
        className: "btn btn-ghost btn-sm",
        text: "↑",
        disabled: idx === 0,
        "aria-label": `Move tier ${idx + 1} up`,
        dataset: { action: "up", tierIdx: String(idx) },
        on: { click: () => moveTier(idx, -1) },
      });

      const downBtn = el("button", {
        type: "button",
        className: "btn btn-ghost btn-sm",
        text: "↓",
        disabled: idx === count - 1,
        "aria-label": `Move tier ${idx + 1} down`,
        dataset: { action: "down", tierIdx: String(idx) },
        on: { click: () => moveTier(idx, 1) },
      });

      const removeBtn = el("button", {
        type: "button",
        className: "btn btn-ghost btn-sm",
        text: "×",
        disabled: count <= MIN_TIERS,
        "aria-label": `Remove tier ${idx + 1}`,
        dataset: { action: "remove", tierIdx: String(idx) },
        on: { click: () => removeTier(idx) },
      });

      const shareSpan = el("span", {
        className: "rarity-tier-share",
        dataset: { role: "tier-share" },
        text: "—",
      });

      const errList = el("ul", {
        className: "rarity-tier-errors",
        dataset: { role: "tier-errors" },
        hidden: true,
      });

      return el(
        "div",
        { className: `rarity-tier-row ${colorCls}`, dataset: { tierRow: String(idx) } },
        el(
          "div",
          { className: "rarity-tier-top" },
          el(
            "span",
            { className: "rarity-tier-index" },
            el("span", { className: "rarity-swatch", "aria-hidden": "true" }),
            `#${idx + 1}`
          ),
          el("div", { className: "rarity-tier-field" }, el("label", { for: nameId, text: "Tier name" }), nameInput),
          el("div", { className: "rarity-tier-field" }, el("label", { for: countId, text: "Quantity" }), countInput),
          shareSpan,
          el("div", { className: "rarity-tier-actions" }, upBtn, downBtn, removeBtn)
        ),
        el("div", { className: "rarity-tier-field" }, el("label", { for: imgId, text: "Artwork image URI (ipfs:// or https://)" }), imgInput),
        errList
      );
    });

    list.replaceChildren(...nodes);
  }

  function addTier() {
    if (ui.state.tiers.length >= MAX_TIERS) return;
    ui.state.tiers.push({ name: nextUniqueTierName(), count: "10", image: "" });
    LP.setStatus($("rExportStatus"), "");
    renderTierList();
    recomputeNow();
  }

  function removeTier(idx) {
    if (ui.state.tiers.length <= MIN_TIERS) return;
    ui.state.tiers.splice(idx, 1);
    if (ui.previewFilter !== "all") {
      ui.previewFilter = "all";
      ui.previewPage = 0;
    }
    LP.setStatus($("rExportStatus"), "");
    renderTierList();
    recomputeNow();
  }

  function moveTier(idx, delta) {
    const target = idx + delta;
    if (target < 0 || target >= ui.state.tiers.length) return;
    const tmp = ui.state.tiers[idx];
    ui.state.tiers[idx] = ui.state.tiers[target];
    ui.state.tiers[target] = tmp;
    ui.previewFilter = "all";
    ui.previewPage = 0;
    LP.setStatus($("rExportStatus"), "");
    renderTierList();
    recomputeNow();
  }

  function syncValidationMarkers(v) {
    // Only prefill public fields. Keep the seed, tier assignments and art private.
    $("rLaunch").hidden = !v.ok;
    if (v.ok) {
      const params = new URLSearchParams({ name: v.config.name, supply: String(v.totalSupply) });
      $("rLaunch").href = "create.html?" + params;
    }
    $("rName").classList.toggle("invalid", Boolean(v.fieldErrors.name));
    $("rDesc").classList.toggle("invalid", Boolean(v.fieldErrors.description));
    $("rSeed").classList.toggle("invalid", Boolean(v.fieldErrors.seed));

    const rows = $("rTierList").querySelectorAll("[data-tier-row]");
    rows.forEach((row, idx) => {
      const te = v.tierErrors[idx] || {};
      const t = v.config.tiers[idx];
      const nameEl = row.querySelector('input[data-field="name"]');
      const countEl = row.querySelector('input[data-field="count"]');
      const imgEl = row.querySelector('input[data-field="image"]');
      const shareEl = row.querySelector('[data-role="tier-share"]');
      const errList = row.querySelector('[data-role="tier-errors"]');

      if (nameEl) nameEl.classList.toggle("invalid", Boolean(te.name));
      if (countEl) countEl.classList.toggle("invalid", Boolean(te.count));
      // Only mark image input red if the user typed an invalid non-empty URI; empty URI is checked on export.
      const imgInvalid = Boolean(te.image) && Boolean(t && t.rawImage);
      if (imgEl) imgEl.classList.toggle("invalid", imgInvalid);

      if (shareEl) {
        shareEl.textContent = t && t.count > 0 && v.totalSupply > 0
          ? formatShare(t.count, v.totalSupply)
          : "—";
      }

      const rowMsgs = [te.name, te.count, imgInvalid ? te.image : ""].filter(Boolean);
      row.classList.toggle("has-error", rowMsgs.length > 0);
      if (errList) {
        errList.hidden = rowMsgs.length === 0;
        errList.replaceChildren(...rowMsgs.map((m) => el("li", { text: m })));
      }
    });
  }

  function renderDistribution(v) {
    const totalEl = $("rTotalSupply");
    const barEl = $("rDistBar");
    const legendEl = $("rDistBreakdown");

    const overMax = v.totalSupply > MAX_SUPPLY;
    totalEl.textContent = `Total supply: ${fmtInt(v.totalSupply)} NFT${v.totalSupply === 1 ? "" : "s"}`;
    totalEl.classList.toggle("warn-text", overMax || v.totalSupply < MIN_TIERS);

    const segs = [];
    const pills = [];
    v.config.tiers.forEach((t, idx) => {
      const cls = tierColorClass(idx);
      const pct = v.totalSupply > 0 && t.count > 0 ? (t.count / v.totalSupply) * 100 : 0;
      if (pct > 0) {
        const seg = el("span", { className: `rarity-dist-seg ${cls}` });
        seg.style.width = pct.toFixed(4) + "%";
        segs.push(seg);
      }
      pills.push(
        el(
          "li",
          { className: `rarity-dist-pill ${cls}` },
          el("span", { className: "rarity-swatch", "aria-hidden": "true" }),
          el("b", { text: t.name }),
          document.createTextNode(`${fmtInt(t.count)} (${formatShare(t.count, v.totalSupply)})`)
        )
      );
    });

    barEl.replaceChildren(...segs);
    legendEl.replaceChildren(...pills);
  }

  function syncFilterOptions(v) {
    const sel = $("rPreviewFilter");
    const prev = ui.previewFilter;
    const opts = [
      el("option", { value: "all", text: `All tiers (${fmtInt(v.totalSupply)})` }),
      ...v.config.tiers.map((t, idx) =>
        el("option", { value: String(idx), text: `${t.name} (${fmtInt(t.count)})` })
      ),
    ];
    sel.replaceChildren(...opts);
    const validPrev = prev === "all" || (Number.isInteger(Number(prev)) && Number(prev) >= 0 && Number(prev) < v.config.tiers.length);
    ui.previewFilter = validPrev ? prev : "all";
    sel.value = ui.previewFilter;
  }

  function renderSelectedTokenJson() {
    const pre = $("rJsonPreview");
    const title = $("rJsonTitle");
    if (!ui.validation || !ui.validation.canPreview || !ui.shuffle) {
      title.textContent = "Token JSON preview";
      pre.textContent = "{}";
      return;
    }
    const maxId = ui.shuffle.totalSupply;
    const id = Math.max(1, Math.min(maxId, Number(ui.selectedToken) || 1));
    ui.selectedToken = id;
    const built = buildTokenMetadata(ui.validation.config, ui.shuffle, id);
    title.textContent = `Token #${id} JSON preview`;
    pre.textContent = built.jsonString;
  }

  function renderPreviewGrid() {
    const grid = $("rPreviewGrid");
    const pageEl = $("rPreviewPage");
    const prevBtn = $("rPreviewPrev");
    const nextBtn = $("rPreviewNext");
    const statusEl = $("rPreviewStatus");

    if (!ui.validation || !ui.validation.canPreview || !ui.shuffle) {
      grid.replaceChildren();
      pageEl.textContent = "—";
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      const reason = ui.validation && ui.validation.errors.length
        ? ui.validation.errors[0]
        : "Fix tier settings and seed to preview shuffled assignments.";
      LP.setStatus(statusEl, reason, "err");
      return;
    }

    const { assignments, totalSupply } = ui.shuffle;
    const { tiers } = ui.validation.config;
    const filterVal = ui.previewFilter;
    const matchingIds = [];

    if (filterVal === "all") {
      for (let i = 1; i <= totalSupply; i++) matchingIds.push(i);
    } else {
      const wantIdx = Number(filterVal);
      for (let i = 1; i <= totalSupply; i++) {
        if (assignments[i - 1] === wantIdx) matchingIds.push(i);
      }
    }

    const totalMatches = matchingIds.length;
    const totalPages = Math.max(1, Math.ceil(totalMatches / PREVIEW_PAGE_SIZE));
    if (ui.previewPage >= totalPages) ui.previewPage = totalPages - 1;
    if (ui.previewPage < 0) ui.previewPage = 0;

    const start = ui.previewPage * PREVIEW_PAGE_SIZE;
    const slice = matchingIds.slice(start, start + PREVIEW_PAGE_SIZE);

    prevBtn.disabled = ui.previewPage <= 0;
    nextBtn.disabled = ui.previewPage >= totalPages - 1;

    if (!slice.length) {
      grid.replaceChildren();
      pageEl.textContent = "0 results";
      LP.setStatus(statusEl, "No tokens match the selected tier filter.");
      return;
    }

    const endNum = start + slice.length;
    pageEl.textContent = filterVal === "all"
      ? `Tokens #${fmtInt(slice[0])}–#${fmtInt(slice[slice.length - 1])} of ${fmtInt(totalSupply)}`
      : `${fmtInt(start + 1)}–${fmtInt(endNum)} of ${fmtInt(totalMatches)}`;

    const cards = slice.map((tokenId) => {
      const ti = assignments[tokenId - 1];
      const tier = tiers[ti];
      const share = formatShare(tier.count, totalSupply);
      const selected = tokenId === ui.selectedToken;
      return el(
        "button",
        {
          type: "button",
          className: `rarity-token-btn ${tierColorClass(ti)}${selected ? " is-selected" : ""}`,
          dataset: { tokenId: String(tokenId), tierIdx: String(ti) },
          "aria-pressed": String(selected),
          on: {
            click: () => {
              ui.selectedToken = tokenId;
              $("rLookupToken").value = String(tokenId);
              renderPreviewGrid();
              renderSelectedTokenJson();
              runLookup(false);
            },
          },
        },
        el("span", { className: "rarity-token-id", text: `#${tokenId}` }),
        el(
          "span",
          { className: "rarity-token-tier" },
          el("span", { className: "rarity-swatch", "aria-hidden": "true" }),
          tier.name
        ),
        el("span", { className: "rarity-token-share", text: `${fmtInt(tier.count)} / ${fmtInt(totalSupply)} · ${share}` })
      );
    });

    grid.replaceChildren(...cards);
    LP.setStatus(statusEl, "");
  }

  function runLookup(fromInput) {
    const statusEl = $("rLookupStatus");
    const resultEl = $("rLookupResult");
    resultEl.hidden = true;

    if (!ui.validation || !ui.validation.canPreview || !ui.shuffle) {
      LP.setStatus(statusEl, fromInput ? "" : "Fix tier configuration and seed first.", fromInput ? "" : "err");
      return;
    }

    const maxId = ui.shuffle.totalSupply;
    const raw = String($("rLookupToken").value || "").trim();
    if (!raw) {
      LP.setStatus(statusEl, fromInput ? "" : `Enter a token ID from 1 to ${fmtInt(maxId)}.`, fromInput ? "" : "err");
      return;
    }
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > maxId) {
      LP.setStatus(statusEl, `Token ID must be a whole number from 1 to ${fmtInt(maxId)}.`, "err");
      return;
    }

    const tokenId = Number(raw);
    const built = buildTokenMetadata(ui.validation.config, ui.shuffle, tokenId);
    ui.selectedToken = tokenId;
    renderSelectedTokenJson();

    const rows = [
      ["Token", `#${built.tokenId}`],
      ["Token name", built.meta.name],
      ["Rarity tier", built.tier.name],
      ["Tier supply", `${fmtInt(built.tier.count)} of ${fmtInt(maxId)} · ${built.share}`],
      ["Image URI", built.tier.image || "(Not set yet — add ipfs:// or https:// before export)"],
      ["Seed used", ui.shuffle.seed],
      ["Mapping fingerprint", ui.shuffle.fingerprint],
    ];
    resultEl.replaceChildren(...rows.flatMap(([k, val]) => [el("dt", { text: k }), el("dd", { text: val })]));
    resultEl.hidden = false;
    LP.setStatus(statusEl, `Token #${built.tokenId} → ${built.tier.name} (${built.share}).`, "ok");

    // Highlight matching card if visible on current preview page
    $("rPreviewGrid").querySelectorAll(".rarity-token-btn").forEach((btn) => {
      const on = Number(btn.dataset.tokenId) === tokenId;
      btn.classList.toggle("is-selected", on);
      btn.setAttribute("aria-pressed", String(on));
    });
  }

  async function recomputeNow() {
    const seq = ++ui.renderSeq;
    const v = validateConfig(ui.state);
    ui.validation = v;

    syncValidationMarkers(v);
    renderDistribution(v);
    syncFilterOptions(v);
    $("rLookupMax").textContent = fmtInt(Math.max(1, v.totalSupply));

    if (!v.canPreview) {
      ui.shuffle = null;
      $("rFingerprint").textContent = "—";
      renderPreviewGrid();
      renderSelectedTokenJson();
      $("rLookupResult").hidden = true;
      LP.setStatus($("rLookupStatus"), "");
      return;
    }

    try {
      const res = await shuffleTiers(v.config);
      if (seq !== ui.renderSeq) return;
      ui.shuffle = res;
      $("rFingerprint").textContent = res.fingerprint;
      if (ui.selectedToken > res.totalSupply) ui.selectedToken = 1;
      renderPreviewGrid();
      renderSelectedTokenJson();
      if (String($("rLookupToken").value || "").trim()) runLookup(true);
    } catch (err) {
      if (seq !== ui.renderSeq) return;
      ui.shuffle = null;
      $("rFingerprint").textContent = "—";
      LP.setStatus($("rPreviewStatus"), (err && err.message) || "Could not compute rarity shuffle.", "err");
    }
  }

  function scheduleRecompute() {
    $("rLaunch").hidden = true;
    ui.renderSeq++;
    ui.shuffle = null;
    LP.setStatus($("rExportStatus"), "");
    clearTimeout(ui.debounceTimer);
    ui.debounceTimer = setTimeout(recomputeNow, 120);
  }

  async function onExportZip() {
    const v = validateConfig(ui.state);
    ui.validation = v;
    syncValidationMarkers(v);

    // Highlight missing/invalid image URIs explicitly on export attempt
    const rows = $("rTierList").querySelectorAll("[data-tier-row]");
    rows.forEach((row, idx) => {
      const te = v.tierErrors[idx] || {};
      const imgEl = row.querySelector('input[data-field="image"]');
      const errList = row.querySelector('[data-role="tier-errors"]');
      if (imgEl && te.image) imgEl.classList.add("invalid");
      const allRowMsgs = [te.name, te.count, te.image].filter(Boolean);
      row.classList.toggle("has-error", allRowMsgs.length > 0);
      if (errList && allRowMsgs.length) {
        errList.hidden = false;
        errList.replaceChildren(...allRowMsgs.map((m) => el("li", { text: m })));
      }
    });

    if (!v.ok) {
      LP.setStatus($("rExportStatus"), v.errors[0] || "Fix the highlighted fields before exporting.", "err");
      return;
    }

    const btn = $("rExportZipBtn");
    btn.disabled = true;
    btn.classList.add("busy");
    LP.setStatus($("rExportStatus"), `Generating metadata/1..${fmtInt(v.totalSupply)}…`);
    try {
      const res = await shuffleTiers(v.config);
      ui.shuffle = res;
      $("rFingerprint").textContent = res.fingerprint;
      const files = generateMetadataFiles(v.config, res);
      const filename = `${LPT.slugifyName(v.config.name, "collection")}-rarity-metadata.zip`;
      LPT.downloadBlob(LPT.buildZip(files), filename);
      LP.setStatus(
        $("rExportStatus"),
        `Exported ${fmtInt(files.length)} extensionless files (metadata/1..${files.length}) to ${filename}. Seed: ${res.seed} · Fingerprint: ${res.fingerprint}`,
        "ok"
      );
    } catch (err) {
      LP.setStatus($("rExportStatus"), (err && err.message) || "Could not export metadata ZIP.", "err");
    } finally {
      btn.disabled = false;
      btn.classList.remove("busy");
    }
  }

  function initConfigControls() {
    $("rSaveLocalBtn").addEventListener("click", () => {
      const ok = saveConfigToStorage(ui.state);
      if (ok) {
        setConfigBadge("Saved in browser", "verified");
        LP.setStatus($("rConfigStatus"), "Configuration saved in this browser’s local storage.", "ok");
      } else {
        LP.setStatus($("rConfigStatus"), "Browser storage is unavailable; use Export config JSON instead.", "err");
      }
    });

    $("rExportConfigBtn").addEventListener("click", () => {
      const json = serializeConfig(ui.state);
      const filename = `${LPT.slugifyName(ui.state.name, "collection")}-rarity-config.json`;
      LPT.downloadBlob(new Blob([json], { type: "application/json" }), filename);
      LP.setStatus($("rConfigStatus"), `Exported ${filename}. Keep it with your seed to reproduce or share this mapping.`, "ok");
    });

    $("rImportConfigBtn").addEventListener("click", () => {
      $("rImportConfigInput").click();
    });

    $("rImportConfigInput").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      if (file.size > 200000) {
        LP.setStatus($("rConfigStatus"), "Config file is too large (200 KB max).", "err");
        return;
      }
      try {
        const text = await file.text();
        const parsed = parseConfigJson(text);
        if (!parsed.ok) {
          LP.setStatus($("rConfigStatus"), parsed.error, "err");
          return;
        }
        ui.state = parsed.state;
        ui.previewFilter = "all";
        ui.previewPage = 0;
        ui.selectedToken = 1;
        $("rLookupToken").value = "1";
        syncTopInputsFromState();
        renderTierList();
        await recomputeNow();
        setConfigBadge("Imported JSON", "verified");
        LP.setStatus($("rConfigStatus"), `Loaded ${parsed.state.tiers.length} tiers from ${file.name}.`, "ok");
      } catch (err) {
        LP.setStatus($("rConfigStatus"), (err && err.message) || "Could not read config file.", "err");
      }
    });

    $("rResetBtn").addEventListener("click", async () => {
      clearConfigStorage();
      ui.state = defaultConfig();
      ui.previewFilter = "all";
      ui.previewPage = 0;
      ui.selectedToken = 1;
      $("rLookupToken").value = "1";
      syncTopInputsFromState();
      renderTierList();
      await recomputeNow();
      setConfigBadge("Default preset", "");
      LP.setStatus($("rConfigStatus"), "Reset to default preset and cleared saved browser config.");
      LP.setStatus($("rExportStatus"), "");
    });
  }

  function init() {
    if (!$("panelRarity")) return;

    const saved = loadConfigFromStorage();
    if (saved) {
      ui.state = saved;
      setConfigBadge("Loaded saved", "verified");
    } else {
      ui.state = defaultConfig();
      setConfigBadge("Default preset", "");
    }

    syncTopInputsFromState();
    renderTierList();

    $("rName").addEventListener("input", () => {
      ui.state.name = $("rName").value;
      refreshNameHint();
      scheduleRecompute();
    });
    $("rDesc").addEventListener("input", () => {
      ui.state.description = $("rDesc").value;
      scheduleRecompute();
    });
    $("rSeed").addEventListener("input", () => {
      ui.state.seed = $("rSeed").value;
      scheduleRecompute();
    });
    $("rTraits").addEventListener("input", () => {
      ui.state.extraTraits = $("rTraits").value;
      scheduleRecompute();
    });
    $("rRandomSeed").addEventListener("click", () => {
      const s = LPT.randomSeed();
      ui.state.seed = s;
      $("rSeed").value = s;
      LP.setStatus($("rExportStatus"), "");
      recomputeNow();
    });
    $("rAddTierBtn").addEventListener("click", addTier);
    $("rExportZipBtn").addEventListener("click", onExportZip);

    let copyTimer = 0;
    $("rCopyFingerprint").addEventListener("click", async () => {
      const fp = $("rFingerprint").textContent.trim();
      if (!fp || fp === "—") return;
      if (await LP.copyText(fp)) {
        const b = $("rCopyFingerprint");
        b.textContent = "Copied";
        b.classList.add("is-copied");
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { b.textContent = "Copy"; b.classList.remove("is-copied"); }, 1600);
        LP.toast("Fingerprint copied.", "ok");
      }
    });

    $("rPreviewFilter").addEventListener("change", () => {
      ui.previewFilter = $("rPreviewFilter").value;
      ui.previewPage = 0;
      renderPreviewGrid();
    });
    $("rPreviewPrev").addEventListener("click", () => {
      if (ui.previewPage > 0) { ui.previewPage--; renderPreviewGrid(); }
    });
    $("rPreviewNext").addEventListener("click", () => {
      ui.previewPage++;
      renderPreviewGrid();
    });

    $("rLookupBtn").addEventListener("click", () => runLookup(false));
    $("rLookupToken").addEventListener("input", () => {
      clearTimeout(ui.lookupTimer);
      ui.lookupTimer = setTimeout(() => runLookup(true), 200);
    });
    $("rLookupToken").addEventListener("keydown", (e) => {
      if (e.key === "Enter") { clearTimeout(ui.lookupTimer); runLookup(false); }
    });

    initConfigControls();
    recomputeNow();
  }

  window.LPRarity = Object.freeze({
    DOMAIN,
    MIN_TIERS,
    MAX_TIERS,
    MAX_SUPPLY,
    CONFIG_VERSION,
    STORAGE_KEY,
    defaultConfig,
    formatShare,
    validateConfig,
    shuffleTiers,
    buildTokenMetadata,
    generateMetadataFiles,
    serializeConfig,
    parseConfigJson,
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
