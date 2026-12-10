/* StarkQuanta Creator Studio: Generative Layer Builder.
 *
 * Turns a folder of trait layers (one subfolder per layer, one image per trait) into a
 * unique generative collection, entirely in the browser: seeded weighted picks, no two
 * tokens alike, canvas compositing, content-hashed image names and ERC-721 metadata with
 * attributes. Nothing leaves the browser until the creator uploads to their own Pinata.
 *
 * Folder rules (HashLips-compatible):
 *   <main folder>/<layer folder>/<Trait name>#<weight>.<png|webp|jpg|gif>
 *   - Layers are stacked in folder-name order (first = bottom); "1_Background" shows as "Background".
 *   - "#20" sets a rarity weight (no weight = 1, "#0" = never used).
 *   - A trait named "None" draws nothing and is left out of the metadata.
 *
 * Strict CSP safe: no inline scripts or styles, no innerHTML; previews are data: URLs. */
(() => {
  "use strict";
  const LP = window.LP;
  const LPT = window.LPTools;
  const { $, el } = LP;

  const DOMAIN = "starkquanta-generative-v1:";
  const MAX_ITEMS = 10000;
  const MAX_LAYERS = 40;
  const PREVIEW_COUNT = 12;
  const THUMB = 192;
  const IMAGE_RE = /\.(png|webp|jpe?g|gif)$/i;
  const BITMAP_BUDGET = 384 * 1024 * 1024; // decoded layer images kept in memory at once
  const PIPELINE = 4; // images being encoded in parallel
  const MAX_TOTAL_BYTES = 3.5 * 1024 ** 3; // one ZIP / one Pinata folder upload stays below 4 GB

  const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  const fmtInt = (n) => Number(n).toLocaleString("en-US");
  const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

  function fmtBytes(n) {
    if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + " GB";
    if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + " MB";
    return Math.max(1, Math.round(n / 1024)) + " KB";
  }

  // ------------------------------------------------------------------
  // 1. Reading the layers folder
  // ------------------------------------------------------------------

  /** "1_Background" -> "Background", "02 - Eyes" -> "Eyes", "3D Glasses" stays. */
  function layerDisplayName(folder) {
    const s = String(folder).replace(/^\d+\s*[._\-\s]\s*/, "").trim();
    return s || String(folder).trim();
  }

  /** "Blue Sky#20.png" -> { name: "Blue Sky", weight: 20 }; null when not an image. */
  function parseTraitFile(fileName) {
    const m = /^(.*)\.(png|webp|jpe?g|gif)$/i.exec(String(fileName));
    if (!m) return null;
    const w = /^(.*?)\s*#\s*(\d+(?:\.\d+)?)$/.exec(m[1]);
    const name = (w ? w[1] : m[1]).trim();
    const weight = w ? Number(w[2]) : 1;
    return { name: name || "Unnamed", weight: Number.isFinite(weight) ? weight : 1 };
  }

  /**
   * entries: [{ path: "Main/1_Background/Blue#20.png", file: Blob }]
   * -> { layers: [{ folder, name, traits: [{ name, weight, none, file, path }] }], warnings: [] }
   */
  function parseLayerEntries(entries) {
    const groups = new Map();
    let topLevel = 0;
    let ignored = 0;
    let noPaths = 0;
    for (const { path, file } of entries) {
      const parts = String(path || "").split("/").filter(Boolean);
      if (parts.length < 2) { noPaths++; continue; }
      if (parts.some((p) => p.startsWith(".") || p === "__MACOSX")) continue; // system files
      const fileName = parts[parts.length - 1];
      if (!IMAGE_RE.test(fileName)) { ignored++; continue; }
      if (parts.length < 3) { topLevel++; continue; }
      const folder = parts[1];
      if (!groups.has(folder)) groups.set(folder, []);
      groups.get(folder).push({ fileName, path: parts.slice(1).join("/"), file });
    }
    if (!groups.size) {
      if (noPaths) throw new Error("Your browser did not give folder paths. Use Chrome, Edge, Firefox or Safari on a computer and choose the main folder.");
      if (topLevel) throw new Error("These images are not in layer subfolders. Choose the main folder that contains one subfolder per layer (Background, Body, Eyes…).");
      throw new Error("No layer images found. Choose the main folder that contains one subfolder per layer, with PNG, WebP, JPG or GIF images inside.");
    }
    const warnings = [];
    const layers = [...groups.keys()].sort(natural).map((folder) => {
      const files = groups.get(folder).sort((a, b) => natural(a.fileName, b.fileName));
      const traits = files.map((f) => {
        const t = parseTraitFile(f.fileName);
        return { name: t.name, weight: t.weight, none: t.name.toLowerCase() === "none", file: f.file, path: f.path };
      });
      const seen = new Set();
      const dup = new Set();
      for (const t of traits) { const k = t.name.toLowerCase(); if (seen.has(k)) dup.add(t.name); seen.add(k); }
      if (dup.size) warnings.push(`Layer "${layerDisplayName(folder)}" has more than one trait named ${[...dup].map((d) => `"${d}"`).join(", ")}: their tokens would share the same trait value.`);
      return { folder, name: layerDisplayName(folder), traits };
    });
    if (layers.length > MAX_LAYERS) throw new Error(`Too many layers (${layers.length}). The maximum is ${MAX_LAYERS}.`);
    const names = new Map();
    for (const l of layers) { const k = l.name.toLowerCase(); names.set(k, (names.get(k) || 0) + 1); }
    for (const [k, n] of names) if (n > 1) warnings.push(`${n} layers are called "${layers.find((l) => l.name.toLowerCase() === k).name}": rename one folder so the traits stay distinguishable.`);
    if (topLevel) warnings.push(`${fmtInt(topLevel)} image${topLevel > 1 ? "s" : ""} directly in the main folder ${topLevel > 1 ? "were" : "was"} skipped: every image must sit in a layer subfolder.`);
    if (ignored) warnings.push(`${fmtInt(ignored)} file${ignored > 1 ? "s" : ""} that ${ignored > 1 ? "are" : "is"} not PNG, WebP, JPG or GIF ${ignored > 1 ? "were" : "was"} ignored.`);
    return { layers, warnings };
  }

  /** Throws a clear error for a layer with no usable trait; returns the number of unique combinations. */
  function maxCombinations(layers) {
    if (!layers.length) throw new Error("Add at least one layer.");
    let total = 1;
    for (const l of layers) {
      const usable = l.traits.filter((t) => t.weight > 0).length;
      if (!usable) throw new Error(`Layer "${l.name}" has no trait with a weight above 0.`);
      total *= usable;
    }
    return total;
  }

  // ------------------------------------------------------------------
  // 2. Seeded, weighted, unique combinations
  // ------------------------------------------------------------------

  function normalizeSeed(input) {
    return String(input == null ? "" : input).trim();
  }

  function randomSeed() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return hex(b);
  }

  /** sfc32 seeded from SHA-256(domain + seed): deterministic floats in [0, 1) in every browser. */
  async function makeRng(seed) {
    const h = await LPT.sha256(new TextEncoder().encode(DOMAIN + seed));
    const v = new DataView(h.buffer);
    let a = v.getUint32(0), b = v.getUint32(4), c = v.getUint32(8), d = v.getUint32(12);
    const next = () => {
      a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
      const t = (((a + b) | 0) + d) | 0;
      d = (d + 1) | 0;
      a = b ^ (b >>> 9);
      b = (c + (c << 3)) | 0;
      c = (c << 21) | (c >>> 11);
      c = (c + t) | 0;
      return (t >>> 0) / 4294967296;
    };
    for (let i = 0; i < 16; i++) next();
    return next;
  }

  /**
   * Plans `count` unique combinations. combos[i][l] is the trait index for layer l of token #i+1.
   * Token #n only depends on the seed and tokens before it, so a preview of the first tokens
   * always matches the full collection.
   */
  async function planCollection(layers, count, seedInput) {
    const seed = normalizeSeed(seedInput);
    if (!seed) throw new Error("Enter a seed.");
    const n = Number(count);
    if (!Number.isInteger(n) || n < 1 || n > MAX_ITEMS) throw new Error(`Number of NFTs must be a whole number from 1 to ${fmtInt(MAX_ITEMS)}.`);
    const max = maxCombinations(layers);
    if (n > max) throw new Error(`These layers allow only ${fmtInt(max)} unique combinations. Lower the number of NFTs or add traits.`);

    const rng = await makeRng(seed);
    const pickers = layers.map((l) => {
      const idx = [];
      const cum = [];
      let total = 0;
      l.traits.forEach((t, k) => { if (t.weight > 0) { total += t.weight; idx.push(k); cum.push(total); } });
      return () => {
        const r = rng() * total;
        for (let k = 0; k < cum.length; k++) if (r < cum[k]) return idx[k];
        return idx[idx.length - 1];
      };
    });

    const seen = new Set();
    const combos = [];
    const maxTries = 20000;
    for (let i = 0; i < n; i++) {
      let tries = 0;
      for (;;) {
        const combo = pickers.map((p) => p());
        const dna = combo.join(".");
        if (!seen.has(dna)) { seen.add(dna); combos.push(combo); break; }
        if (++tries >= maxTries) {
          throw new Error(`Only ${fmtInt(i)} unique combinations could be drawn with these weights. Lower the number of NFTs, add traits or raise the weights of rare traits.`);
        }
      }
    }
    const counts = layers.map((l) => l.traits.map(() => 0));
    for (const c of combos) c.forEach((k, l) => { counts[l][k]++; });
    return { seed, combos, counts, max };
  }

  /** ERC-721 attributes for one token ("None" traits left out). */
  function attributesOf(layers, combo) {
    const out = [];
    combo.forEach((k, l) => {
      const t = layers[l].traits[k];
      if (!t.none) out.push({ trait_type: layers[l].name, value: t.name });
    });
    return out;
  }

  // ------------------------------------------------------------------
  // 3. Rendering
  // ------------------------------------------------------------------

  async function decodeImage(blob) {
    try {
      return await createImageBitmap(blob);
    } catch (_) {
      // Fallback for browsers that cannot build a bitmap straight from a file (data: URLs are CSP-allowed).
      const url = await LPT.readFileAsDataUrl(blob);
      const img = new Image();
      img.decoding = "async";
      img.src = url;
      await img.decode();
      return img;
    }
  }

  /** Natural size of the first image of the first layer: the default output size. */
  async function measureFirst(layers) {
    for (const l of layers) {
      for (const t of l.traits) {
        try {
          const img = await decodeImage(t.file);
          const size = { width: img.width, height: img.height, source: t.path };
          if (img.close) img.close();
          if (size.width > 0 && size.height > 0) return size;
        } catch (_) { /* try the next file */ }
      }
    }
    throw new Error("None of the layer images could be read. Use PNG, WebP, JPG or GIF files.");
  }

  /** Canvas renderer at a fixed size, with a memory-capped cache of decoded layer images. */
  function createRenderer(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    const cache = new Map();
    const maxEntries = Math.max(8, Math.floor(BITMAP_BUDGET / (width * height * 4)));
    const stretched = new Set();

    async function bitmapOf(t) {
      if (cache.has(t)) {
        const b = cache.get(t);
        cache.delete(t);
        cache.set(t, b); // most recently used last
        return b;
      }
      let img;
      try {
        img = await decodeImage(t.file);
      } catch (_) {
        throw new Error(`Could not read "${t.path}". Re-export it as PNG and try again.`);
      }
      if (img.width !== width || img.height !== height) {
        if (img.width * height !== img.height * width) stretched.add(t.path);
        if (typeof createImageBitmap === "function") {
          try {
            const resized = await createImageBitmap(img, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
            if (img.close) img.close();
            img = resized;
          } catch (_) { /* drawImage scales it instead */ }
        }
      }
      cache.set(t, img);
      while (cache.size > maxEntries) {
        const [oldKey, oldImg] = cache.entries().next().value;
        cache.delete(oldKey);
        if (oldImg.close) oldImg.close();
      }
      return img;
    }

    async function draw(layers, combo) {
      ctx.clearRect(0, 0, width, height);
      for (let l = 0; l < layers.length; l++) {
        const t = layers[l].traits[combo[l]];
        if (t.none) continue;
        ctx.drawImage(await bitmapOf(t), 0, 0, width, height);
      }
      return canvas;
    }

    function dispose() {
      for (const img of cache.values()) if (img.close) img.close();
      cache.clear();
    }

    return { canvas, draw, dispose, stretched };
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The browser could not encode the image (out of memory?). Try a smaller image size."))), mime, quality);
    });
  }

  function thumbDataUrl(source) {
    const c = document.createElement("canvas");
    const ratio = source.height / source.width;
    c.width = THUMB;
    c.height = Math.max(1, Math.round(THUMB * ratio));
    c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  }

  let webpOk = null;
  async function supportsWebp() {
    if (webpOk !== null) return webpOk;
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 2;
      const b = await canvasToBlob(c, "image/webp", 0.9);
      webpOk = b.type === "image/webp";
    } catch (_) {
      webpOk = false;
    }
    return webpOk;
  }

  /**
   * Renders every planned token. Returns items in token order:
   * { tokenId, combo, attributes, file: "<sha256-16>.png", blob, crc, size }.
   */
  async function renderCollection({ layers, plan, width, height, format, onProgress, onThumb, shouldStop }) {
    const mime = format === "webp" ? "image/webp" : "image/png";
    const ext = format === "webp" ? ".webp" : ".png";
    const renderer = createRenderer(width, height);
    const items = new Array(plan.combos.length);
    const pending = new Set();
    let failure = null;
    let done = 0;
    let totalBytes = 0;

    async function finish(i, blob) {
      if (blob.type !== mime) throw new Error(`This browser cannot save ${format.toUpperCase()} images. Choose PNG.`);
      totalBytes += blob.size;
      if (totalBytes > MAX_TOTAL_BYTES) {
        throw new Error(`The images would be larger than 3.5 GB (too big for one ZIP or upload). Choose WebP or a smaller image size and generate again.`);
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const digest = await LPT.sha256(bytes);
      items[i] = {
        tokenId: i + 1,
        combo: plan.combos[i],
        attributes: attributesOf(layers, plan.combos[i]),
        file: hex(digest).slice(0, 16) + ext,
        blob,
        crc: LPT.crc32(bytes),
        size: bytes.length,
      };
      done++;
      if (onProgress) onProgress(done, plan.combos.length);
    }

    try {
      for (let i = 0; i < plan.combos.length; i++) {
        if (failure) throw failure;
        if (shouldStop && shouldStop()) return null;
        const canvas = await renderer.draw(layers, plan.combos[i]);
        if (onThumb && i < PREVIEW_COUNT) onThumb(i, thumbDataUrl(canvas), attributesOf(layers, plan.combos[i]));
        const p = canvasToBlob(canvas, mime, 0.92)
          .then((blob) => finish(i, blob))
          .catch((e) => { failure = failure || e; });
        pending.add(p);
        p.finally(() => pending.delete(p));
        if (pending.size >= PIPELINE) await Promise.race(pending);
      }
      await Promise.all(pending);
      if (failure) throw failure;
      if (shouldStop && shouldStop()) return null;
      return { items, stretched: [...renderer.stretched] };
    } finally {
      renderer.dispose();
    }
  }

  /** Thumbnails (data: URLs) of the first tokens, rendered small for speed. */
  async function renderThumbs(layers, plan, sourceSize, count = PREVIEW_COUNT) {
    const w = Math.min(THUMB, sourceSize.width);
    const h = Math.max(1, Math.round(w * sourceSize.height / sourceSize.width));
    const renderer = createRenderer(w, h);
    try {
      const out = [];
      for (let i = 0; i < Math.min(count, plan.combos.length); i++) {
        const canvas = await renderer.draw(layers, plan.combos[i]);
        out.push({ tokenId: i + 1, url: canvas.toDataURL("image/png"), attributes: attributesOf(layers, plan.combos[i]) });
      }
      return out;
    } finally {
      renderer.dispose();
    }
  }

  // ------------------------------------------------------------------
  // 4. Output: metadata, ZIPs, Pinata
  // ------------------------------------------------------------------

  /** Unique image files (identical images share one file). */
  function imageEntries(items) {
    const byName = new Map();
    for (const it of items) if (!byName.has(it.file)) byName.set(it.file, it);
    return [...byName.values()];
  }

  function tokenMetadata(item, { name, description, imagesBase }) {
    const meta = { name: `${name} #${item.tokenId}` };
    if (description) meta.description = description;
    meta.image = imagesBase + item.file;
    meta.attributes = item.attributes;
    return JSON.stringify(meta, null, 2);
  }

  function imagesZip(items) {
    return LPT.buildZip(imageEntries(items).map((it) => ({ name: "images/" + it.file, blob: it.blob, crc: it.crc, size: it.size })));
  }

  function metadataZip(items, opts) {
    return LPT.buildZip(items.map((it) => ({ name: "metadata/" + it.tokenId, data: tokenMetadata(it, opts) })));
  }

  function normalizeBaseUri(input) {
    let s = String(input || "").trim();
    if (!s) return { ok: false, error: "Enter the images folder link (ipfs://<CID>/)." };
    if (/^[A-Za-z0-9]{46,}$/.test(s)) s = "ipfs://" + s; // a bare CID
    if (!/^(ipfs:\/\/[A-Za-z0-9]{10,}(\/[^\s]*)?|https:\/\/[^\s]+)$/.test(s)) return { ok: false, error: "Use an ipfs://<CID>/ or https://…/ folder link." };
    if (!s.endsWith("/")) s += "/";
    return { ok: true, uri: s };
  }

  function rarityTable(layers, counts, total) {
    return layers.map((l, li) => ({
      layer: l.name,
      traits: l.traits
        .map((t, k) => ({ name: t.name, weight: t.weight, none: t.none, count: counts[li][k], pct: total ? (counts[li][k] / total) * 100 : 0 }))
        .filter((r) => r.weight > 0 || r.count > 0)
        .sort((a, b) => b.count - a.count || natural(a.name, b.name)),
    }));
  }

  // ------------------------------------------------------------------
  // 5. The Generative tab
  // ------------------------------------------------------------------

  const ui = {
    layers: [],
    warnings: [],
    size: null, // natural size of the first image
    plan: null,
    planKey: "",
    result: null, // { items, width, height, format, seed, key, totalBytes, stretched }
    imagesUri: "",
    metadataUri: "",
    busy: false,
    stop: false,
    quick: false, // the 60-second launch is running
  };

  const SIZE_STEPS = [4096, 2048, 1600, 1024, 800, 512, 256];

  function outputSize() {
    if (!ui.size) return null;
    const v = Number($("genSize").value) || 0;
    const w = v > 0 && v < ui.size.width ? v : ui.size.width;
    return { width: w, height: Math.max(1, Math.round(w * ui.size.height / ui.size.width)) };
  }

  function settingsKey() {
    const s = outputSize();
    return JSON.stringify({
      layers: ui.layers.map((l) => l.folder),
      count: $("genCount").value.trim(),
      seed: normalizeSeed($("genSeed").value),
      size: s ? [s.width, s.height] : null,
      format: $("genFormat").value,
    });
  }

  function setBusy(on, what) {
    ui.busy = on;
    $("genPreviewBtn").disabled = on;
    $("genBuildBtn").disabled = on;
    $("genFolder").disabled = on;
    $("genStopBtn").hidden = !(on && what === "build");
    for (const b of document.querySelectorAll("#genLayers button")) b.disabled = on;
    $("genBuildBtn").classList.toggle("busy", on && what === "build");
    $("genPreviewBtn").classList.toggle("busy", on && what === "preview");
  }

  function setProgress(done, total) {
    const box = $("genProgress");
    if (total == null) { box.hidden = true; return; }
    box.hidden = false;
    $("genProgressFill").style.width = (total ? Math.round((done / total) * 100) : 0) + "%";
  }

  function invalidateOutput(force) {
    if (!force && ui.result && ui.result.key === settingsKey()) return;
    ui.result = null;
    ui.imagesUri = "";
    ui.metadataUri = "";
    $("genOutput").hidden = true;
  }

  function renderLayerList() {
    const list = $("genLayers");
    list.replaceChildren(...ui.layers.map((l, i) => {
      const usable = l.traits.filter((t) => t.weight > 0).length;
      const up = el("button", { className: "btn btn-ghost btn-sm", type: "button", text: "↑", "aria-label": `Move ${l.name} back (drawn earlier)`, disabled: i === 0 || ui.busy, on: { click: () => moveLayer(i, -1) } });
      const down = el("button", { className: "btn btn-ghost btn-sm", type: "button", text: "↓", "aria-label": `Move ${l.name} forward (drawn later)`, disabled: i === ui.layers.length - 1 || ui.busy, on: { click: () => moveLayer(i, 1) } });
      return el("li", { className: "gen-layer", dataset: { layer: l.name } },
        el("span", { className: "gen-layer-pos mono", text: String(i + 1) }),
        el("div", { className: "gen-layer-info" },
          el("b", { text: l.name }),
          el("span", { className: "small muted", text: `${usable} trait${usable === 1 ? "" : "s"}${usable !== l.traits.length ? ` (${l.traits.length - usable} off)` : ""} · ${l.folder}/` })),
        el("div", { className: "row-wrap gen-layer-move" }, up, down));
    }));
    let max = 0;
    try { max = maxCombinations(ui.layers); } catch (e) { max = 0; }
    const traitCount = ui.layers.reduce((s, l) => s + l.traits.length, 0);
    const sz = ui.size ? ` · images ${ui.size.width}×${ui.size.height}` : "";
    $("genSummary").textContent = `${ui.layers.length} layer${ui.layers.length === 1 ? "" : "s"} · ${fmtInt(traitCount)} trait images · ${max ? fmtInt(max) : "0"} unique combinations${sz}`;
    $("genCountHint").textContent = `From 1 to ${fmtInt(Math.min(MAX_ITEMS, max || MAX_ITEMS))}${max && max < MAX_ITEMS ? " (all unique combinations of these layers)" : ""}.`;
    const warn = $("genWarnings");
    warn.replaceChildren(...ui.warnings.map((w) => el("li", { text: w })));
    warn.hidden = !ui.warnings.length;
  }

  function moveLayer(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= ui.layers.length || ui.busy) return;
    [ui.layers[i], ui.layers[j]] = [ui.layers[j], ui.layers[i]];
    ui.plan = null;
    renderLayerList();
    invalidateOutput();
    clearPreview("Layer order changed. Click Preview to see it.");
  }

  function fillSizeOptions() {
    const sel = $("genSize");
    const opts = [el("option", { value: "0", text: `Original (${ui.size.width} × ${ui.size.height})` })];
    for (const w of SIZE_STEPS) {
      if (w < ui.size.width) opts.push(el("option", { value: String(w), text: `${w} × ${Math.max(1, Math.round(w * ui.size.height / ui.size.width))}` }));
    }
    sel.replaceChildren(...opts);
    sel.value = "0";
  }

  function clearPreview(note) {
    $("genPreview").replaceChildren();
    $("genPreviewNote").textContent = note || "Choose a layers folder to see sample NFTs.";
    $("genPreviewNote").hidden = false;
    $("genRarityPanel").hidden = true;
  }

  function showThumb(i, url, attributes) {
    const grid = $("genPreview");
    const caption = attributes.map((a) => `${a.trait_type}: ${a.value}`).join("\n") || "No traits";
    const fig = el("figure", { className: "gen-thumb", title: caption },
      el("img", { src: url, alt: `Token #${i + 1}`, width: THUMB, height: THUMB }),
      el("figcaption", { className: "mono small", text: "#" + (i + 1) }));
    const existing = grid.children[i];
    if (existing) existing.replaceWith(fig);
    else grid.append(fig);
    $("genPreviewNote").hidden = true;
  }

  function showRarity(plan) {
    const total = plan.combos.length;
    const table = rarityTable(ui.layers, plan.counts, total);
    $("genRarity").replaceChildren(...table.map((layer) => el("div", { className: "gen-rarity-layer" },
      el("b", { text: layer.layer }),
      el("ul", { className: "gen-rarity-list" }, ...layer.traits.map((r) => {
        const bar = el("span");
        bar.style.width = Math.max(r.count ? 1 : 0, Math.round(r.pct * 10) / 10) + "%";
        return el("li", { dataset: { trait: r.name } },
          el("div", { className: "gen-rarity-row" },
            el("span", { text: r.none ? `${r.name} (no trait)` : r.name }),
            el("span", { className: "mono small muted", text: `${fmtInt(r.count)} · ${r.pct.toFixed(r.pct < 1 && r.pct > 0 ? 2 : 1)}%` })),
          el("div", { className: "rarity-bar gen-bar", "aria-hidden": "true" }, bar));
      })))));
    $("genRarityTitle").textContent = `Trait rarity in ${fmtInt(total)} NFTs`;
    $("genRarityPanel").hidden = false;
  }

  async function ensurePlan() {
    if (!ui.layers.length) throw new Error("Choose a layers folder first.");
    if (!normalizeSeed($("genSeed").value)) $("genSeed").value = randomSeed();
    const key = settingsKey();
    if (ui.plan && ui.planKey === key) return ui.plan;
    const count = Number(String($("genCount").value).replace(/[,_\s]/g, ""));
    ui.plan = await planCollection(ui.layers, count, $("genSeed").value);
    ui.planKey = key;
    return ui.plan;
  }

  async function onFolderChosen(fileList) {
    const files = [...(fileList || [])];
    ui.layers = [];
    ui.warnings = [];
    ui.size = null;
    ui.plan = null;
    invalidateOutput(true);
    clearPreview();
    $("genLayersBox").hidden = true;
    if (!files.length) { $("genFolderName").textContent = "Choose the main folder: one subfolder per layer, one image per trait"; return; }
    const root = (files[0].webkitRelativePath || "").split("/")[0];
    $("genFolderName").textContent = root ? `${root}/ · ${fmtInt(files.length)} files` : `${fmtInt(files.length)} files`;
    try {
      const parsed = parseLayerEntries(files.map((f) => ({ path: f.webkitRelativePath || f.name, file: f })));
      setBusy(true, "read");
      LP.setStatus($("genStatus"), "Reading the layers…");
      ui.size = await measureFirst(parsed.layers);
      ui.layers = parsed.layers;
      ui.warnings = parsed.warnings;
      fillSizeOptions();
      $("genLayersBox").hidden = false;
      renderLayerList();
      if (!$("genName").value.trim() && root) $("genName").value = root.replace(/[_-]+/g, " ").trim().slice(0, 64);
      refreshNameHint();
      clearPreview("Click Preview to see sample NFTs.");
      const max = maxCombinations(ui.layers); // throws for a layer whose traits are all #0
      if (!$("genCount").value.trim() || Number($("genCount").value) > max) $("genCount").value = String(Math.min(max, 100));
      LP.setStatus($("genStatus"), `Found ${ui.layers.length} layer${ui.layers.length === 1 ? "" : "s"}. Check the drawing order, then Preview.`, "ok");
    } catch (e) {
      LP.setStatus($("genStatus"), e.message || "Could not read this folder.", "err");
    } finally {
      setBusy(false);
      if (ui.layers.length) renderLayerList();
    }
  }

  async function onPreview() {
    if (ui.busy) return;
    try {
      setBusy(true, "preview");
      LP.setStatus($("genStatus"), "Planning the collection…");
      const plan = await ensurePlan();
      clearPreview();
      const thumbs = await renderThumbs(ui.layers, plan, ui.size);
      thumbs.forEach((t, i) => showThumb(i, t.url, t.attributes));
      showRarity(plan);
      LP.setStatus($("genStatus"), `Preview of tokens #1–#${thumbs.length} of ${fmtInt(plan.combos.length)} (all unique). Seed: ${plan.seed}`, "ok");
    } catch (e) {
      LP.setStatus($("genStatus"), e.message || "Preview failed.", "err");
    } finally {
      setBusy(false);
      renderLayerList();
    }
  }

  /** Renders the whole collection. Resolves true when a result is ready. */
  async function onBuild() {
    if (ui.busy) return false;
    const started = Date.now();
    try {
      setBusy(true, "build");
      ui.stop = false;
      const plan = await ensurePlan();
      const { width, height } = outputSize();
      const format = $("genFormat").value === "webp" ? "webp" : "png";
      if (format === "webp" && !(await supportsWebp())) throw new Error("This browser cannot save WebP images. Choose PNG.");
      const key = settingsKey();
      clearPreview();
      showRarity(plan);
      setProgress(0, plan.combos.length);
      const total = plan.combos.length;
      let lastPaint = 0;
      const res = await renderCollection({
        layers: ui.layers, plan, width, height, format,
        shouldStop: () => ui.stop,
        onThumb: showThumb,
        onProgress: (done) => {
          const now = Date.now();
          if (done !== total && now - lastPaint < 150) return;
          lastPaint = now;
          setProgress(done, total);
          const left = done ? ((now - started) / done) * (total - done) : 0;
          const eta = done > 3 && left > 5000 ? ` · about ${left > 90000 ? Math.round(left / 60000) + " min" : Math.round(left / 1000) + " s"} left` : "";
          LP.setStatus($("genStatus"), `Rendering ${fmtInt(done)} / ${fmtInt(total)}${eta}`);
        },
      });
      if (!res) {
        setProgress(null);
        LP.setStatus($("genStatus"), "Stopped. Nothing was kept.", "");
        return false;
      }
      const totalBytes = imageEntries(res.items).reduce((s, it) => s + it.size, 0);
      setProgress(null);
      ui.result = { items: res.items, width, height, format, seed: plan.seed, key, totalBytes, stretched: res.stretched };
      ui.imagesUri = "";
      ui.metadataUri = "";
      showOutput();
      if ($("genOutput").getBoundingClientRect().top > window.innerHeight) $("genOutput").scrollIntoView({ behavior: "smooth", block: "start" });
      const secs = Math.max(1, Math.round((Date.now() - started) / 1000));
      LP.setStatus($("genStatus"), `Generated ${fmtInt(res.items.length)} unique NFTs in ${secs} s. Seed: ${plan.seed}`, "ok");
      return true;
    } catch (e) {
      setProgress(null);
      LP.setStatus($("genStatus"), e.message || "Generation failed.", "err");
      return false;
    } finally {
      setBusy(false);
      renderLayerList();
    }
  }

  function meta() {
    return {
      name: String($("genName").value || "").trim() || "Collection",
      description: String($("genDesc").value || "").trim(),
    };
  }

  function showOutput() {
    const r = ui.result;
    const files = imageEntries(r.items).length;
    const parts = [
      `${fmtInt(r.items.length)} NFTs`,
      `${r.width} × ${r.height} ${r.format.toUpperCase()}`,
      `${fmtInt(files)} image file${files === 1 ? "" : "s"}, ${fmtBytes(r.totalBytes)}`,
      `seed ${r.seed}`,
    ];
    $("genOutSummary").textContent = parts.join(" · ");
    const warn = [];
    if (r.stretched.length) warn.push(`${fmtInt(r.stretched.length)} layer image${r.stretched.length === 1 ? " has" : "s have"} a different shape and ${r.stretched.length === 1 ? "was" : "were"} stretched to ${r.width} × ${r.height} (e.g. ${r.stretched[0]}).`);
    if (r.totalBytes > 1.5 * 1024 ** 3) warn.push("This is a large upload. If the Pinata upload fails, download the images ZIP and upload the folder in the Pinata app instead.");
    $("genOutWarn").replaceChildren(...warn.map((w) => el("li", { text: w })));
    $("genOutWarn").hidden = !warn.length;
    $("genImagesUri").value = ui.imagesUri;
    $("genImagesStatus").replaceChildren();
    $("genMetaStatus").replaceChildren();
    $("genMetaResult").hidden = true;
    refreshLaunchLink();
    $("genOutput").hidden = false;
  }

  function refreshLaunchLink() {
    const r = ui.result;
    if (!r) return;
    const base = normalizeBaseUri($("genImagesUri").value);
    const m = meta();
    const q = new URLSearchParams({ name: m.name, supply: String(r.items.length) });
    if (m.description) q.set("desc", m.description);
    if (base.ok) q.set("image", base.uri + r.items[0].file);
    if (ui.metadataUri) q.set("base", ui.metadataUri);
    $("genLaunchLink").href = "create.html?" + q.toString();
    $("genLaunchHint").textContent = ui.metadataUri
      ? "Opens the launch form with the metadata link: the art is visible from the first mint."
      : "Opens the launch form in Hidden until reveal mode. After the mint ends, upload the metadata and use Reveal in My collections.";
  }

  function requireJwt(statusNode) {
    const jwt = LPT.getPinataJwt();
    if (!jwt) {
      // Same-tab link: the key lives in this tab's sessionStorage and the generated files stay in memory.
      LP.setStatus(statusNode, "Paste and save your Pinata JWT in the IPFS Upload tab first, then come back here: your generated collection stays in this tab. ", "err");
      statusNode.append(el("a", { href: "#upload", text: "Open IPFS Upload" }));
      return "";
    }
    return jwt;
  }

  function folderLabel(suffix) {
    return (meta().name.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "collection") + "-" + suffix;
  }

  async function withButton(btn, fn) {
    if (ui.busy) return;
    ui.busy = true;
    btn.disabled = true;
    btn.classList.add("busy");
    try { await fn(); } finally {
      btn.disabled = false;
      btn.classList.remove("busy");
      ui.busy = false;
    }
  }

  let imagesBaseOrFail = () => "";

  /** Pins every image to Pinata. Resolves true when ui.imagesUri is set. */
  async function uploadImages() {
    const r = ui.result;
    const st = $("genImagesStatus");
    const jwt = requireJwt(st);
    if (!r || !jwt) return false;
    const entries = imageEntries(r.items);
    LP.setStatus(st, `Uploading ${fmtInt(entries.length)} images (${fmtBytes(r.totalBytes)}) to Pinata… keep this tab open.`);
    try {
      const uri = await LPT.pinDirectory(entries.map((it) => ({ relPath: it.file, blob: it.blob })), jwt, folderLabel("images"));
      ui.imagesUri = uri;
      $("genImagesUri").value = uri;
      refreshLaunchLink();
      LP.setStatus(st, "Images pinned. Their file names are content hashes, so they reveal nothing about token order.", "ok");
      return true;
    } catch (e) {
      LP.setStatus(st, (e.message || "Upload failed.") + " You can download the images ZIP and upload the folder in the Pinata app.", "err");
      return false;
    }
  }

  /** Pins the metadata folder (1, 2, 3… without extension). Resolves true when ui.metadataUri is set. */
  async function uploadMetadata() {
    const r = ui.result;
    const st = $("genMetaStatus");
    if (!r) return false;
    const imagesBase = imagesBaseOrFail();
    if (!imagesBase) return false;
    const jwt = requireJwt(st);
    if (!jwt) return false;
    LP.setStatus(st, `Uploading ${fmtInt(r.items.length)} metadata files to Pinata…`);
    try {
      const m = { ...meta(), imagesBase };
      const uri = await LPT.pinDirectory(r.items.map((it) => ({
        relPath: String(it.tokenId),
        blob: new Blob([tokenMetadata(it, m)], { type: "application/json" }),
      })), jwt, folderLabel("metadata"));
      ui.metadataUri = uri;
      $("genMetaCid").textContent = uri;
      $("genMetaResult").hidden = false;
      refreshLaunchLink();
      LP.setStatus(st, "Metadata pinned. Anyone with this link can now see every token's traits.", "ok");
      return true;
    } catch (e) {
      LP.setStatus(st, e.message || "Upload failed.", "err");
      return false;
    }
  }

  // ------------------------------------------------------------------
  // 60-second launch: generate → pin images → pin metadata → launch form
  // ------------------------------------------------------------------
  /** "Quantum Cats" -> "QC", "Superposed" -> "SUPER": a starting symbol the creator can change. */
  function suggestSymbol(name) {
    const words = String(name).toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "";
    const s = words.length > 1 ? words.map((w) => w[0]).join("") : words[0];
    return s.slice(0, 6);
  }

  function quickStep(step, state) {
    const li = document.querySelector(`#genQuickSteps li[data-step="${step}"]`);
    if (!li) return;
    li.classList.remove("is-active", "is-done", "is-error");
    if (state) li.classList.add("is-" + state);
  }

  async function onQuick() {
    if (ui.busy || ui.quick) return;
    const status = $("genQuickStatus");
    if (!ui.layers || !ui.layers.length) { LP.setStatus(status, "Choose a layers folder first (above).", "err"); return; }
    let jwt = LPT.getPinataJwt();
    if (!jwt && $("genQuickJwt").value.trim()) jwt = LPT.setPinataJwt($("genQuickJwt").value);
    if (!jwt) {
      $("genQuickJwtBox").hidden = false;
      $("genQuickJwt").focus();
      LP.setStatus(status, "Paste your Pinata JWT once: it uploads the files to IPFS from this browser and is kept only in this tab.", "err");
      return;
    }
    $("genQuickJwtBox").hidden = true;
    ui.quick = true;
    const btn = $("genQuickBtn");
    btn.disabled = true;
    btn.classList.add("busy");
    $("genQuickSteps").hidden = false;
    for (const st of ["gen", "img", "meta", "go"]) quickStep(st, "");
    LP.setStatus(status, "");
    const started = Date.now();
    const fail = (step, text) => { quickStep(step, "error"); LP.setStatus(status, text, "err"); };
    try {
      quickStep("gen", "active");
      if (!(ui.result && ui.result.key === settingsKey())) {
        if (!(await onBuild())) return fail("gen", "Generation did not finish. Fix the message above and try again.");
      }
      quickStep("gen", "done");
      quickStep("img", "active");
      ui.busy = true;
      if (!ui.imagesUri && !(await uploadImages())) return fail("img", "The image upload failed: see the message in the output panel.");
      quickStep("img", "done");
      quickStep("meta", "active");
      if (!ui.metadataUri && !(await uploadMetadata())) return fail("meta", "The metadata upload failed: see the message in the output panel.");
      quickStep("meta", "done");
      quickStep("go", "active");
      const secs = Math.max(1, Math.round((Date.now() - started) / 1000));
      LP.setStatus(status, `Ready in ${secs} s. Opening the launch form…`, "ok");
      const url = new URL($("genLaunchLink").href, location.href);
      const sym = suggestSymbol(meta().name);
      if (sym) url.searchParams.set("symbol", sym);
      url.searchParams.set("quick", "1");
      location.href = url.href;
    } finally {
      ui.busy = false;
      ui.quick = false;
      btn.disabled = false;
      btn.classList.remove("busy");
    }
  }

  function initOutput() {
    $("genImagesUploadBtn").addEventListener("click", () => withButton($("genImagesUploadBtn"), uploadImages));

    $("genImagesZipBtn").addEventListener("click", () => withButton($("genImagesZipBtn"), async () => {
      const r = ui.result;
      if (!r) return;
      try {
        LPT.downloadBlob(imagesZip(r.items), folderLabel("images") + ".zip");
        LP.setStatus($("genImagesStatus"), "Downloaded. Extract it, upload the images folder to IPFS, and paste its ipfs://<CID>/ link above.", "ok");
      } catch (e) {
        LP.setStatus($("genImagesStatus"), e.message || "Could not build the ZIP.", "err");
      }
    }));

    $("genImagesUri").addEventListener("input", () => {
      ui.imagesUri = "";
      ui.metadataUri = "";
      $("genMetaResult").hidden = true;
      refreshLaunchLink();
    });
    for (const id of ["genName", "genDesc"]) $(id).addEventListener("input", () => { if (ui.result) { ui.metadataUri = ""; $("genMetaResult").hidden = true; refreshLaunchLink(); } });

    imagesBaseOrFail = () => {
      const b = normalizeBaseUri($("genImagesUri").value);
      if (!b.ok) { LP.setStatus($("genMetaStatus"), b.error + " Upload the images first (step 1).", "err"); return ""; }
      $("genImagesUri").value = b.uri;
      return b.uri;
    };

    $("genMetaZipBtn").addEventListener("click", () => withButton($("genMetaZipBtn"), async () => {
      const r = ui.result;
      if (!r) return;
      const imagesBase = imagesBaseOrFail();
      if (!imagesBase) return;
      try {
        LPT.downloadBlob(metadataZip(r.items, { ...meta(), imagesBase }), folderLabel("metadata") + ".zip");
        LP.setStatus($("genMetaStatus"), `Downloaded metadata/1..${fmtInt(r.items.length)} (no .json extension). Keep it private until the mint ends if you launch hidden.`, "ok");
      } catch (e) {
        LP.setStatus($("genMetaStatus"), e.message || "Could not build the ZIP.", "err");
      }
    }));

    $("genMetaUploadBtn").addEventListener("click", () => withButton($("genMetaUploadBtn"), uploadMetadata));

    $("genCopyMeta").addEventListener("click", async () => {
      if (await LP.copyText($("genMetaCid").textContent.trim())) LP.toast("Copied to clipboard.", "ok");
    });
  }

  function refreshNameHint() {
    $("genNameHint").textContent = `Token 1 is named “${meta().name} #1”.`;
  }

  async function init() {
    if (!$("panelGen")) return;
    $("genName").addEventListener("input", refreshNameHint);
    $("genFolder").addEventListener("change", (e) => onFolderChosen(e.target.files));
    $("genPreviewBtn").addEventListener("click", onPreview);
    $("genBuildBtn").addEventListener("click", onBuild);
    $("genStopBtn").addEventListener("click", () => { ui.stop = true; LP.setStatus($("genStatus"), "Stopping…"); });
    $("genRandomSeed").addEventListener("click", () => { $("genSeed").value = randomSeed(); ui.plan = null; invalidateOutput(); });
    for (const id of ["genCount", "genSeed", "genSize", "genFormat"]) {
      $(id).addEventListener("input", () => { if (id === "genCount" || id === "genSeed") ui.plan = null; invalidateOutput(); });
      $(id).addEventListener("change", () => invalidateOutput());
    }
    initOutput();
    if ($("genQuickBtn")) {
      $("genQuickBtn").addEventListener("click", onQuick);
      if (!LPT.getPinataJwt()) $("genQuickJwtBox").hidden = false;
    }
    if (!(await supportsWebp())) {
      const opt = $("genFormat").querySelector('option[value="webp"]');
      if (opt) { opt.disabled = true; opt.textContent = "WebP (not supported in this browser)"; }
    }
  }

  window.LPGen = Object.freeze({
    MAX_ITEMS,
    layerDisplayName,
    parseTraitFile,
    parseLayerEntries,
    maxCombinations,
    planCollection,
    attributesOf,
    tokenMetadata,
    normalizeBaseUri,
    rarityTable,
    suggestSymbol,
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
