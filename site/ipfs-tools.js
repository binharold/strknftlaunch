/* StarkQuanta — Client-side IPFS upload (Pinata), offline PKZIP metadata builder,
 * and live metadata / reveal verifier. Zero dependencies, strict CSP safe, no innerHTML. */
(() => {
  "use strict";
  const LP = window.LP;
  const { el } = LP;

  const PINATA_URL = "https://api.pinata.cloud/pinning/pinFileToIPFS";
  const SESSION_KEY = "lppinata";

  // ------------------------------------------------------------------
  // CRC-32 + Pure Vanilla PKZIP Builder (Store / method 0, UTF-8)
  // ------------------------------------------------------------------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function dosTimeDate(d = new Date()) {
    const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
    const yr = Math.max(0, d.getFullYear() - 1980) & 0x7f;
    const date = (yr << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
    return { time, date };
  }

  /**
   * files: [{ name: "metadata/1", data: Uint8Array }] -> Blob("application/zip").
   * A large file can be given as { name, blob, crc, size } instead (CRC-32 and byte length
   * computed beforehand): the Blob is placed in the ZIP without being copied into memory.
   * No ZIP64: at most 65,535 files and 4 GB in total.
   */
  function buildZip(files) {
    const enc = new TextEncoder();
    const { time, date } = dosTimeDate();
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    if (files.length > 0xffff) throw new Error("Too many files for one ZIP (65,535 max).");

    for (const f of files) {
      const nameBytes = enc.encode(String(f.name || ""));
      const isBlob = typeof Blob !== "undefined" && f.blob instanceof Blob;
      const data = isBlob ? f.blob : (f.data instanceof Uint8Array ? f.data : enc.encode(String(f.data || "")));
      const crc = isBlob ? f.crc >>> 0 : crc32(data);
      const size = isBlob ? f.size : data.length;
      if (isBlob && (!Number.isInteger(size) || size !== f.blob.size)) throw new Error("ZIP entry size mismatch for " + f.name);
      if (offset + 30 + nameBytes.length + size > 0xfffffffe) throw new Error("This ZIP would be larger than 4 GB. Use a smaller image size or WebP.");

      // Local file header (30 bytes + nameBytes)
      const lh = new ArrayBuffer(30);
      const lv = new DataView(lh);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);      // version needed
      lv.setUint16(6, 0x0800, true);  // UTF-8 filename flag
      lv.setUint16(8, 0, true);       // compression: 0 (store)
      lv.setUint16(10, time, true);
      lv.setUint16(12, date, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);

      localParts.push(new Uint8Array(lh), nameBytes, data);

      // Central directory header (46 bytes + nameBytes)
      const ch = new ArrayBuffer(46);
      const cv = new DataView(ch);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, time, true);
      cv.setUint16(14, date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);

      centralParts.push(new Uint8Array(ch), nameBytes);
      offset += 30 + nameBytes.length + size;
    }

    let cdSize = 0;
    for (const p of centralParts) cdSize += p.length;

    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], { type: "application/zip" });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  // ------------------------------------------------------------------
  // Extensionless Metadata Generator (1, 2, 3...)
  // ------------------------------------------------------------------
  function parseAttributesText(str) {
    return String(str || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 40)
      .map((line) => {
        const idx = line.indexOf(":");
        if (idx === -1) return null;
        const trait_type = line.slice(0, idx).trim();
        const value = line.slice(idx + 1).trim();
        return trait_type && value ? { trait_type, value } : null;
      })
      .filter(Boolean);
  }

  function generateMetadataFiles(opts) {
    const enc = new TextEncoder();
    const name = String(opts.name || "Untitled").trim() || "Untitled";
    const description = String(opts.description || "").trim();
    const supply = Math.max(1, Math.min(10000, Math.floor(Number(opts.supply) || 1)));
    const imageMode = opts.imageMode === "single" ? "single" : "folder";
    const rawBase = String(opts.imagesBaseUri || "").trim();
    const imagesBase = rawBase && !rawBase.endsWith("/") ? rawBase + "/" : rawBase;
    const ext = String(opts.imageExt || "png").replace(/^\./, "").trim();
    const singleImage = String(opts.singleImageUri || "").trim();
    const attrs = Array.isArray(opts.attributes) ? opts.attributes : parseAttributesText(opts.attributes);

    const out = [];
    for (let i = 1; i <= supply; i++) {
      const image = imageMode === "single"
        ? singleImage
        : imagesBase + i + (ext ? "." + ext : "");
      const meta = { name: `${name} #${i}` };
      if (description) meta.description = description;
      if (image) meta.image = image;
      if (attrs.length) meta.attributes = attrs;
      const jsonString = JSON.stringify(meta, null, 2);
      out.push({ name: `metadata/${i}`, rawName: String(i), jsonString, data: enc.encode(jsonString) });
    }
    return out;
  }

  const PQ_GENESIS_TIERS = Object.freeze([
    Object.freeze({ tier: "Common", name: "ML-DSA-44", slug: "ml-dsa-44", count: 1333, share: "40%", nist: "FIPS 204", level: "NIST Level 2 (128-bit)", family: "Module-Lattice" }),
    Object.freeze({ tier: "Uncommon", name: "Falcon-512", slug: "falcon-512", count: 900, share: "27%", nist: "FN-DSA", level: "NIST Level 1 (128-bit)", family: "NTRU Lattice" }),
    Object.freeze({ tier: "Rare", name: "SLH-DSA-128s", slug: "slh-dsa-128s", count: 600, share: "18%", nist: "FIPS 205", level: "NIST Level 1 (Hash)", family: "Stateless Hash" }),
    Object.freeze({ tier: "Epic", name: "ML-DSA-87", slug: "ml-dsa-87", count: 367, share: "11%", nist: "FIPS 204", level: "NIST Level 5 (256-bit)", family: "Module-Lattice" }),
    Object.freeze({ tier: "Mythic", name: "Falcon-1024", slug: "falcon-1024", count: 133, share: "4%", nist: "FN-DSA", level: "NIST Level 5 (256-bit)", family: "NTRU Lattice" }),
  ]);

  const GENESIS_SUPPLY = 3333;

  // ------------------------------------------------------------------
  // Provably fair Genesis shuffle (deterministic, seeded)
  //
  // Anyone can recompute the result from the public seed:
  //   key      = SHA-256( UTF-8("starkquanta-genesis-v1:" + seed) )
  //   block[n] = SHA-256( key || uint32_be(n) ),  n = 0, 1, 2, …
  //   Each 32-byte block yields eight big-endian uint32 draws, used in order.
  //   randomInt(m): draw x until x < floor(2^32 / m) * m, return x mod m (no modulo bias).
  //   deck = 1,333 × ML-DSA-44, 900 × Falcon-512, 600 × SLH-DSA-128s, 367 × ML-DSA-87, 133 × Falcon-1024
  //   Fisher–Yates: for i = 3332 down to 1: j = randomInt(i + 1); swap deck[i], deck[j]
  //   Token #t gets deck[t − 1].
  // A Starknet block hash (0x…) is normalized to lowercase 0x + 64 hex digits first, so
  // "0x0ABC" and "0xabc" give the same result. Any other seed text is used as typed (trimmed).
  // ------------------------------------------------------------------
  const SEED_DOMAIN = "starkquanta-genesis-v1:";

  function normalizeSeed(input, {
    emptyError = "Enter a seed.",
    hexError = "A hex seed is 0x followed by up to 64 hex digits.",
  } = {}) {
    const s = String(input == null ? "" : input).trim();
    if (!s) return { ok: false, empty: true, error: emptyError };
    if (/^0x/i.test(s)) {
      const h = s.slice(2).toLowerCase().replace(/^0+(?=.)/, "");
      if (!/^[0-9a-f]{1,64}$/.test(h)) return { ok: false, error: hexError };
      return { ok: true, seed: "0x" + h.padStart(64, "0"), kind: "block-hash" };
    }
    if (s.length > 200) return { ok: false, error: "Seed text is too long (200 characters max)." };
    return { ok: true, seed: s, kind: "text" };
  }

  function normalizeGenesisSeed(input) {
    return normalizeSeed(input, {
      emptyError: "Enter the announced Starknet block hash.",
      hexError: "A block hash is 0x followed by up to 64 hex digits.",
    });
  }

  function randomSeed() {
    const b = new Uint8Array(32);
    crypto.getRandomValues(b);
    return "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }

  function randomGenesisSeed() {
    return randomSeed();
  }

  async function sha256(bytes) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  }

  async function sha256Hex(input) {
    const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input || ""));
    const digest = await sha256(bytes);
    return "0x" + Array.from(digest, (x) => x.toString(16).padStart(2, "0")).join("");
  }

  /** Deterministic uint32 stream: SHA-256 in counter mode over the domain-separated seed key. */
  async function seededRng(seed, domain = SEED_DOMAIN) {
    const key = await sha256(new TextEncoder().encode(String(domain) + seed));
    const input = new Uint8Array(key.length + 4);
    input.set(key, 0);
    const view = new DataView(input.buffer);
    let counter = 0;
    let block = null;
    let pos = 8;
    const next32 = async () => {
      if (pos >= 8) {
        if (counter > 0xffffffff) throw new Error("Seed stream exhausted.");
        view.setUint32(key.length, counter++, false);
        const out = await sha256(input);
        block = new DataView(out.buffer);
        pos = 0;
      }
      return block.getUint32(4 * pos++, false);
    };
    return async (maxExclusive) => {
      const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
      for (;;) {
        const x = await next32();
        if (x < limit) return x % maxExclusive;
      }
    };
  }

  /** Deterministic Fisher–Yates shuffle using SHA-256 CTR PRNG. Returns a new shuffled array. */
  async function shuffleDeck(items, seed, domain = SEED_DOMAIN) {
    const deck = items.slice();
    if (deck.length <= 1) return deck;
    const randomInt = await seededRng(seed, domain);
    for (let i = deck.length - 1; i > 0; i--) {
      const j = await randomInt(i + 1);
      const tmp = deck[i];
      deck[i] = deck[j];
      deck[j] = tmp;
    }
    return deck;
  }

  /** Validates an ipfs:// or https:// image URI (no network call, strict scheme allowlist). */
  function validateImageUri(uri) {
    const u = String(uri == null ? "" : uri).trim();
    if (!u) return { ok: false, empty: true, error: "Enter an ipfs:// or https:// image URI." };
    if (u.length > 1024) return { ok: false, error: "Image URI is too long (1,024 characters max)." };
    if (/\s/.test(u)) return { ok: false, error: "Image URI cannot contain spaces." };
    if (/^ipfs:\/\//i.test(u)) {
      const rest = u.slice(7);
      if (!rest || rest === "ipfs/" || rest.includes("..") || rest.includes("//")) {
        return { ok: false, error: "Enter a valid ipfs://<CID> or ipfs://<CID>/file.png URI." };
      }
      const normalized = "ipfs://" + rest;
      if (!/^ipfs:\/\/[A-Za-z0-9][A-Za-z0-9._~%\-\/]*$/.test(normalized)) {
        return { ok: false, error: "IPFS URI contains unsupported characters." };
      }
      return { ok: true, uri: normalized, scheme: "ipfs" };
    }
    if (/^https:\/\//i.test(u)) {
      const safe = LP.safeUrl(u);
      if (!safe) return { ok: false, error: "Enter a valid https:// URL without embedded credentials." };
      return { ok: true, uri: safe, scheme: "https" };
    }
    return { ok: false, error: "Image URI must start with ipfs:// or https://." };
  }

  function slugifyName(name, fallback = "collection") {
    return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || fallback;
  }

  const shuffleCache = new Map();

  /** Seeded Fisher–Yates over the 3,333 tier deck. Returns tiers in token order (index 0 = token #1). */
  async function genesisShuffle(seedInput) {
    const norm = normalizeGenesisSeed(seedInput);
    if (!norm.ok) throw new Error(norm.error);
    if (shuffleCache.has(norm.seed)) return shuffleCache.get(norm.seed);
    const ordered = [];
    for (const t of PQ_GENESIS_TIERS) {
      for (let k = 0; k < t.count; k++) ordered.push(t);
    }
    const deck = await shuffleDeck(ordered, norm.seed, SEED_DOMAIN);
    const fingerprint = await sha256Hex(deck.map((t) => t.slug).join("\n"));
    const result = Object.freeze({
      seed: norm.seed,
      kind: norm.kind,
      tiers: Object.freeze(deck),
      fingerprint,
    });
    if (shuffleCache.size > 8) shuffleCache.clear();
    shuffleCache.set(norm.seed, result);
    return result;
  }

  /** Tier of one token for a seed: { tokenId, tier, seed, fingerprint }. */
  async function genesisTierOf(seedInput, tokenId) {
    const id = Number(tokenId);
    if (!Number.isInteger(id) || id < 1 || id > GENESIS_SUPPLY) throw new Error(`Token ID must be a whole number from 1 to ${GENESIS_SUPPLY.toLocaleString("en-US")}.`);
    const s = await genesisShuffle(seedInput);
    return { tokenId: id, tier: s.tiers[id - 1], seed: s.seed, fingerprint: s.fingerprint };
  }

  function genesisImageBase(opts) {
    const rawBase = String(opts.imagesBaseUri || "").trim();
    const imagesBase = rawBase && !rawBase.endsWith("/") ? rawBase + "/" : rawBase;
    const ext = String(opts.imageExt === undefined ? "png" : opts.imageExt).replace(/^\./, "").trim();
    return { imagesBase, dotExt: ext ? "." + ext : "" };
  }

  /** The pre-reveal placeholder, as its own file. Upload it on its own, never next to metadata/. */
  function genesisUnrevealedFile(opts = {}) {
    const { imagesBase, dotExt } = genesisImageBase(opts);
    const unrev = {
      name: "StarkQuanta Genesis (Unrevealed)",
      description: "Sealed quantum superposition artifact awaiting reveal on Starknet.",
      image: `${imagesBase}unrevealed${dotExt}`,
    };
    const jsonString = JSON.stringify(unrev, null, 2);
    return { name: "unrevealed.json", rawName: "unrevealed.json", jsonString, data: new TextEncoder().encode(jsonString) };
  }

  function genesisEntryBuilder(opts) {
    const enc = new TextEncoder();
    const { imagesBase, dotExt } = genesisImageBase(opts);
    const description = String(opts.description || "").trim()
      || "StarkQuanta Genesis — 3,333 post-quantum cryptographic signature artifacts on Starknet.";
    const extraAttrs = Array.isArray(opts.attributes) ? opts.attributes : parseAttributesText(opts.attributes);

    return (i, t, isSample) => {
      const meta = {
        name: `${t.name} #${i}`,
        description,
        image: `${imagesBase}${t.slug}${dotExt}`,
        attributes: [
          { trait_type: "Scheme", value: t.name },
          { trait_type: "Rarity", value: t.tier },
          { trait_type: "Tier Supply", value: `${t.count} / 3333 (${t.share})` },
          { trait_type: "NIST Standard", value: t.nist },
          { trait_type: "Security Level", value: t.level },
          { trait_type: "Family", value: t.family },
          ...extraAttrs,
        ],
      };
      const jsonString = JSON.stringify(meta, null, 2);
      return {
        name: `metadata/${i}`,
        rawName: String(i),
        tier: t,
        jsonString,
        data: isSample ? new Uint8Array(0) : enc.encode(jsonString),
      };
    };
  }

  /** Sample token JSON for the live preview (no shuffle). */
  function genesisPreviewEntry(opts = {}) {
    return genesisEntryBuilder(opts)(1, PQ_GENESIS_TIERS[4], true);
  }

  /**
   * Reveal metadata for all 3,333 tokens: metadata/1 … metadata/3333 only.
   * The placeholder is deliberately NOT included (see genesisUnrevealedFile).
   * Returns { files, seed, kind, fingerprint }.
   */
  async function generateGenesisMetadataFiles(opts = {}) {
    const s = await genesisShuffle(opts.seed);
    const build = genesisEntryBuilder(opts);
    const files = s.tiers.map((t, idx) => build(idx + 1, t, false));
    return { files, seed: s.seed, kind: s.kind, fingerprint: s.fingerprint };
  }

  // ------------------------------------------------------------------
  // Client-Side Pinata IPFS Uploader (JWT kept only in sessionStorage)
  // ------------------------------------------------------------------
  function getPinataJwt() {
    try { return sessionStorage.getItem(SESSION_KEY) || ""; } catch (_) { return ""; }
  }

  function setPinataJwt(jwt) {
    const clean = String(jwt || "").trim();
    try {
      if (clean) sessionStorage.setItem(SESSION_KEY, clean);
      else sessionStorage.removeItem(SESSION_KEY);
    } catch (_) {}
    return clean;
  }

  async function pinFile(file, jwt, name) {
    const token = String(jwt || "").trim();
    if (!token) throw new Error("Enter your Pinata JWT first.");
    const fd = new FormData();
    fd.append("file", file, name || (file && file.name) || "asset");
    fd.append("pinataOptions", JSON.stringify({ cidVersion: 1 }));
    if (name) fd.append("pinataMetadata", JSON.stringify({ name }));

    const res = await fetch(PINATA_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: fd,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Pinata error (${res.status}): ${txt.slice(0, 120) || "Upload failed"}`);
    }
    const json = await res.json();
    if (!json || !json.IpfsHash) throw new Error("Invalid response from Pinata.");
    return "ipfs://" + json.IpfsHash;
  }

  async function pinDirectory(entries, jwt, folderName = "collection") {
    const token = String(jwt || "").trim();
    if (!token) throw new Error("Enter your Pinata JWT first.");
    if (!Array.isArray(entries) || !entries.length) throw new Error("No files selected.");
    const safeFolder = String(folderName || "collection").replace(/[^A-Za-z0-9_\-]/g, "_") || "collection";
    const fd = new FormData();
    for (const entry of entries) {
      const rel = String(entry.relPath || "").replace(/^\/+/, "");
      fd.append("file", entry.blob, `${safeFolder}/${rel}`);
    }
    fd.append("pinataOptions", JSON.stringify({ cidVersion: 1, wrapWithDirectory: false }));
    fd.append("pinataMetadata", JSON.stringify({ name: safeFolder }));

    const res = await fetch(PINATA_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: fd,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Pinata error (${res.status}): ${txt.slice(0, 120) || "Directory upload failed"}`);
    }
    const json = await res.json();
    if (!json || !json.IpfsHash) throw new Error("Invalid response from Pinata.");
    return `ipfs://${json.IpfsHash}/`;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ""));
      fr.onerror = () => reject(new Error("Could not read file."));
      fr.readAsDataURL(file);
    });
  }

  // ------------------------------------------------------------------
  // Live Metadata & Reveal Verifier (.json extension mistake detector)
  // ------------------------------------------------------------------
  async function freshFetchJson(uri) {
    const inline = LP.parseDataJson(uri);
    if (inline !== undefined) {
      return inline ? { ok: true, json: inline } : { ok: false, reason: "invalid-json" };
    }
    const candidates = LP.httpCandidates(uri, false);
    if (!candidates.length) return { ok: false, reason: "invalid-uri" };
    let sawHttpError = false;
    let sawBadJson = false;
    for (const url of candidates) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(url, { signal: ctrl.signal, credentials: "omit", referrerPolicy: "no-referrer" });
        if (!res.ok) { sawHttpError = true; continue; }
        const text = await res.text();
        if (text.length > 200000) { sawBadJson = true; continue; }
        const j = JSON.parse(text);
        if (j && typeof j === "object" && !Array.isArray(j)) return { ok: true, json: j, url };
        sawBadJson = true;
      } catch (_) {
        sawHttpError = true;
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: false, reason: sawBadJson && !sawHttpError ? "invalid-json" : "unreachable" };
  }

  async function inspectUri(uri, { folder = false, tokenId = 1 } = {}) {
    const rawUri = String(uri || "").trim();
    const id = Math.max(1, Math.floor(Number(tokenId) || 1));
    if (!rawUri) return { ok: false, reason: "empty", targetUri: "", hint: "Enter a metadata URI first." };
    if (folder && !rawUri.endsWith("/")) {
      return { ok: false, reason: "missing-slash", targetUri: rawUri, hint: 'Base URI must end with "/" so token ' + id + " resolves to " + rawUri + "/" + id + "." };
    }
    const targetUri = folder ? rawUri + id : rawUri;
    const primary = await freshFetchJson(targetUri);
    if (primary.ok) {
      const meta = LP.parseTokenMeta(primary.json);
      return { ok: true, targetUri, meta, raw: primary.json };
    }
    if (primary.reason === "invalid-uri") {
      return { ok: false, reason: "invalid-uri", targetUri, hint: "Use a valid ipfs://, ar://, https:// or data:application/json link." };
    }
    if (folder) {
      const jsonProbe = await freshFetchJson(targetUri + ".json");
      if (jsonProbe.ok) {
        return {
          ok: false,
          reason: "json-extension",
          targetUri,
          hint: `Found ${id}.json, but Starknet LaunchCollection reads ${targetUri} with NO .json extension. Rename files to 1, 2, 3… or generate a ready-to-upload folder in Creator Tools.`,
        };
      }
    }
    return {
      ok: false,
      reason: primary.reason,
      targetUri,
      hint: primary.reason === "invalid-json"
        ? `Fetched ${targetUri}, but it is not a valid JSON object.`
        : `Could not fetch metadata from ${targetUri}. Make sure the file is pinned and public on IPFS/HTTPS.`,
    };
  }

  function renderInspectBox(container, result) {
    if (!container) return;
    if (!result) { container.replaceChildren(); container.hidden = true; return; }
    container.hidden = false;

    if (!result.ok) {
      container.replaceChildren(
        el("div", { className: "verify-card is-error", role: "alert" },
          el("span", { className: "icon", text: "!" }),
          el("div", null,
            el("b", { text: result.reason === "json-extension" ? "Found .json extension mismatch" : "Metadata check failed" }),
            el("p", { className: "small", text: result.hint }),
            result.targetUri ? el("p", { className: "mono small muted break", text: "Checked: " + result.targetUri }) : null)));
      return;
    }

    const m = result.meta || { name: "", description: "", images: [], attrs: [] };
    const media = el("div", { className: "media verify-thumb" });
    const img = el("img", { alt: m.name || "NFT preview", decoding: "async" });
    media.appendChild(img);
    if (m.images.length) LP.setImage(img, m.images);
    else media.classList.add("broken");

    const info = el("div", { className: "verify-meta" },
      el("div", { className: "row-wrap" },
        el("span", { className: "chip chip-verified", text: "✓ Valid ERC-721 metadata" }),
        m.images.length ? el("span", { className: "chip", text: "Image linked" }) : el("span", { className: "chip chip-warn", text: "No image field" })),
      el("b", { text: m.name || "(No name field)" }),
      m.description ? el("p", { className: "small muted", text: m.description.slice(0, 180) }) : null,
      el("p", { className: "mono small muted break", text: "Resolved: " + result.targetUri }),
      m.attrs.length
        ? el("div", { className: "verify-traits" },
            ...m.attrs.slice(0, 6).map(([k, v]) => el("span", { className: "chip", text: `${k}: ${v}` })))
        : null);

    container.replaceChildren(el("div", { className: "verify-card is-ok" }, media, info));
  }

  window.LPTools = Object.freeze({
    buildZip,
    crc32,
    sha256,
    sha256Hex,
    downloadBlob,
    parseAttributesText,
    normalizeSeed,
    randomSeed,
    seededRng,
    shuffleDeck,
    validateImageUri,
    slugifyName,
    PQ_GENESIS_TIERS,
    GENESIS_SUPPLY,
    generateMetadataFiles,
    normalizeGenesisSeed,
    randomGenesisSeed,
    genesisShuffle,
    genesisTierOf,
    genesisPreviewEntry,
    genesisUnrevealedFile,
    generateGenesisMetadataFiles,
    getPinataJwt,
    setPinataJwt,
    pinFile,
    pinDirectory,
    readFileAsDataUrl,
    inspectUri,
    renderInspectBox,
  });
})();
