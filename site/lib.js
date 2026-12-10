/* StarkQuanta — shared core. Zero dependencies, vanilla JavaScript.
 *
 * Security rules followed everywhere on the site:
 *   - Never innerHTML: every on-chain / creator-supplied string goes through textContent.
 *   - Links: https:// only (validated with URL), opened with noopener noreferrer.
 *   - Images: ipfs:// / ar:// / https:// (and inline data:image) only.
 *   - The site only talks to collections that one of the configured factories lists
 *     (factory.is_collection: v2 and the legacy v1) and whose payment token is the configured STRK.
 *   - Approvals are always for the exact amount of one mint, never unlimited.
 * Wallets: Ready (Argent X), Braavos, Cartridge Controller and any wallet implementing the Starknet Wallet API.
 */
(() => {
  "use strict";

  const C = window.LPCONFIG || {};

  // ------------------------------------------------------------------
  // Constants
  // ------------------------------------------------------------------
  const CHAIN_IDS = { mainnet: "0x534e5f4d41494e", sepolia: "0x534e5f5345504f4c4941" };
  const NETWORK_NAMES = { mainnet: "Starknet Mainnet", sepolia: "Starknet Sepolia" };

  // starknet_keccak(entry point / event name), generated with starknet.js hash.getSelectorFromName
  // and re-checked by dev-tests/site-test.mjs.
  const SEL = {
    launch_info: "0x1e6b0c9ff639a97fe0ca65851f4be8d36692aa8590cccaf23cfa12d0651dca3",
    platform_info: "0x1ad586ff111e58ec80041c37d730df07a6fe40c8757dc9fbc6c601c5d0c1f07",
    collections_page: "0xf96a525022a8191d5b0af941cce57700a44999855129b0793ae6d6e3baba9e",
    collection_entry: "0x2a94beeb74a7feb5db545e9e77d70e3f18f13291840c1947d0b25a20db4d122",
    is_collection: "0x30d78f64340b6eb1f57dac034fb4fba910e3935537120e94082ed6d59be4671",
    creator_collection_count: "0x3659e3c4e192db34dacb895274e5c6f368f5aee9af40104099a085d0d54d9d6",
    creator_collection_at: "0x3689dcc00050c41d26913698a93eed705ffb6cbbcfd9d17cd7943e723ef8b65",
    name: "0x361458367e696363fbcc70777d07ebbd2394e89fd0adcaf147faccd1d294d60",
    symbol: "0x216b05c387bab9ac31918a3e61672f4618601f3c598a2f3f2710f37053e1ea4",
    contract_uri: "0x3c4bf0eca7feb04d15ce5df48f53a222054e5a04aff6d9e7b5c7e90debe1944",
    unrevealed_uri: "0x15231b4908aa6fa8b47ea5dc68fb0f82b76bf8f76152d8c204dd0877cb8eca5",
    base_uri: "0x18841ab9979379b712f05bf5316284ac48e388dba4038f832cb3c37f7aeeaf",
    minted_by: "0x1b3d1f3c72cd185a92290f16ee65b247b5add9a3e30562cbce9ab991d1f9907",
    balance_of: "0x35a73cd311a05d46deda634c5ee045db92f811b4e74bca4437fcb5302b7af33",
    owner_of: "0x3552df12bdc6089cf963c40c4cf56fbfd4bd14680c244d1c5494c2790f1ea5c",
    token_uri: "0x226ad7e84c1fe08eb4c525ed93cccadf9517670341304571e66f7c4f95cbe54",
    royalty_info: "0x345dd6e5cb47eaa078f32efd06c3f2987cf8f2a8bbe65ca28ecb93f30c247ae",
    CollectionCreated: "0xfca650bfd622aeae91aa1471499a054e4c7d3f0d75fbcb98bdb3bbb0358b0c",
    Minted: "0x10bf1371d2e8135b470f00faa9f2c8b17d141530da60511c52125e2228908e5",
    // Mint calls, as gas-free mints send them to the paymaster
    approve: "0x219209e083275171774dab1df80982e9df2096516f06319c5c6d71ae0a8480c",
    mint: "0x2f0b3c5710379609eb5495f1ecd348cb28167711b73609fe565a72734550354",
    // v2 collections only
    trust_info: "0x260468fd404bafd679c5561b18b3013de6038a885cdaf7a2fb5cf6aae806369",
    ReserveMinted: "0x1e5d831b963c788a9f06a4af9957f0e9fe03fb1f8543b487f9487917a86d65",
  };

  // Mirrors Limits in contracts/src/launch_collection.cairo
  const LIMITS = {
    maxPlatformFeeBps: 1000,
    maxRoyaltyBps: 1000,
    maxPerTx: 20,
    maxSupply: 100000,
    maxName: 64,
    maxSymbol: 16,
    maxUri: 1024,
    maxContractUri: 2048,
    // v2 only (LimitsV2 in contracts/src/launch_collection_v2.cairo)
    maxReserveBps: 1000,
    autoFreezeSeconds: 604800,
  };

  const MASK128 = (1n << 128n) - 1n;
  const MAX_U32 = 4294967295;
  const MAX_U64 = (1n << 64n) - 1n;

  // ------------------------------------------------------------------
  // Small helpers
  // ------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);

  /** el("a", { className: "x", href: "...", text: "..." }, child1, child2) — never innerHTML. */
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "text") node.textContent = String(v);
        else if (k === "className") node.className = v;
        else if (k === "dataset") Object.assign(node.dataset, v);
        else if (k === "on") for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
        else if (k in node && typeof node[k] !== "function" && k !== "href" && k !== "src") node[k] = v;
        else node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  function isAddress(a) {
    try {
      // Starknet contract addresses are non-zero and below 2^251.
      return typeof a === "string" && /^0x[0-9a-fA-F]{1,64}$/.test(a) && BigInt(a) !== 0n && BigInt(a) < 1n << 251n;
    } catch (_) {
      return false;
    }
  }
  const toHex = (n) => "0x" + BigInt(n).toString(16);
  const addr64 = (n) => "0x" + BigInt(n).toString(16).padStart(64, "0");
  const sameAddr = (a, b) => { try { return BigInt(a) === BigInt(b); } catch (_) { return false; } };
  const u256 = (low, high) => BigInt(low) + (BigInt(high) << 128n);
  const u256Calldata = (v) => [toHex(BigInt(v) & MASK128), toHex(BigInt(v) >> 128n)];
  const bool = (f) => BigInt(f) === 1n;
  const num = (f) => Number(BigInt(f));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const short = (a) => { const s = a ? addr64(a) : ""; return s ? s.slice(0, 6) + "…" + s.slice(-4) : ""; };
  const clip = (v, max) => String(v ?? "").slice(0, max);

  const network = C.network === "sepolia" ? "sepolia" : "mainnet";
  const decimals = Number.isInteger(C.tokenDecimals) ? C.tokenDecimals : 18;
  const symbol = typeof C.tokenSymbol === "string" ? clip(C.tokenSymbol, 12) : "STRK";
  // Two registries can be live at once: v2 (trust pack, where new collections launch)
  // and the original v1 factory, whose collections stay listed and mintable.
  const factoryV1 = isAddress(C.factoryAddress) ? addr64(C.factoryAddress) : "";
  const factoryV2 = isAddress(C.factoryV2Address) && !sameAddr(C.factoryV2Address, factoryV1) ? addr64(C.factoryV2Address) : "";
  /** Where new collections launch. */
  const factory = factoryV2 || factoryV1;
  /** Every registry the site trusts, newest first. */
  const factories = Object.freeze([factoryV2, factoryV1].filter(Boolean));
  /** 2 for the v2 factory, 1 for the legacy one, 0 for anything else. */
  function factoryVersion(a) {
    if (factoryV2 && sameAddr(a, factoryV2)) return 2;
    if (factoryV1 && sameAddr(a, factoryV1)) return 1;
    return 0;
  }
  const paymentToken = isAddress(C.paymentToken) ? addr64(C.paymentToken) : "";
  const platformName = typeof C.platformName === "string" && C.platformName.trim() ? clip(C.platformName.trim(), 40) : "StarkQuanta";

  /** "44.5" -> 44500000000000000000n. Throws on anything that is not a plain positive decimal. */
  function parseUnits(str, dec = decimals) {
    const s = String(str).trim();
    if (!/^\d{1,30}(\.\d+)?$/.test(s)) throw new Error("Enter a number like 44 or 12.5");
    const [i, f = ""] = s.split(".");
    if (f.length > dec) throw new Error(`At most ${dec} decimals`);
    return BigInt(i) * 10n ** BigInt(dec) + BigInt((f + "0".repeat(dec)).slice(0, dec) || "0");
  }
  function formatUnits(v, dec = decimals, maxFrac = 4) {
    const base = 10n ** BigInt(dec);
    const whole = v / base;
    const frac = (v % base).toString().padStart(dec, "0").slice(0, maxFrac).replace(/0+$/, "");
    return whole.toLocaleString("en-US") + (frac ? "." + frac : "");
  }
  const fmtToken = (v) => `${formatUnits(v)} ${symbol}`;

  // Site policy, not a contract rule: the lowest mint price the launch and creator forms
  // accept. Dust prices (1 wei) would be free mints in all but name, with a 0 platform fee.
  const MIN_PRICE_TEXT = "0.1";
  const MIN_PRICE = parseUnits(MIN_PRICE_TEXT);
  const fmtBps = (bps) => `${(Number(bps) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  // new URL().href adds a trailing "/" to a bare origin: strip it, or links become "voyager.online//contract/…" (404).
  const explorerBase = () => (safeUrl(C.explorer && C.explorer[network]) || (network === "sepolia" ? "https://sepolia.voyager.online" : "https://voyager.online")).replace(/\/+$/, "");
  const explorerTx = (h) => `${explorerBase()}/tx/${addr64(h)}`;
  const explorerContract = (a) => `${explorerBase()}/contract/${addr64(a)}`;

  /** Only absolute https:// URLs (validated). Everything else -> "". */
  function safeUrl(u) {
    if (typeof u !== "string" || !/^https:\/\//i.test(u.trim())) return "";
    try {
      const url = new URL(u.trim());
      return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
    } catch (_) {
      return "";
    }
  }

  function getParam(name) {
    try { return new URLSearchParams(location.search).get(name) || ""; } catch (_) { return ""; }
  }

  const utf8Len = (s) => new TextEncoder().encode(String(s)).length;

  // ------------------------------------------------------------------
  // RPC (read-only)
  // ------------------------------------------------------------------
  const rpcUrls = () => ((C.rpcUrls && C.rpcUrls[network]) || []).filter((u) => safeUrl(u));
  const BATCH_SIZE = 40;
  const BATCH_SKIP_MS = 10 * 60 * 1000;
  const HEDGE_MS = 1500;
  const batchBadUntil = new Map();
  let preferredBatchUrl = "";

  async function postJson(url, body, ms = 12000, extSignal = null) {
    const ctrl = new AbortController();
    const onExtAbort = () => ctrl.abort();
    if (extSignal) {
      if (extSignal.aborted) ctrl.abort();
      else extSignal.addEventListener("abort", onExtAbort, { once: true });
    }
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
        credentials: "omit",
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
      if (extSignal) extSignal.removeEventListener("abort", onExtAbort);
    }
  }

  async function rpc(method, params) {
    const urls = rpcUrls();
    let lastErr = new Error("No RPC endpoint configured");
    for (let i = 0; i < urls.length; i++) {
      try {
        const ms = i < urls.length - 1 ? 6000 : 12000;
        const json = await postJson(urls[i], { jsonrpc: "2.0", id: 1, method, params }, ms);
        if (json.error) {
          const e = new Error((json.error.data && JSON.stringify(json.error.data)) || json.error.message || "RPC error");
          e.rpcCode = json.error.code;
          throw e;
        }
        return json.result;
      } catch (e) {
        lastErr = e;
        if (typeof e.rpcCode === "number" && e.rpcCode > 0) throw e; // real contract/tx error: do not retry elsewhere
      }
    }
    throw lastErr;
  }

  const callReq = (to, selector, calldata = []) => ({
    request: { contract_address: to, entry_point_selector: selector, calldata },
    block_id: "latest",
  });
  const call = (to, selector, calldata = []) => rpc("starknet_call", callReq(to, selector, calldata));

  /** Many reads in JSON-RPC batches; falls back to single calls (6 in parallel). */
  async function rpcMany(method, paramsList) {
    const out = [];
    for (let i = 0; i < paramsList.length; i += BATCH_SIZE) {
      out.push(...(await rpcChunk(method, paramsList.slice(i, i + BATCH_SIZE))));
    }
    return out;
  }

  async function rpcSingleMany(method, list) {
    const out = new Array(list.length);
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const k = next++;
        try { out[k] = { result: await rpc(method, list[k]) }; } catch (e) { out[k] = { error: e }; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
    return out;
  }

  async function rpcBatchOne(url, method, list, ms, signal) {
    const res = await postJson(url, list.map((params, id) => ({ jsonrpc: "2.0", id, method, params })), ms, signal);
    if (!Array.isArray(res)) throw new Error("batch rejected");
    const out = new Array(list.length);
    for (const r of res) {
      if (r && Number.isInteger(r.id) && r.id >= 0 && r.id < list.length) {
        if (r.error && !(typeof r.error.code === "number" && r.error.code > 0)) {
          throw new Error(r.error.message || "batch node error");
        }
        out[r.id] = r.error ? { error: r.error } : { result: r.result };
      }
    }
    if (!out.every(Boolean)) throw new Error("incomplete batch");
    return out;
  }

  function raceBatch(candidates, method, list) {
    return new Promise((resolve) => {
      const ctrls = candidates.map(() => new AbortController());
      const timers = [];
      let started = 0;
      let settled = 0;
      let done = false;

      const finish = (res) => {
        if (done) return;
        done = true;
        timers.forEach(clearTimeout);
        ctrls.forEach((c) => { try { c.abort(); } catch (_) {} });
        resolve(res);
      };

      const launch = (idx) => {
        if (done || idx >= candidates.length || started > idx) return;
        started = idx + 1;
        const url = candidates[idx];
        const ms = idx < candidates.length - 1 ? 5000 : 10000;
        if (idx + 1 < candidates.length) {
          timers.push(setTimeout(() => launch(idx + 1), HEDGE_MS));
        }
        rpcBatchOne(url, method, list, ms, ctrls[idx].signal).then(
          (out) => {
            if (done) return;
            const now = Date.now();
            preferredBatchUrl = url;
            batchBadUntil.delete(url);
            for (let j = 0; j < idx; j++) batchBadUntil.set(candidates[j], now + BATCH_SKIP_MS);
            finish(out);
          },
          () => {
            if (done) return;
            batchBadUntil.set(url, Date.now() + BATCH_SKIP_MS);
            if (preferredBatchUrl === url) preferredBatchUrl = "";
            settled++;
            if (settled >= candidates.length) finish(null);
            else launch(idx + 1);
          },
        );
      };

      launch(0);
    });
  }

  async function rpcChunk(method, list) {
    if (!list.length) return [];
    if (list.length <= 6) return rpcSingleMany(method, list);
    const now = Date.now();
    const all = rpcUrls();
    const seen = new Set();
    const candidates = [];
    const pushIfOk = (u) => {
      if (!u || seen.has(u) || !all.includes(u)) return;
      seen.add(u);
      if ((batchBadUntil.get(u) || 0) <= now) candidates.push(u);
    };
    pushIfOk(preferredBatchUrl);
    for (const u of all) pushIfOk(u);
    if (candidates.length) {
      const res = await raceBatch(candidates, method, list);
      if (res) return res;
    }
    return rpcSingleMany(method, list);
  }

  // ------------------------------------------------------------------
  // Cairo encoding / decoding
  // ------------------------------------------------------------------
  /** String -> Cairo ByteArray calldata (31-byte words + pending word + pending length). */
  function encodeByteArray(str) {
    const bytes = new TextEncoder().encode(String(str));
    const hex = (b) => (b.length ? toHex("0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")) : "0x0");
    const full = Math.floor(bytes.length / 31);
    const out = [toHex(full)];
    for (let i = 0; i < full; i++) out.push(hex(bytes.subarray(i * 31, i * 31 + 31)));
    const rest = bytes.subarray(full * 31);
    out.push(hex(rest), toHex(rest.length));
    return out;
  }

  /** Cairo ByteArray at `offset` -> { value, next }. null for malformed data. */
  function decodeByteArrayAt(felts, offset = 0) {
    try {
      const n = num(felts[offset]);
      if (!Number.isInteger(n) || n < 0 || n > 80 || felts.length < offset + n + 3) return null;
      const bytes = [];
      const push = (word, len) => {
        let w = BigInt(word);
        const chunk = new Array(len);
        for (let k = len - 1; k >= 0; k--) { chunk[k] = Number(w & 0xffn); w >>= 8n; }
        bytes.push(...chunk);
      };
      for (let k = 0; k < n; k++) push(felts[offset + 1 + k], 31);
      const pendingLen = num(felts[offset + 2 + n]);
      if (pendingLen < 0 || pendingLen > 30) return null;
      push(felts[offset + 1 + n], pendingLen);
      return {
        value: new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes)),
        next: offset + n + 3,
      };
    } catch (_) {
      return null;
    }
  }
  const decodeByteArray = (felts) => { const r = decodeByteArrayAt(felts, 0); return r ? r.value : null; };

  function decodeLaunchInfo(r) {
    return {
      minted: u256(r[0], r[1]),
      supply: u256(r[2], r[3]),
      price: u256(r[4], r[5]),
      token: addr64(r[6]),
      saleActive: bool(r[7]),
      maxPerWallet: num(r[8]),
      revealed: bool(r[9]),
      mintStart: num(r[10]),
      now: num(r[11]),
      frozen: bool(r[12]),
      feeBps: num(r[13]),
      royaltyBps: num(r[14]),
      owner: addr64(r[15]),
      treasury: addr64(r[16]),
      factory: addr64(r[17]),
      fetchedAt: Date.now(),
    };
  }

  /** TrustInfo of a v2 collection: 10 felts (u256 = low, high). */
  function decodeTrustInfo(r) {
    return {
      version: num(r[0]),
      commitment: u256(r[1], r[2]),
      reserve: num(r[3]),
      reserveMinted: num(r[4]),
      publicMinted: u256(r[5], r[6]),
      revealedAt: num(r[7]),
      autoFreezeAt: num(r[8]),
      priceLocked: bool(r[9]),
    };
  }

  function decodePlatformInfo(r) {
    return {
      owner: addr64(r[0]),
      treasury: addr64(r[1]),
      feeBps: num(r[2]),
      maxFeeBps: num(r[3]),
      token: addr64(r[4]),
      classHash: toHex(r[5]),
      count: num(r[6]),
      paused: bool(r[7]),
    };
  }

  const ENTRY_LEN = 7;
  function decodeEntryAt(r, o = 0) {
    return {
      collection: addr64(r[o]),
      creator: addr64(r[o + 1]),
      index: num(r[o + 2]),
      createdAt: num(r[o + 3]),
      feeBps: num(r[o + 4]),
      verified: bool(r[o + 5]),
      hidden: bool(r[o + 6]),
    };
  }
  function decodeEntries(r) {
    const n = num(r[0]);
    const out = [];
    for (let k = 0; k < n && 1 + (k + 1) * ENTRY_LEN <= r.length; k++) out.push(decodeEntryAt(r, 1 + k * ENTRY_LEN));
    return out;
  }

  // ------------------------------------------------------------------
  // Factory + collection reads
  // ------------------------------------------------------------------
  /** platform_info of one registry (default: the one new collections launch on). */
  async function loadPlatform(f = factory) {
    if (!f) return null;
    return { ...decodePlatformInfo(await call(f, SEL.platform_info)), address: f, version: factoryVersion(f) };
  }

  /** platform_info of every registry, newest first. Throws if any of them cannot be read. */
  async function loadPlatforms() {
    return Promise.all(factories.map((f) => loadPlatform(f)));
  }

  const tagEntry = (e, f) => Object.assign(e, { factory: f, version: factoryVersion(f) });

  /** Registry rows [start, start + count) of factory `f`. */
  async function loadEntries(start, count, f = factory) {
    if (!f || count <= 0) return [];
    return decodeEntries(await call(f, SEL.collections_page, [toHex(start), toHex(count)])).map((e) => tagEntry(e, f));
  }

  /** Batch: launch_info + name + symbol + contract_uri for many collections. */
  async function loadCollections(addresses) {
    const reqs = [];
    for (const a of addresses) {
      reqs.push(callReq(a, SEL.launch_info), callReq(a, SEL.name), callReq(a, SEL.symbol), callReq(a, SEL.contract_uri));
    }
    const res = await rpcMany("starknet_call", reqs);
    return addresses.map((a, k) => {
      const [i, n, s, u] = res.slice(k * 4, k * 4 + 4);
      if (!i || !i.result) return null;
      try {
        return {
          address: a,
          info: decodeLaunchInfo(i.result),
          name: (n && n.result && decodeByteArray(n.result)) || "",
          symbol: (s && s.result && decodeByteArray(s.result)) || "",
          contractUri: (u && u.result && decodeByteArray(u.result)) || "",
        };
      } catch (_) {
        return null;
      }
    });
  }

  /** The gatekeeper: a collection is used only if one of the factories lists it and it pays in STRK. */
  async function verifyCollection(address) {
    if (!factories.length || !isAddress(address)) return { ok: false, reason: "invalid" };
    const res = await rpcMany("starknet_call", factories.map((f) => callReq(f, SEL.is_collection, [address])));
    if (res.some((r) => !r || !r.result || !r.result.length)) throw new Error("rpc");
    const k = res.findIndex((r) => bool(r.result[0]));
    if (k === -1) return { ok: false, reason: "unknown" };
    const f = factories[k];
    const entry = tagEntry(decodeEntryAt(await call(f, SEL.collection_entry, [address]), 0), f);
    return { ok: true, entry };
  }

  function tokenOk(info) {
    return !!info && !!paymentToken && sameAddr(info.token, paymentToken) && factoryVersion(info.factory) > 0;
  }

  /** True for a collection deployed by the v2 factory (locked reveal, reserve, price lock, auto-freeze). */
  const isV2 = (info) => !!info && factoryVersion(info.factory) === 2;

  /** trust_info() of a v2 collection; null when it cannot be read. */
  async function loadTrust(address) {
    try {
      const r = await call(address, SEL.trust_info);
      return r && r.length >= 10 ? decodeTrustInfo(r) : null;
    } catch (_) {
      return null;
    }
  }

  /** Plain-language [label, text] rows for a v2 collection's trust pack. */
  function trustRows(t, info) {
    if (!t) return [];
    const freeze = info && info.frozen ? "Frozen: token metadata can never change"
      : t.autoFreezeAt ? `Token metadata locks automatically on ${fmtDate(t.autoFreezeAt)}`
        : "Token metadata locks automatically 7 days after the reveal";
    return [
      ["Reveal", t.commitment
        ? "Locked at launch: only the metadata committed before the mint can be revealed"
        : "Not locked: the creator picks the metadata at reveal time"],
      ["Creator reserve", t.reserve
        ? `${t.reserveMinted} of ${t.reserve} used · free NFTs for the creator, declared at launch (max 10%)`
        : "None: the creator declared no reserve, so every NFT is a paid public mint"],
      ["Price lock", t.priceLocked
        ? "Active: public minting has started, so the price can only go down"
        : "Starts with the first public mint: the price can then only go down"],
      ["Auto-freeze", freeze],
    ];
  }

  /** sha256 of the UTF-8 bytes of `str`, as a BigInt: the v2 reveal commitment. */
  async function sha256Uint(str) {
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(str))));
    return BigInt("0x" + Array.from(d, (x) => x.toString(16).padStart(2, "0")).join(""));
  }

  // Chain clock: the contract returns the block timestamp, so countdowns do not
  // depend on the visitor's clock being right.
  function chainNow(info) {
    if (!info || !info.now) return Math.floor(Date.now() / 1000);
    return info.now + Math.floor((Date.now() - info.fetchedAt) / 1000);
  }

  /** "live" | "upcoming" | "paused" | "soldout" */
  function statusOf(info) {
    if (!info) return "unknown";
    if (info.minted >= info.supply) return "soldout";
    if (!info.saleActive) return "paused";
    if (chainNow(info) < info.mintStart) return "upcoming";
    return "live";
  }
  const STATUS_LABEL = { live: "Live", upcoming: "Upcoming", paused: "Paused", soldout: "Sold out", unknown: "—" };

  function fmtCountdown(sec) {
    sec = Math.max(0, Math.floor(sec));
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const pad = (x) => String(x).padStart(2, "0");
    return (d ? d + "d " : "") + `${pad(h)}:${pad(m)}:${pad(s)}`;
  }
  function fmtDate(sec) {
    if (!sec) return "—";
    try {
      return new Date(sec * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
    } catch (_) {
      return String(sec);
    }
  }

  // ------------------------------------------------------------------
  // Metadata (IPFS / https / inline data: JSON) — all treated as untrusted input
  // ------------------------------------------------------------------
  const DEFAULT_GATEWAYS = ["https://ipfs.filebase.io/ipfs/", "https://gateway.pinata.cloud/ipfs/", "https://ipfs.io/ipfs/", "https://dweb.link/ipfs/"];
  const gateways = (Array.isArray(C.ipfsGateways) ? C.ipfsGateways : DEFAULT_GATEWAYS)
    .filter((g) => safeUrl(g) && g.endsWith("/"));

  /** ipfs:// / ar:// / https:// -> https URLs to try. Everything else is rejected. */
  function httpCandidates(uri, allowDataImage) {
    const u = String(uri || "").trim();
    if (u.startsWith("ipfs://")) {
      const path = u.slice(7).replace(/^ipfs\//, "");
      if (!/^[A-Za-z0-9]{20,100}(\/[A-Za-z0-9._~%\-\/]*)?$/.test(path)) return [];
      return gateways.map((g) => g + path);
    }
    if (u.startsWith("ar://")) {
      const path = u.slice(5);
      return /^[A-Za-z0-9_\-]{20,100}(\/[A-Za-z0-9._~%\-\/]*)?$/.test(path) ? ["https://arweave.net/" + path] : [];
    }
    if (/^https:\/\//i.test(u)) {
      const s = safeUrl(u);
      return s ? [s] : [];
    }
    if (allowDataImage && /^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]/.test(u) && u.length < 500000) return [u];
    return [];
  }

  function base64ToUtf8(b64) {
    const bin = atob(b64.replace(/\s+/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  /** Object -> compact data: URI (stored on-chain by the create/manage pages). */
  const jsonDataUri = (obj) => "data:application/json;base64," + utf8ToBase64(JSON.stringify(obj));

  /** Inline data:application/json URI -> object (or null). */
  function parseDataJson(uri) {
    const u = String(uri || "");
    const m = /^data:application\/json(;charset=utf-8)?(;base64)?,/i.exec(u);
    if (!m) return undefined; // not a data URI
    try {
      const body = u.slice(m[0].length);
      const text = m[2] ? base64ToUtf8(body) : decodeURIComponent(body);
      if (text.length > 200000) return null;
      const j = JSON.parse(text);
      return j && typeof j === "object" && !Array.isArray(j) ? j : null;
    } catch (_) {
      return null;
    }
  }

  const jsonCache = new Map();
  /** Loads a metadata JSON from an inline data URI or ipfs/https (gateway fallback). */
  function fetchJson(uri) {
    const key = String(uri || "");
    if (jsonCache.has(key)) return jsonCache.get(key);
    const p = (async () => {
      const inline = parseDataJson(key);
      if (inline !== undefined) return inline;
      const urls = httpCandidates(key, false);
      for (let i = 0; i < urls.length; i++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), i < urls.length - 1 ? 8000 : 15000);
        try {
          const res = await fetch(urls[i], { signal: ctrl.signal, credentials: "omit", referrerPolicy: "no-referrer" });
          if (!res.ok) continue;
          const text = await res.text();
          if (text.length > 200000) continue;
          const j = JSON.parse(text);
          if (j && typeof j === "object" && !Array.isArray(j)) return j;
        } catch (_) {
          /* next gateway */
        } finally {
          clearTimeout(timer);
        }
      }
      return null;
    })();
    jsonCache.set(key, p);
    p.then((j) => { if (!j) setTimeout(() => jsonCache.delete(key), 30000); });
    return p;
  }

  /** Collection profile JSON -> safe, clipped fields. */
  function parseCollectionMeta(j) {
    if (!j) return null;
    const link = (v) => safeUrl(typeof v === "string" ? v : "");
    const handle = (v, base) => {
      const s = typeof v === "string" ? v.trim() : "";
      if (/^@?[A-Za-z0-9_]{1,30}$/.test(s)) return base + s.replace(/^@/, "");
      return link(s);
    };
    return {
      description: clip(j.description, 1200),
      images: httpCandidates(j.image, true),
      banner: httpCandidates(j.banner_image || j.banner, true),
      website: link(j.external_link || j.website),
      x: handle(j.x || j.twitter, "https://x.com/"),
      discord: link(j.discord),
      raw: j,
    };
  }

  /** Token metadata JSON -> safe, clipped fields. */
  function parseTokenMeta(j) {
    if (!j) return null;
    const attrs = Array.isArray(j.attributes)
      ? j.attributes.slice(0, 40)
        .filter((a) => a && typeof a === "object")
        .map((a) => [clip(a.trait_type, 60), clip(a.value, 120)])
      : [];
    return {
      name: clip(j.name, 120),
      description: clip(j.description, 1000),
      images: httpCandidates(j.image, true),
      attrs,
    };
  }

  /** Tries each candidate URL in turn; marks the wrapper .loaded / .broken. */
  function setImage(img, candidates) {
    const list = (candidates || []).slice();
    const wrap = img.closest(".media");
    img.referrerPolicy = "no-referrer";
    img.onerror = () => {
      if (list.length) img.src = list.shift();
      else { img.onerror = null; img.removeAttribute("src"); if (wrap) wrap.classList.add("broken"); }
    };
    img.onload = () => { if (wrap) { wrap.classList.add("loaded"); wrap.classList.remove("broken"); } };
    if (list.length) img.src = list.shift();
    else img.onerror();
  }

  /** Deterministic gradient placeholder for collections without an image. */
  function monogram(wrap, name, address) {
    let h = 0;
    for (const ch of String(address || name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    wrap.classList.add("hue-" + (h % 6));
    const letters = String(name || "?").trim().slice(0, 2).toUpperCase() || "?";
    wrap.dataset.mono = letters;
  }

  // ------------------------------------------------------------------
  // Wallet
  // ------------------------------------------------------------------
  const wallet = {
    wallets: [],
    wallet: null,
    account: "",
    chainOk: true,
    listeners: new Set(),
  };
  const notify = () => { for (const fn of wallet.listeners) { try { fn(wallet); } catch (e) { console.error(e); } } };
  const onWallet = (fn) => { wallet.listeners.add(fn); };

  function scanWallets() {
    const found = new Map();
    for (const key of Object.getOwnPropertyNames(window)) {
      if (!key.startsWith("starknet")) continue;
      let w;
      try { w = window[key]; } catch (_) { continue; }
      if (w && typeof w === "object" && typeof w.request === "function" &&
          typeof w.id === "string" && typeof w.name === "string" && !found.has(w.id)) {
        found.set(w.id, w);
      }
    }
    return [...found.values()];
  }

  function walletIcon(w) {
    const icon = typeof w.icon === "string" ? w.icon : (w.icon && (w.icon.dark || w.icon.light)) || "";
    return /^data:image\/(svg\+xml|png|jpeg|webp)/.test(icon) ? icon : "";
  }

  const CARTRIDGE_BUNDLE = "./vendor/cartridge-0.14.2.js";
  let cartridgePromise = null;
  async function loadCartridge() {
    if (window.starknet_controller) return window.starknet_controller;
    if (!cartridgePromise) {
      const url = new URL(CARTRIDGE_BUNDLE, location.href).href;
      cartridgePromise = import(url).then((mod) => {
        const create = mod.createController || mod.default;
        return create({
          defaultChainId: CHAIN_IDS[network],
          lazyload: true,
          errorDisplayMode: "modal",
        });
      }).catch((err) => {
        cartridgePromise = null;
        throw err;
      });
    }
    return cartridgePromise;
  }

  let walletDialog = null;
  function ensureWalletDialog() {
    if (walletDialog) return walletDialog;
    const list = el("div", { className: "wallet-list", id: "walletList" });
    const mobile = el("a", { className: "btn btn-ghost", id: "braavosMobile", target: "_blank", rel: "noopener noreferrer", text: "Open in Braavos mobile" });
    const none = el("div", { className: "no-wallet", id: "noWallet" },
      el("p", { className: "muted", text: "Or install a browser extension wallet, then reload:" }),
      el("div", { className: "row-wrap" },
        el("a", { className: "btn btn-ghost", href: "https://www.ready.co/", target: "_blank", rel: "noopener noreferrer", text: "Ready (Argent X)" }),
        el("a", { className: "btn btn-ghost", href: "https://braavos.app/", target: "_blank", rel: "noopener noreferrer", text: "Braavos" }),
        mobile));
    const close = el("button", { className: "dialog-x", type: "button", "aria-label": "Close", text: "×" });
    walletDialog = el("dialog", { className: "dialog", id: "walletDialog" },
      el("div", { className: "dialog-head" }, el("h3", { text: "Connect a wallet" }), close),
      list, none,
      el("p", { className: "small muted", text: "Connecting only shares your address. Every transaction is shown in your wallet before you sign." }));
    close.addEventListener("click", () => walletDialog.close());
    walletDialog.addEventListener("click", (e) => { if (e.target === walletDialog) walletDialog.close(); });
    document.body.appendChild(walletDialog);
    return walletDialog;
  }

  function openWalletDialog() {
    const d = ensureWalletDialog();
    wallet.wallets = scanWallets();
    const list = $("walletList");
    const buttons = wallet.wallets.map((w) => {
      const src = walletIcon(w);
      const b = el("button", { type: "button", className: "btn btn-ghost wallet-option" },
        src ? el("img", { src, alt: "" }) : null, el("span", { text: clip(w.name, 40) }));
      b.addEventListener("click", async () => { d.close(); await connect(w, false); });
      return b;
    });
    if (!wallet.wallets.some((w) => w.id === "controller")) {
      const cb = el("button", { type: "button", className: "btn btn-ghost wallet-option", id: "cartridgeWalletBtn" },
        el("img", { src: "assets/cartridge.svg", alt: "" }),
        el("span", { text: "Cartridge Controller" }),
        el("span", { className: "wallet-tag", text: "Face ID · Passkey" }));
      cb.addEventListener("click", async () => {
        cb.disabled = true;
        cb.classList.add("busy");
        try {
          const cw = await loadCartridge();
          d.close();
          await connect(cw, false);
        } catch (_) {
          toast("Could not load Cartridge Controller.", "err");
        } finally {
          cb.disabled = false;
          cb.classList.remove("busy");
        }
      });
      buttons.push(cb);
    }
    list.replaceChildren(...buttons);
    const hasExt = wallet.wallets.some((w) => w.id !== "controller");
    $("noWallet").hidden = hasExt;
    const dappPath = location.host + location.pathname + location.search;
    $("braavosMobile").href = `https://link.braavos.app/dapp/${encodeURIComponent(dappPath)}`;
    if (!d.open) d.showModal();
  }

  async function connect(w, silent) {
    try {
      const params = silent ? { silent_mode: true } : undefined;
      const accounts = await w.request({ type: "wallet_requestAccounts", params });
      if (!Array.isArray(accounts) || accounts.length === 0 || !isAddress(toHex(accounts[0]))) return false;
      wallet.wallet = w;
      wallet.account = addr64(accounts[0]);
      try { localStorage.setItem("lpwallet", w.id); } catch (_) {}
      if (typeof w.on === "function" && !w.__lpBound) {
        w.on("accountsChanged", onAccountsChanged);
        w.on("networkChanged", () => checkChain().then(notify));
        w.__lpBound = true;
      }
      await checkChain();
      notify();
      return true;
    } catch (_) {
      if (!silent) toast("Wallet connection cancelled.", "err");
      return false;
    }
  }

  function disconnect() {
    const prev = wallet.wallet;
    wallet.wallet = null;
    wallet.account = "";
    try { localStorage.removeItem("lpwallet"); } catch (_) {}
    if (prev && typeof prev.disconnect === "function") {
      try { Promise.resolve(prev.disconnect()).catch(() => {}); } catch (_) {}
    }
    notify();
  }

  async function checkChain() {
    if (!wallet.wallet) return;
    try {
      const id = await wallet.wallet.request({ type: "wallet_requestChainId" });
      wallet.chainOk = sameAddr(id, CHAIN_IDS[network]);
    } catch (_) {
      wallet.chainOk = true;
    }
  }

  async function switchChain() {
    try {
      await wallet.wallet.request({ type: "wallet_switchStarknetChain", params: { chainId: CHAIN_IDS[network] } });
    } catch (_) {
      toast(`Please select ${NETWORK_NAMES[network]} in your wallet.`, "err");
    }
    await checkChain();
    notify();
  }

  function onAccountsChanged(accounts) {
    if (Array.isArray(accounts) && accounts.length && isAddress(toHex(accounts[0]))) {
      wallet.account = addr64(accounts[0]);
    } else {
      wallet.account = "";
      wallet.wallet = null;
    }
    notify();
  }

  /** Makes sure a wallet is connected on the right network. Returns true when ready. */
  async function ensureReady() {
    if (!wallet.account) { openWalletDialog(); return false; }
    if (!wallet.chainOk) { await switchChain(); return wallet.chainOk; }
    return true;
  }

  /** Sends calls through the wallet. Returns the transaction hash; throws "rejected". */
  async function invoke(calls) {
    if (!wallet.wallet) throw new Error("rejected");
    let res;
    try {
      res = await wallet.wallet.request({ type: "wallet_addInvokeTransaction", params: { calls } });
    } catch (_) {
      throw new Error("rejected");
    }
    const hash = res && res.transaction_hash;
    if (!hash || !/^0x[0-9a-fA-F]{1,64}$/.test(String(hash))) throw new Error("rejected");
    return String(hash);
  }

  async function waitForReceipt(hash, ms = 180000) {
    const started = Date.now();
    while (Date.now() - started < ms) {
      try {
        const r = await rpc("starknet_getTransactionReceipt", { transaction_hash: hash });
        if (r && r.execution_status) return r;
      } catch (_) {}
      await sleep(2500);
    }
    return null;
  }

  const KNOWN_ERRORS = [
    "Sale is not active", "Mint has not started", "Wallet limit reached", "Exceeds max supply",
    "Too many in one tx", "Price must be > 0", "Invalid treasury", "Zero address", "Invalid max supply",
    "Royalty above 10%", "Platform fee above 10%", "Invalid name", "Invalid symbol", "URI too long",
    "URI is empty", "Base URI must end with /", "Metadata is frozen", "Not revealed yet",
    "Creation is paused", "Not a launchpad collection", "Caller is not the owner",
    "insufficient balance", "insufficient allowance",
    "Reserve above 10%", "Creator reserve exceeded", "Reveal does not match commit", "Price can only go down",
  ];
  function friendlyRevert(reason) {
    const r = String(reason || "");
    for (const k of KNOWN_ERRORS) if (r.includes(k)) return k;
    return r.slice(0, 140) || "reverted";
  }

  /**
   * Runs a transaction with consistent UI: wallet prompt -> pending -> result.
   * `statusEl` gets the progress text. Returns the receipt on success, else null.
   */
  async function runTx(calls, statusEl, labels = {}) {
    if (!(await ensureReady())) return null;
    setStatus(statusEl, labels.confirm || "Confirm in your wallet…");
    let hash;
    try {
      hash = await invoke(calls);
    } catch (_) {
      setStatus(statusEl, "Transaction cancelled.", "err");
      return null;
    }
    setStatus(statusEl, labels.pending || "Waiting for Starknet… ", "", explorerTx(hash), short(hash));
    const receipt = await waitForReceipt(hash);
    if (!receipt) {
      setStatus(statusEl, "Confirmation is slow, check the explorer: ", "err", explorerTx(hash), short(hash));
      return null;
    }
    if (receipt.execution_status !== "SUCCEEDED") {
      setStatus(statusEl, `Transaction failed: ${friendlyRevert(receipt.revert_reason)} · `, "err", explorerTx(hash), short(hash));
      return null;
    }
    setStatus(statusEl, labels.done || "Done · ", "ok", explorerTx(hash), short(hash));
    receipt.__hash = hash;
    return receipt;
  }

  // ------------------------------------------------------------------
  // Gas-free mints (optional). config.sponsorUrl points at functions/api/sponsor.js, which
  // has a SNIP-29 paymaster pay the network fee. The wallet signs an outside execution
  // (SNIP-9) of exactly the mint calls; anything else is refused here before signing.
  // ------------------------------------------------------------------
  const sponsorUrl = (() => {
    try {
      if (typeof C.sponsorUrl !== "string" || !C.sponsorUrl.trim()) return "";
      const u = new URL(C.sponsorUrl.trim(), location.href);
      return u.protocol === "https:" ? u.href : "";
    } catch (_) {
      return "";
    }
  })();
  let sponsorPromise = null;
  const sponsorOffFor = new Set(); // wallets that declined or failed a gas-free mint this visit

  /** The sponsor's settings, or null when gas-free mints are off. Fetched once. */
  function sponsorStatus() {
    if (!sponsorUrl) return Promise.resolve(null);
    if (!sponsorPromise) {
      sponsorPromise = (async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        try {
          const res = await fetch(sponsorUrl, { signal: ctrl.signal, credentials: "omit", cache: "no-store" });
          const s = res.ok ? await res.json() : null;
          if (!s || s.enabled !== true || s.network !== network) return null;
          return { verifiedOnly: s.verifiedOnly !== false, minPrice: BigInt(s.minPrice || "0x0"), perWalletDay: num(s.perWalletDay) };
        } catch (_) {
          return null;
        } finally {
          clearTimeout(timer);
        }
      })();
    }
    return sponsorPromise;
  }

  /** True when the platform pays the network fee of this order (the server re-checks all of it). */
  function sponsorCovers(s, entry, info, qty) {
    if (!s || !entry || !info || entry.hidden || (s.verifiedOnly && !entry.verified) || !tokenOk(info)) return false;
    const a = wallet.account;
    if (!a || sponsorOffFor.has(a) || sameAddr(a, info.owner) || sameAddr(a, info.treasury)) return false;
    return info.price * BigInt(qty) >= s.minPrice;
  }

  class SponsorError extends Error {
    constructor(kind, message) { super(message || kind); this.kind = kind; }
  }

  async function sponsorPost(body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(sponsorUrl, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        signal: ctrl.signal, credentials: "omit", cache: "no-store",
      });
      let data = null;
      try { data = await res.json(); } catch (_) {}
      if (!res.ok || !data) throw new SponsorError("unavailable", (data && typeof data.error === "string" && data.error.slice(0, 120)) || "Gas-free mint unavailable");
      return data;
    } catch (e) {
      if (e instanceof SponsorError) throw e;
      throw new SponsorError("unavailable", "Gas-free mint unavailable");
    } finally {
      clearTimeout(timer);
    }
  }

  const feltEq = (a, b) => { try { return BigInt(a) === BigInt(b); } catch (_) { return false; } };
  function shortStringFelt(v) {
    const s = String(v == null ? "" : v);
    if (/^0x[0-9a-fA-F]+$/.test(s)) return BigInt(s);
    let n = 0n;
    for (const ch of s) n = (n << 8n) + BigInt(ch.charCodeAt(0) & 0xff);
    return n;
  }

  /** SNIP-29 check: the typed data to sign wraps exactly our calls, on our network, with nothing added. */
  function typedDataIsExactly(td, calls) {
    if (!td || typeof td !== "object" || !td.domain || !td.message) return false;
    if (td.domain.name !== "Account.execute_from_outside") return false;
    if (shortStringFelt(td.domain.chainId) !== BigInt(CHAIN_IDS[network])) return false;
    const m = td.message;
    const v2 = Array.isArray(m.Calls), v1 = Array.isArray(m.calls);
    if (v1 === v2 || "Fee" in m) return false;
    const got = v2 ? m.Calls : m.calls;
    if (got.length !== calls.length) return false;
    return calls.every((c, k) => {
      const g = got[k] || {};
      const to = v2 ? g.To : g.to, selector = v2 ? g.Selector : g.selector, cd = v2 ? g.Calldata : g.calldata;
      return feltEq(to, c.to) && feltEq(selector, c.selector) && Array.isArray(cd) &&
        cd.length === c.calldata.length && cd.every((x, j) => feltEq(x, c.calldata[j]));
    });
  }

  /**
   * Sends wallet calls as a gas-free mint. Returns the transaction hash.
   * Throws SponsorError: "unavailable" (nothing was signed: fall back to a normal transaction),
   * "declined" (the wallet refused to sign) or "failed" (signed, but the paymaster did not send it).
   * After "declined" or "failed", this wallet pays its own fee for the rest of the visit.
   */
  async function sponsoredInvoke(calls, onStage = () => {}) {
    const user = wallet.account;
    if (!sponsorUrl || !wallet.wallet || !user) throw new SponsorError("unavailable");
    const pm = calls.map((c) => ({ to: addr64(c.contract_address), selector: SEL[c.entry_point], calldata: c.calldata.map(toHex) }));
    if (pm.some((c) => !c.selector || !c.to)) throw new SponsorError("unavailable");
    onStage("build");
    const built = await sponsorPost({ action: "build", user, calls: pm });
    if (!typedDataIsExactly(built.typed_data, pm)) throw new SponsorError("unavailable", "Unexpected gas-free transaction");
    onStage("sign");
    let sig;
    try {
      sig = await wallet.wallet.request({ type: "wallet_signTypedData", params: built.typed_data });
    } catch (_) {
      sponsorOffFor.add(user);
      throw new SponsorError("declined");
    }
    if (sig && !Array.isArray(sig) && Array.isArray(sig.signature)) sig = sig.signature;
    if (!Array.isArray(sig) || !sig.length || sig.length > 512) {
      sponsorOffFor.add(user);
      throw new SponsorError("declined");
    }
    onStage("send");
    let sent;
    try {
      sent = await sponsorPost({ action: "execute", user, typed_data: built.typed_data, signature: sig.map((x) => toHex(x)) });
    } catch (e) {
      sponsorOffFor.add(user);
      throw new SponsorError("failed", e.message);
    }
    const hash = sent && sent.transaction_hash;
    if (!hash || !/^0x[0-9a-fA-F]{1,64}$/.test(String(hash))) {
      sponsorOffFor.add(user);
      throw new SponsorError("failed", "No transaction hash");
    }
    return String(hash);
  }

  // ------------------------------------------------------------------
  // UI helpers
  // ------------------------------------------------------------------
  function setStatus(node, text, kind, href, linkText) {
    if (!node) return;
    node.className = "status" + (kind ? " " + kind : "");
    node.replaceChildren(document.createTextNode(text || ""));
    if (href) {
      node.appendChild(el("a", { href, target: "_blank", rel: "noopener noreferrer", text: linkText || href }));
    }
  }

  let toastTimer = 0;
  function toast(text, kind) {
    let t = $("toast");
    if (!t) { t = el("div", { id: "toast", className: "toast", role: "status" }); document.body.appendChild(t); }
    t.className = "toast show" + (kind ? " " + kind : "");
    t.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = "toast"; }, 4500);
  }

  /** Confirmation dialog listing exactly what will be signed. Resolves true/false. */
  function confirmDialog(title, rows, opts = {}) {
    return new Promise((resolve) => {
      const list = el("dl", { className: "kv" });
      for (const [k, v] of rows) list.append(el("dt", { text: k }), el("dd", { text: v, className: /^0x[0-9a-f]+$/i.test(v) ? "mono" : null }));
      const ok = el("button", { type: "button", className: "btn " + (opts.danger ? "btn-danger" : "btn-primary"), text: opts.okText || "Confirm in wallet" });
      const cancel = el("button", { type: "button", className: "btn btn-ghost", text: "Cancel" });
      const d = el("dialog", { className: "dialog" },
        el("div", { className: "dialog-head" }, el("h3", { text: title })),
        opts.note ? el("p", { className: "small " + (opts.danger ? "warn-text" : "muted"), text: opts.note }) : null,
        list,
        el("div", { className: "row-wrap end" }, cancel, ok));
      const done = (v) => { d.close(); d.remove(); resolve(v); };
      ok.addEventListener("click", () => done(true));
      cancel.addEventListener("click", () => done(false));
      d.addEventListener("cancel", (e) => { e.preventDefault(); done(false); });
      document.body.appendChild(d);
      d.showModal();
    });
  }

  function chip(text, kind) {
    return el("span", { className: "chip" + (kind ? " chip-" + kind : ""), text });
  }

  function trustChip(entry) {
    if (!entry) return null;
    if (entry.hidden) return chip("Removed", "danger");
    return entry.verified ? chip("Verified", "verified") : chip("Unverified", "warn");
  }

  async function copyText(value) {
    const str = String(value || "");
    if (!str) return false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(str);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = str;
      ta.setAttribute("readonly", "");
      ta.className = "sr-copy-buffer";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  function copyButton(value, label = "Copy") {
    let timer = 0;
    const btn = el("button", { type: "button", className: "btn-copy", "aria-label": "Copy address", text: label });
    btn.addEventListener("click", async () => {
      const ok = await copyText(value);
      if (ok) {
        btn.textContent = "Copied";
        btn.classList.add("is-copied");
        clearTimeout(timer);
        timer = setTimeout(() => { btn.textContent = label; btn.classList.remove("is-copied"); }, 1600);
        toast("Copied to clipboard.", "ok");
      } else {
        toast("Could not copy to clipboard.", "err");
      }
    });
    return btn;
  }

  // ------------------------------------------------------------------
  // Shared page chrome
  // ------------------------------------------------------------------
  function renderWalletButton() {
    const b = $("walletBtn");
    if (!b) return;
    if (!wallet.account) { b.textContent = "Connect wallet"; b.classList.remove("connected", "bad"); return; }
    b.textContent = wallet.chainOk ? "● " + short(wallet.account) : "Wrong network";
    b.classList.add("connected");
    b.classList.toggle("bad", !wallet.chainOk);
  }

  function initChrome() {
    document.querySelectorAll("[data-platform-name]").forEach((n) => { n.textContent = platformName; });
    if (document.title.includes("{platform}")) document.title = document.title.replace("{platform}", platformName);
    else if (platformName !== "StarkQuanta" && document.title.includes("StarkQuanta")) {
      document.title = document.title.replace("StarkQuanta", platformName);
    }
    const badge = $("networkBadge");
    if (badge) {
      badge.textContent = network === "sepolia" ? "SEPOLIA" : "MAINNET";
      badge.classList.toggle("testnet", network === "sepolia");
    }
    const fl = $("factoryLink");
    if (fl) {
      if (factory) { fl.textContent = short(factory); fl.href = explorerContract(factory); } else fl.textContent = "not deployed yet";
    }
    for (const [id, url] of [["xLink", C.links && C.links.twitter], ["discordLink", C.links && C.links.discord], ["sourceLink", C.links && C.links.source]]) {
      const n = $(id);
      const u = safeUrl(url);
      if (n && u) { n.href = u; n.hidden = false; }
    }
    const y = $("year");
    if (y) y.textContent = String(new Date().getFullYear());

    const b = $("walletBtn");
    if (b) {
      b.addEventListener("click", async () => {
        if (!wallet.account) return openWalletDialog();
        if (!wallet.chainOk) return switchChain();
        const ok = await confirmDialog("Wallet", [["Connected", wallet.account], ["Network", NETWORK_NAMES[network]]], { okText: "Disconnect" });
        if (ok) disconnect();
      });
    }
    onWallet(renderWalletButton);
    renderWalletButton();

    // Wallet extensions can inject a little after load: reconnect silently.
    setTimeout(async () => {
      let saved = "";
      try { saved = localStorage.getItem("lpwallet") || ""; } catch (_) {}
      const qs = location.search || "";
      const isCartridgeReturn = qs.includes("controller_standalone=") || qs.includes("controller_redirect");
      if (saved === "controller" || isCartridgeReturn) {
        try {
          const cw = await loadCartridge();
          if (cw) await connect(cw, !isCartridgeReturn);
        } catch (_) {}
      } else {
        const w = scanWallets().find((x) => x.id === saved);
        if (w) await connect(w, true);
      }
      renderWalletButton();
    }, 500);
  }

  window.LP = Object.freeze({
    C, SEL, LIMITS, CHAIN_IDS, NETWORK_NAMES, MAX_U32, MAX_U64,
    network, decimals, symbol, factory, factories, factoryV1, factoryV2, factoryVersion, paymentToken, platformName,
    $, el, isAddress, toHex, addr64, sameAddr, u256, u256Calldata, bool, num, sleep, short, clip,
    parseUnits, formatUnits, fmtToken, fmtBps, MIN_PRICE, MIN_PRICE_TEXT, explorerTx, explorerContract, safeUrl, getParam, utf8Len,
    rpc, call, callReq, rpcMany,
    encodeByteArray, decodeByteArray, decodeByteArrayAt, decodeLaunchInfo, decodePlatformInfo, decodeEntryAt, decodeEntries, decodeTrustInfo,
    loadPlatform, loadPlatforms, loadEntries, loadCollections, verifyCollection, tokenOk, isV2, loadTrust, trustRows, sha256Uint, chainNow, statusOf, STATUS_LABEL,
    fmtCountdown, fmtDate,
    httpCandidates, fetchJson, parseDataJson, jsonDataUri, parseCollectionMeta, parseTokenMeta, setImage, monogram,
    wallet, onWallet, openWalletDialog, connect, ensureReady, switchChain, invoke, waitForReceipt, friendlyRevert, runTx,
    sponsorStatus, sponsorCovers, sponsoredInvoke, typedDataIsExactly,
    setStatus, toast, confirmDialog, chip, trustChip, copyText, copyButton, initChrome,
  });
})();
