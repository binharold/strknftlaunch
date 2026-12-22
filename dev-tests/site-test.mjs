// End-to-end test of the launchpad site: a fake Starknet node (factory + collections),
// a fake wallet and a fake IPFS gateway, driven with Playwright.
// Calldata produced by the site is cross-checked against starknet.js encoding using the
// real compiled contract ABIs (run `scarb --release build` in ../contracts first).
//
//   cd dev-tests && npm install && node site-test.mjs
import { createRequire } from "node:module";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import os from "node:os";
import { CallData, cairo, hash, byteArray } from "starknet";

const { chromium, devices } = createRequire(import.meta.url)("playwright");
const ROOT = new URL("..", import.meta.url).pathname;
const SITE = path.join(ROOT, "site");
const SHOTS = path.join(ROOT, "dev-tests", "shots");
fs.mkdirSync(SHOTS, { recursive: true });

const abiOf = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, "contracts/target/release", `strknftlaunch_${name}.contract_class.json`), "utf8")).abi;
const factoryCD = new CallData(abiOf("LaunchpadFactory"));
const collectionCD = new CallData(abiOf("LaunchCollection"));

// ---------------------------------------------------------------------------
// Static server
// ---------------------------------------------------------------------------
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x").pathname;
  const p = path.join(SITE, decodeURIComponent(u === "/" ? "/index.html" : u));
  if (!p.startsWith(SITE) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const hex = (n) => "0x" + BigInt(n).toString(16);
const a64 = (n) => "0x" + BigInt(n).toString(16).padStart(64, "0");
const same = (a, b) => { try { return BigInt(a) === BigInt(b); } catch { return false; } };
const SEL = Object.fromEntries(["platform_info", "collections_page", "collection_entry", "is_collection", "creator_collection_count", "creator_collection_at",
  "launch_info", "name", "symbol", "contract_uri", "unrevealed_uri", "base_uri", "minted_by", "balance_of", "owner_of", "token_uri", "royalty_info",
  "CollectionCreated", "Minted"].map((n) => [n, hash.getSelectorFromName(n)]));

const FACTORY = a64("0x01fac70000000000000000000000000000000000000000000000000000000f1");
const STRK = a64("0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d");
const FAKE_TOKEN = a64("0x00bad000000000000000000000000000000000000000000000000000000000bad");
const ACCOUNT = a64("0x0777aaa000000000000000000000000000000000000000000000000000000001");
const OTHER = a64("0x0555bbb000000000000000000000000000000000000000000000000000000002");
const PLATFORM_OWNER = a64("0x0399ccc000000000000000000000000000000000000000000000000000000003");
const PTREASURY = a64("0x0288ddd000000000000000000000000000000000000000000000000000000004");
const NOT_A_COLLECTION = a64("0x0666eee000000000000000000000000000000000000000000000000000000005");
const NOW = 1_800_000_000;
const STRK_UNIT = 10n ** 18n;
const CID = {
  coll: "bafybeicollectionjson0000000000000000000000000000000000",
  img: "bafybeicollectionimage000000000000000000000000000000000",
  hidden: "bafkreihiddenjson00000000000000000000000000000000000000",
  hiddenImg: "bafkreihiddenimg000000000000000000000000000000000000000",
  meta: "bafybeimetadatafolder00000000000000000000000000000000000",
};
const b64json = (o) => "data:application/json;base64," + Buffer.from(JSON.stringify(o), "utf8").toString("base64");
const svg = (label, hue) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><defs><radialGradient id="g" cx="40%" cy="35%" r="70%"><stop offset="0" stop-color="hsl(${hue},90%,70%)"/><stop offset="1" stop-color="#05060f"/></radialGradient></defs><rect width="256" height="256" fill="#0b0f18"/><circle cx="128" cy="128" r="92" fill="url(#g)"/><text x="128" y="140" font-family="monospace" font-size="30" fill="#fff" text-anchor="middle">${label}</text></svg>`;

let failures = 0;
let checks = 0;
const check = (cond, msg) => { checks++; console.log((cond ? "PASS " : "FAIL ") + msg); if (!cond) failures++; };

/** Reads a stored (method 0) PKZIP into Map(name -> Buffer), checking every CRC-32. */
function readStoreZip(buf) {
  const out = new Map();
  let o = 0;
  while (o + 30 <= buf.length && buf.readUInt32LE(o) === 0x04034b50) {
    const crc = buf.readUInt32LE(o + 14), size = buf.readUInt32LE(o + 18), nlen = buf.readUInt16LE(o + 26), xlen = buf.readUInt16LE(o + 28);
    const name = buf.toString("utf8", o + 30, o + 30 + nlen);
    const start = o + 30 + nlen + xlen;
    const data = buf.subarray(start, start + size);
    if (zlib.crc32 && zlib.crc32(data) !== crc) throw new Error("bad CRC for " + name);
    out.set(name, data);
    o = start + size;
  }
  return out;
}

// Minimal RGBA PNG encoder for the Generative Layer Builder fixtures. px(x, y) -> [r, g, b, a]
function pngRGBA(w, h, px) {
  const crc = (b) => { let c = 0xffffffff; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, "ascii"), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) Buffer.from(px(x, y)).copy(raw, y * (w * 4 + 1) + 1 + x * 4);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
// 64x64 layers: a full background, an eyes square at (8,8) and a hat square at (40,8), 16 px each.
const GEN_COLORS = { Blue: [0, 0, 255, 255], Red: [255, 0, 0, 255], Green: [0, 255, 0, 255], Cap: [255, 255, 0, 255], Crown: [255, 255, 255, 255] };
function makeLayerFolder(root) {
  const solid = (c) => () => c;
  const square = (x0, y0, c) => (x, y) => (x >= x0 && x < x0 + 16 && y >= y0 && y < y0 + 16 ? c : [0, 0, 0, 0]);
  const files = {
    "1_Background/Blue#1.png": solid(GEN_COLORS.Blue),
    "1_Background/Red#3.png": solid(GEN_COLORS.Red),
    "2_Eyes/Green#2.png": square(8, 8, GEN_COLORS.Green),
    "2_Eyes/None#1.png": solid([0, 0, 0, 0]),
    "3_Hat/Cap.png": square(40, 8, GEN_COLORS.Cap),
    "3_Hat/Crown#0.5.png": square(40, 8, GEN_COLORS.Crown),
    "3_Hat/Off#0.png": square(40, 40, [255, 0, 255, 255]),
  };
  for (const [rel, fn] of Object.entries(files)) { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, pngRGBA(64, 64, fn)); }
  fs.writeFileSync(path.join(root, "cover.png"), pngRGBA(64, 64, solid([9, 9, 9, 255]))); // top level: skipped
  fs.writeFileSync(path.join(root, "1_Background", "notes.txt"), "not an image");     // ignored
  fs.writeFileSync(path.join(root, ".DS_Store"), "system file");                         // silently skipped
  return root;
}

// Independent Node implementation of the Genesis shuffle spec (DEPLOYMENT.md), used to
// prove the browser code is deterministic and matches the published algorithm.
const GENESIS_TIERS = [["ML-DSA-44", "ml-dsa-44", 1333], ["Falcon-512", "falcon-512", 900], ["SLH-DSA-128s", "slh-dsa-128s", 600], ["ML-DSA-87", "ml-dsa-87", 367], ["Falcon-1024", "falcon-1024", 133]];
function refGenesis(seed) {
  const sha = (b) => crypto.createHash("sha256").update(b).digest();
  const key = sha(Buffer.from("starkquanta-genesis-v1:" + seed, "utf8"));
  let counter = 0, block = null, pos = 8;
  const next32 = () => {
    if (pos >= 8) { const c = Buffer.alloc(4); c.writeUInt32BE(counter++); block = sha(Buffer.concat([key, c])); pos = 0; }
    return block.readUInt32BE(4 * pos++);
  };
  const randomInt = (m) => { const limit = Math.floor(2 ** 32 / m) * m; for (;;) { const x = next32(); if (x < limit) return x % m; } };
  const deck = GENESIS_TIERS.flatMap(([name, slug, n]) => Array.from({ length: n }, () => ({ name, slug })));
  for (let i = deck.length - 1; i > 0; i--) { const j = randomInt(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  return { deck, fingerprint: "0x" + sha(Buffer.from(deck.map((t) => t.slug).join("\n"), "utf8")).toString("hex") };
}

// ---------------------------------------------------------------------------
// Fake chain
// ---------------------------------------------------------------------------
function makeChain() {
  const chain = {
    platform: { owner: PLATFORM_OWNER, treasury: PTREASURY, feeBps: 500, paused: false, classHash: "0x1234abcd" },
    cols: [],
    receipts: new Map(),
    invokes: [],
    rpcDown: false,
    nonce: 1,
    liveClock: false,
    clockStartedAt: 0,
    nowBase: NOW,
    onCall: null,
  };
  const add = (o) => {
    const index = chain.cols.length;
    const c = {
      address: a64(0xc011ec7000n + BigInt(index)),
      creator: OTHER, index, createdAt: NOW - 86400 * (10 - index), feeBps: 500, verified: false, hidden: false,
      name: "Collection " + index, symbol: "C" + index,
      contractUri: b64json({ name: "x", description: "A test collection.", image: `ipfs://${CID.img}` }),
      hiddenUri: `ipfs://${CID.hidden}`, baseUri: "",
      minted: 0n, supply: 100n, price: 10n * STRK_UNIT, token: STRK, saleActive: true, maxPerWallet: 5, revealed: false,
      mintStart: 0, frozen: false, royaltyBps: 500, royaltyReceiver: OTHER, owner: OTHER, treasury: OTHER, factory: FACTORY,
      owners: new Map(), mintedBy: new Map(),
      ...o,
    };
    chain.cols.push(c);
    return c;
  };
  // 0: verified, live, by the test wallet, 3 minted
  const sup = add({
    name: "Superposed", symbol: "QBIT", creator: ACCOUNT, owner: ACCOUNT, treasury: ACCOUNT, royaltyReceiver: ACCOUNT,
    verified: true, price: 44n * STRK_UNIT, supply: 512n, minted: 3n,
    contractUri: b64json({ name: "Superposed", description: "512 quantum entities.\nSecond line.", image: `ipfs://${CID.img}`, banner_image: `ipfs://${CID.img}`, external_link: "https://example.org", x: "@superposed", discord: "https://discord.gg/test" }),
  });
  sup.owners.set(1, OTHER); sup.owners.set(2, ACCOUNT); sup.owners.set(3, OTHER);
  sup.mintedBy.set(ACCOUNT, 1);
  // 1: unverified, upcoming, IPFS profile
  add({ name: "Cyber Cats", symbol: "CATS", mintStart: NOW + 3600, contractUri: `ipfs://${CID.coll}` });
  // 2: hidden (removed)
  add({ name: "Scam Apes", symbol: "SCAM", hidden: true });
  // 3: verified, sold out
  add({ name: "Sold Out Club", symbol: "SOC", verified: true, supply: 50n, minted: 50n, price: 5n * STRK_UNIT });
  // 4: hostile metadata
  add({
    name: '<img src=x onerror="window.__xss=1">Evil', symbol: "EVIL",
    contractUri: b64json({ description: "<script>window.__xss=2</script>", image: "javascript:window.__xss=3", external_link: "javascript:window.__xss=4", x: "javascript:alert(1)", discord: "http://insecure.example" }),
  });
  // 5: wrong payment token (must never be mintable)
  add({ name: "Wrong Token", symbol: "WRONG", token: FAKE_TOKEN });
  chain.add = add;
  return chain;
}

const ba = (str) => {
  if (/^[\x00-\x7f]*$/.test(str)) return CallData.compile([byteArray.byteArrayFromString(str)]).map(hex);
  // starknet.js encodes ASCII only; real contracts can hold any UTF-8 (short strings are enough here).
  const b = Buffer.from(str, "utf8");
  if (b.length > 30) throw new Error("ba: non-ASCII fixture too long");
  return ["0x0", "0x" + b.toString("hex"), hex(b.length)];
};
const u256f = (v) => [hex(BigInt(v) & ((1n << 128n) - 1n)), hex(BigInt(v) >> 128n)];
const entryFelts = (c) => [c.address, c.creator, hex(c.index), hex(c.createdAt), hex(c.feeBps), c.verified ? "0x1" : "0x0", c.hidden ? "0x1" : "0x0"];

class RpcError extends Error { constructor(code, message) { super(message); this.code = code; } }

function chainTime(chain) {
  if (!chain.liveClock) return NOW;
  if (!chain.clockStartedAt) chain.clockStartedAt = Date.now();
  return chain.nowBase + Math.floor((Date.now() - chain.clockStartedAt) / 1000);
}

function callContract(chain, to, sel, cd) {
  if (chain.onCall) chain.onCall(to, sel, cd);
  if (same(to, FACTORY)) {
    const p = chain.platform;
    if (same(sel, SEL.platform_info)) return [p.owner, p.treasury, hex(p.feeBps), hex(1000), STRK, p.classHash, hex(chain.cols.length), p.paused ? "0x1" : "0x0"];
    if (same(sel, SEL.collections_page)) {
      const start = Number(BigInt(cd[0])), count = Math.min(Number(BigInt(cd[1])), 100);
      const rows = chain.cols.slice(start, start + count);
      return [hex(rows.length), ...rows.flatMap(entryFelts)];
    }
    const col = cd[0] && chain.cols.find((c) => same(c.address, cd[0]));
    if (same(sel, SEL.is_collection)) return [col ? "0x1" : "0x0"];
    if (same(sel, SEL.collection_entry)) { if (!col) throw new RpcError(40, "Not a launchpad collection"); return entryFelts(col); }
    if (same(sel, SEL.creator_collection_count)) return [hex(chain.cols.filter((c) => same(c.creator, cd[0])).length)];
    if (same(sel, SEL.creator_collection_at)) return [chain.cols.filter((c) => same(c.creator, cd[0]))[Number(BigInt(cd[1]))].address];
  }
  if (same(to, STRK) && same(sel, SEL.balance_of)) return u256f(1000n * STRK_UNIT);
  const c = chain.cols.find((x) => same(x.address, to));
  if (!c) throw new RpcError(20, "Contract not found");
  if (same(sel, SEL.launch_info)) {
    return [...u256f(c.minted), ...u256f(c.supply), ...u256f(c.price), c.token, c.saleActive ? "0x1" : "0x0", hex(c.maxPerWallet), c.revealed ? "0x1" : "0x0",
      hex(c.mintStart), hex(chainTime(chain)), c.frozen ? "0x1" : "0x0", hex(c.feeBps), hex(c.royaltyBps), c.owner, c.treasury, c.factory];
  }
  if (same(sel, SEL.name)) return ba(c.name);
  if (same(sel, SEL.symbol)) return ba(c.symbol);
  if (same(sel, SEL.contract_uri)) return ba(c.contractUri);
  if (same(sel, SEL.unrevealed_uri)) return ba(c.hiddenUri);
  if (same(sel, SEL.base_uri)) return ba(c.baseUri);
  if (same(sel, SEL.minted_by)) return [hex(c.mintedBy.get(a64(cd[0])) || 0)];
  if (same(sel, SEL.balance_of)) return u256f([...c.owners.values()].filter((o) => same(o, cd[0])).length);
  if (same(sel, SEL.royalty_info)) {
    // ERC-2981 royalty_info(token_id: u256, sale_price: u256) -> (receiver, amount: u256)
    if (cd.length !== 4) throw new RpcError(40, "royalty_info: bad calldata");
    const salePrice = BigInt(cd[2]) + (BigInt(cd[3]) << 128n);
    return [c.royaltyReceiver, ...u256f((salePrice * BigInt(c.royaltyBps)) / 10000n)];
  }
  const id = cd[0] ? Number(BigInt(cd[0])) : 0;
  if (same(sel, SEL.owner_of)) { const o = c.owners.get(id); if (!o) throw new RpcError(40, "ERC721: invalid token ID"); return [o]; }
  if (same(sel, SEL.token_uri)) { if (!c.owners.get(id)) throw new RpcError(40, "ERC721: invalid token ID"); return ba(c.revealed ? c.baseUri + id : c.hiddenUri); }
  throw new RpcError(21, "Entry point not found");
}

/** Reads one ByteArray from string calldata at k; returns [string, next]. */
function readBA(cd, k) {
  const n = Number(BigInt(cd[k]));
  const s = byteArray.stringFromByteArray({ data: cd.slice(k + 1, k + 1 + n), pending_word: cd[k + 1 + n], pending_word_len: Number(BigInt(cd[k + 2 + n])) });
  return [s, k + n + 3];
}

/** Applies a wallet multicall to the fake chain. Throws a string to make the tx revert. */
function applyCalls(chain, calls, account) {
  const events = [];
  const col = (addr) => chain.cols.find((c) => same(c.address, addr));
  for (let k = 0; k < calls.length; k++) {
    const { contract_address: to, entry_point: ep, calldata: cd } = calls[k];
    if (same(to, STRK) && ep === "approve") {
      const next = calls[k + 1];
      const c = next && col(next.contract_address);
      if (!c || next.entry_point !== "mint" || !same(cd[0], c.address)) throw "unexpected approve";
      const qty = Number(BigInt(next.calldata[0]));
      const amount = BigInt(cd[1]) + (BigInt(cd[2]) << 128n);
      if (amount !== c.price * BigInt(qty)) throw "ERC20: insufficient allowance";
      if (!c.saleActive) throw "Sale is not active";
      if (chainTime(chain) < c.mintStart) throw "Mint has not started";
      if (c.minted + BigInt(qty) > c.supply) throw "Exceeds max supply";
      const first = c.minted + 1n;
      for (let i = 0; i < qty; i++) c.owners.set(Number(first) + i, account);
      c.minted += BigInt(qty);
      c.mintedBy.set(account, (c.mintedBy.get(account) || 0) + qty);
      const fee = (amount * BigInt(c.feeBps)) / 10000n;
      events.push({ from_address: c.address, keys: [SEL.Minted, account], data: [...u256f(first), hex(qty), ...u256f(amount), ...u256f(fee)] });
      k++;
      continue;
    }
    if (same(to, FACTORY)) {
      const p = chain.platform;
      if (ep === "create_collection") {
        if (p.paused) throw "Creation is paused";
        let i = 0; const s = [];
        for (let j = 0; j < 5; j++) { const [v, n] = readBA(cd, i); s.push(v); i = n; }
        const supply = BigInt(cd[i]) + (BigInt(cd[i + 1]) << 128n);
        const price = BigInt(cd[i + 2]) + (BigInt(cd[i + 3]) << 128n);
        const limit = Number(BigInt(cd[i + 4])), start = Number(BigInt(cd[i + 5])), royalty = Number(BigInt(cd[i + 6])), treasury = cd[i + 7];
        if (price <= 0n) throw "Price must be > 0";
        const c = chain.add({
          name: s[0], symbol: s[1], contractUri: s[2], hiddenUri: s[3], baseUri: s[4], revealed: s[4].length > 0,
          supply, price, maxPerWallet: limit, mintStart: start, royaltyBps: royalty, creator: account, owner: account,
          treasury: BigInt(treasury) === 0n ? account : a64(treasury), royaltyReceiver: account, createdAt: NOW, feeBps: p.feeBps,
        });
        events.push({ from_address: FACTORY, keys: [SEL.CollectionCreated, c.address, account], data: [hex(c.index), hex(p.feeBps)] });
        continue;
      }
      if (!same(account, p.owner)) throw "Caller is not the owner";
      if (ep === "set_platform_fee_bps") { p.feeBps = Number(BigInt(cd[0])); continue; }
      if (ep === "set_platform_treasury") { p.treasury = a64(cd[0]); continue; }
      if (ep === "set_creation_paused") { p.paused = BigInt(cd[0]) === 1n; continue; }
      const c = col(cd[0]);
      if (!c) throw "Not a launchpad collection";
      if (ep === "set_verified") { c.verified = BigInt(cd[1]) === 1n; continue; }
      if (ep === "set_hidden") { c.hidden = BigInt(cd[1]) === 1n; continue; }
      throw "unknown factory call " + ep;
    }
    const c = col(to);
    if (!c) throw "unknown contract";
    if (!same(account, c.owner)) throw "Caller is not the owner";
    switch (ep) {
      case "set_sale_active": c.saleActive = BigInt(cd[0]) === 1n; break;
      case "set_mint_start": c.mintStart = Number(BigInt(cd[0])); break;
      case "set_mint_price": c.price = BigInt(cd[0]) + (BigInt(cd[1]) << 128n); if (c.price === 0n) throw "Price must be > 0"; break;
      case "set_max_per_wallet": c.maxPerWallet = Number(BigInt(cd[0])); break;
      case "reduce_max_supply": c.supply = BigInt(cd[0]) + (BigInt(cd[1]) << 128n); break;
      case "set_treasury": c.treasury = a64(cd[0]); break;
      case "set_royalty": c.royaltyReceiver = a64(cd[0]); c.royaltyBps = Number(BigInt(cd[1])); break;
      case "set_contract_uri": c.contractUri = readBA(cd, 0)[0]; break;
      case "set_unrevealed_uri": c.hiddenUri = readBA(cd, 0)[0]; break;
      case "reveal": c.baseUri = readBA(cd, 0)[0]; c.revealed = true; break;
      case "freeze_metadata": c.frozen = true; break;
      default: throw "unknown collection call " + ep;
    }
  }
  return events;
}

// ---------------------------------------------------------------------------
// Page setup: routes for config, RPC, IPFS; fake wallet
// ---------------------------------------------------------------------------
// Replaces whatever factory address config.js holds (the live mainnet one included).
function configJs(factory, { genesis = "" } = {}) {
  return fs.readFileSync(path.join(SITE, "config.js"), "utf8")
    .replace(/factoryAddress: "[^"]*"/, `factoryAddress: "${factory}"`)
    .replace(/featured: \[[^\]]*\]/, `featured: ["${a64(0xc011ec7000n)}"]`)
    .replace(/genesisCollection: "[^"]*"/, `genesisCollection: "${genesis}"`)
    .replace(/mainnet: \[[^\]]*\]/, 'mainnet: ["https://rpc.test/mainnet"]');
}

function answerRpc(chain, q) {
  try {
    if (q.method === "starknet_blockNumber") return { jsonrpc: "2.0", id: q.id, result: 1000 };
    if (q.method === "starknet_getBlockWithTxHashes") {
      return { jsonrpc: "2.0", id: q.id, result: { timestamp: NOW - 1000 + q.params.block_id.block_number } };
    }
    if (q.method === "starknet_getEvents" && chain.eventPage) {
      return { jsonrpc: "2.0", id: q.id, result: chain.eventPage(q.params.filter) };
    }
    if (q.method === "starknet_call") {
      const r = q.params.request;
      return { jsonrpc: "2.0", id: q.id, result: callContract(chain, r.contract_address, r.entry_point_selector, r.calldata) };
    }
    if (q.method === "starknet_getTransactionReceipt") {
      const rc = chain.receipts.get(q.params.transaction_hash);
      if (!rc) return { jsonrpc: "2.0", id: q.id, error: { code: 29, message: "Transaction hash not found" } };
      return { jsonrpc: "2.0", id: q.id, result: rc };
    }
    return { jsonrpc: "2.0", id: q.id, error: { code: -32601, message: "method not found" } };
  } catch (e) {
    return { jsonrpc: "2.0", id: q.id, error: { code: e.code || 40, message: e.message || String(e) } };
  }
}

async function openPage(browser, chain, { factory = FACTORY, account = ACCOUNT, mobile = false, reject = false, genesis = "", mockWallet = true } = {}) {
  const context = await browser.newContext(mobile ? { ...devices["iPhone 13"] } : { viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  await page.route(/\/config\.js$/, (r) => r.fulfill({ contentType: "text/javascript", body: configJs(factory, { genesis }) }));
  await page.route("https://rpc.test/**", async (route) => {
    if (chain.rpcDown) return route.fulfill({ status: 503, body: "down" });
    const body = JSON.parse(route.request().postData());
    const out = Array.isArray(body) ? body.map((q) => answerRpc(chain, q)) : answerRpc(chain, body);
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(out) });
  });
  const corsHeaders = { "access-control-allow-origin": "*" };
  const ipfs = async (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\/ipfs\//, "");
    if (p === CID.coll) return route.fulfill({ headers: corsHeaders, contentType: "application/json", body: JSON.stringify({ description: "Cats from IPFS.", image: `ipfs://${CID.img}` }) });
    if (p === CID.img) return route.fulfill({ headers: corsHeaders, contentType: "image/svg+xml", body: svg("◆", 200) });
    if (p === CID.hidden) return route.fulfill({ headers: corsHeaders, contentType: "application/json", body: JSON.stringify({ name: "Unrevealed", image: `ipfs://${CID.hiddenImg}` }) });
    if (p === CID.hiddenImg) return route.fulfill({ headers: corsHeaders, contentType: "image/svg+xml", body: svg("?", 270) });
    if (p.startsWith(CID.meta + "/")) {
      const id = Number(p.split("/")[1]);
      return route.fulfill({ headers: corsHeaders, contentType: "application/json", body: JSON.stringify({ name: "Superposed #" + id, description: "Revealed.", image: `ipfs://${CID.img}`, attributes: [{ trait_type: "State", value: "Ground" }] }) });
    }
    return route.fulfill({ status: 404, body: "" });
  };
  for (const g of ["https://ipfs.io/ipfs/**", "https://dweb.link/ipfs/**", "https://gateway.pinata.cloud/ipfs/**", "https://ipfs.filebase.io/ipfs/**"]) await page.route(g, ipfs);

  await page.exposeFunction("__invoke", (callsJson) => {
    const calls = JSON.parse(callsJson);
    chain.invokes.push(calls);
    if (reject) return "reject";
    const h = hex(0xabc000n + BigInt(chain.nonce++));
    try {
      const events = applyCalls(chain, calls, account);
      chain.receipts.set(h, { transaction_hash: h, execution_status: "SUCCEEDED", finality_status: "ACCEPTED_ON_L2", events });
    } catch (e) {
      chain.receipts.set(h, { transaction_hash: h, execution_status: "REVERTED", finality_status: "ACCEPTED_ON_L2", revert_reason: String(e), events: [] });
    }
    return h;
  });
  if (mockWallet) {
    await page.addInitScript((acct) => {
      window.starknet_mock = {
        id: "mockwallet", name: "Mock Wallet", icon: "",
        request: async ({ type, params }) => {
          if (type === "wallet_requestAccounts") return [acct];
          if (type === "wallet_requestChainId") return "0x534e5f4d41494e";
          if (type === "wallet_switchStarknetChain") return true;
          if (type === "wallet_addInvokeTransaction") {
            const r = await window.__invoke(JSON.stringify(params.calls));
            if (r === "reject") throw new Error("User abort");
            return { transaction_hash: r };
          }
          throw new Error("unsupported " + type);
        },
        on: () => {}, off: () => {},
      };
    }, account);
  }
  return page;
}

async function connectWallet(page) {
  await page.click("#walletBtn");
  await page.click("#walletList button");
  await page.waitForFunction(() => document.getElementById("walletBtn").textContent.includes("…"));
}

const text = (page, sel) => page.locator(sel).first().innerText();
const shot = async (page, name) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(SHOTS, name + ".png"), fullPage: false });
  // FULL=1 also saves full-page captures for design review.
  if (process.env.FULL) await page.screenshot({ path: path.join(SHOTS, name + "-full.png"), fullPage: true });
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
const browser = await chromium.launch();

// A. Preview mode (no factory configured)
{
  const chain = makeChain();
  check(configJs(FACTORY).includes(`factoryAddress: "${FACTORY}"`) && configJs("").includes('factoryAddress: ""') && !configJs(FACTORY).includes("0x058e6dde28"), "A0 test config override replaces the live mainnet factory address");
  const page = await openPage(browser, chain, { factory: "" });
  await page.goto(BASE + "index.html");
  await page.waitForSelector("#msg:not([hidden])");
  check((await text(page, "#msg")).includes("opens soon"), "A1 preview mode: home explains the launchpad opens soon");
  check((await text(page, "#statShare")) === "95%", "A2 preview mode: stats show the default creator share");
  await shot(page, "home-preview");
  check((await page.title()).startsWith("StarkQuanta"), "A3 platform name fills the title");
  await page.goto(BASE + "collection.html?c=" + a64(0xc011ec7000n));
  await page.waitForSelector(".banner-danger");
  check((await text(page, ".banner-danger")).includes("not live yet"), "A4 preview mode: collection page refuses");
  check(page.errors.length === 0, "A5 no console errors in preview mode " + page.errors.join(" | "));
  await page.context().close();
}

// B. Home with live factory
{
  const chain = makeChain();
  const page = await openPage(browser, chain);
  await page.goto(BASE + "index.html");
  await page.waitForSelector("#grid .c-card:not(.skeleton)");
  await page.waitForTimeout(300);
  const names = await page.$$eval("#grid .c-card h3", (n) => n.map((x) => x.textContent));
  check(names.length === 4, "B1 four collections listed (hidden + wrong-token excluded): " + names.join(", "));
  check(names[0].includes("Evil") && names[names.length - 1] === "Superposed", "B2 newest first");
  check(!names.includes("Scam Apes"), "B3 hidden collection not listed");
  check(!names.includes("Wrong Token"), "B4 collection with a different payment token not listed");
  check((await text(page, "#statShare")) === "95%" && (await text(page, "#statFee")) === "5%", "B5 creator share and fee from platform_info");
  const supCard = page.locator("#grid .c-card", { hasText: "Superposed" });
  check((await supCard.locator(".chip-verified").count()) === 1, "B6 verified badge on verified collection");
  const catCard = page.locator("#grid .c-card", { hasText: "Cyber Cats" });
  check((await catCard.locator(".chip-warn").innerText()).includes("Unverified"), "B7 red Unverified chip");
  check((await catCard.locator(".countdown").innerText()).startsWith("Starts in 01:00:0") || (await catCard.locator(".countdown").innerText()).startsWith("Starts in 00:59:"), "B8 upcoming countdown from chain time");
  check((await supCard.locator(".c-meta").innerText()).includes("44 STRK") && (await supCard.locator(".c-meta").innerText()).includes("3 / 512"), "B9 price and minted on card");
  check((await page.locator("#featuredSection").isVisible()) && (await text(page, "#featuredGrid h3")) === "Superposed", "B10 featured strip shows configured collection");
  await page.waitForFunction(() => document.querySelector("#grid .c-card .media.loaded"));
  check(true, "B11 collection image loaded from IPFS gateway");
  await shot(page, "home-desktop");

  await page.click('.tab[data-filter="live"]');
  let n = await page.$$eval("#grid .c-card h3", (x) => x.map((y) => y.textContent));
  check(n.length === 2 && n.includes("Superposed") && !n.includes("Cyber Cats"), "B12 Live filter: " + n.join(", "));
  await page.click('.tab[data-filter="upcoming"]');
  n = await page.$$eval("#grid .c-card h3", (x) => x.map((y) => y.textContent));
  check(n.length === 1 && n[0] === "Cyber Cats", "B13 Upcoming filter");
  await page.click('.tab[data-filter="ended"]');
  n = await page.$$eval("#grid .c-card h3", (x) => x.map((y) => y.textContent));
  check(n.length === 1 && n[0] === "Sold Out Club", "B14 Sold out filter");
  await page.click('.tab[data-filter="all"]');
  await page.check("#verifiedOnly");
  n = await page.$$eval("#grid .c-card h3", (x) => x.map((y) => y.textContent));
  check(n.length === 2 && n.includes("Superposed") && n.includes("Sold Out Club"), "B15 Verified only");
  await page.uncheck("#verifiedOnly");
  await page.fill("#search", "cyber");
  await page.waitForTimeout(400);
  n = await page.$$eval("#grid .c-card h3", (x) => x.map((y) => y.textContent));
  check(n.length === 1 && n[0] === "Cyber Cats", "B16 search by name");
  await page.fill("#search", NOT_A_COLLECTION);
  await page.waitForTimeout(600);
  check((await text(page, "#msg")).includes("not a collection of this launchpad"), "B17 search by unknown address warns");
  await page.fill("#search", chain.cols[2].address);
  await page.waitForTimeout(600);
  check((await text(page, "#msg")).includes("removed"), "B18 search by hidden address says removed");
  await page.fill("#search", chain.cols[1].address);
  await page.waitForTimeout(600);
  check((await page.$$eval("#grid .c-card h3", (x) => x.map((y) => y.textContent))).join() === "Cyber Cats", "B19 search by collection address");
  const evilHtml = await page.evaluate(() => [...document.querySelectorAll("#grid img")].map((i) => i.getAttribute("src") || "").join(" "));
  check(!evilHtml.includes("javascript:"), "B20 no javascript: image sources");
  check(await page.evaluate(() => !window.__xss), "B21 hostile name rendered as text (no script ran)");
  check(page.errors.length === 0, "B22 no console errors on home " + page.errors.join(" | "));
  check((await page.locator('a[href*="create.html?"]').count()) === 0 && !(await page.content()).includes("Launch Genesis Preset"), "B24 home: no copy-ready Genesis preset launch link");
  check((await text(page, "#genesisState")).includes("Launching Soon") && (await page.locator("#genesisMintLink").isHidden()) && (await page.locator('#genesis a[href="tools.html#zip"]').innerText()).includes("Verify PQ Rarity Math"), "B25 Genesis: Launching Soon badge and the rarity verifier link");
  await page.context().close();

  const g = await openPage(browser, chain, { genesis: chain.cols[0].address });
  await g.goto(BASE + "index.html");
  await g.waitForSelector("#genesisMintLink:not([hidden])");
  check((await g.getAttribute("#genesisMintLink", "href")) === "collection.html?c=" + chain.cols[0].address && (await g.locator("#genesisState").isHidden()), "B26 genesisCollection in config.js turns the badge into a Mint Genesis link");
  await g.context().close();

  const m = await openPage(browser, chain, { mobile: true });
  await m.goto(BASE + "index.html");
  await m.waitForSelector("#grid .c-card:not(.skeleton)");
  await m.waitForTimeout(500);
  await shot(m, "home-mobile");
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check(!overflow, "B23 mobile: no horizontal overflow on home");
  await m.context().close();
}

// C. Collection page + mint
{
  const chain = makeChain();
  const sup = chain.cols[0];
  const page = await openPage(browser, chain);
  await page.goto(BASE + "collection.html?c=" + sup.address);
  await page.waitForFunction(() => document.getElementById("cName").textContent === "Superposed");
  await page.waitForSelector("#detailsList dt");
  check((await page.locator("#banners .banner").count()) === 0, "C1 verified collection: no warning banner");
  const exLinks = await page.$$eval('a[href*="voyager"]', (as) => as.map((a) => a.getAttribute("href")));
  const detailLinks = await page.$$eval("#detailsList a[href]", (as) => as.map((a) => a.getAttribute("href")));
  check(exLinks.length >= 6 && exLinks.every((h) => /^https:\/\/voyager\.online\/(contract|tx)\/0x[0-9a-f]{64}$/.test(h)) && detailLinks.length === 5 && detailLinks.includes("https://voyager.online/contract/" + STRK),
    "C1b explorer links are voyager.online/contract/0x… with a single slash (contract, creator, owner, payout, STRK): " + exLinks[0]);
  const det = await page.$$eval("#detailsList dt", (dts) => Object.fromEntries(dts.map((d) => [d.textContent, d.nextElementSibling.textContent])));
  check(Number(sup.maxPerWallet) > 0 && det["Per transaction"] === "Up to " + Math.min(20, Number(sup.maxPerWallet)), "C1c per-transaction limit never exceeds the wallet limit: " + det["Per transaction"]);
  const seo = await page.evaluate(() => ({ canonical: (document.querySelector('link[rel="canonical"]') || {}).href, robots: document.querySelector('meta[name="robots"]'), desc: document.querySelector('meta[name="description"]').content }));
  check(seo.canonical === "https://starkquanta.com/collection?c=" + sup.address && !seo.robots && seo.desc.startsWith("Mint Superposed NFTs"), "S1 collection page: canonical URL + description, indexable");
  check((await text(page, "#saleChip")) === "Live" && (await text(page, "#price")) === "44 STRK", "C2 live status and price");
  check((await text(page, "#cDesc")).includes("Second line"), "C3 description from on-chain data: URI");
  check((await page.locator("#cLinks a").count()) === 3, "C4 website / X / Discord links rendered");
  check((await page.getAttribute("#cLinks a >> nth=1", "href")) === "https://x.com/superposed", "C5 X handle becomes an https link");
  check((await text(page, "#bdFee")) === "2.2 STRK" && (await text(page, "#bdCreator")) === "41.8 STRK", "C6 fee breakdown 5% of 44");
  check((await text(page, "#mintBtn")) === "Connect wallet", "C7 mint button asks to connect");
  await page.waitForFunction(() => document.querySelectorAll("#galGrid .nft-card:not(.skeleton)").length === 3);
  check(true, "C8 gallery shows 3 minted tokens");

  await connectWallet(page);
  await page.waitForFunction(() => document.getElementById("mintBtn").textContent === "Mint 1");
  check((await text(page, "#walletLine")).includes("You minted 1 of 5"), "C9 wallet line shows minted_by and limit");
  check(!(await page.locator("#manageLink").isHidden()), "C10 owner sees Manage link");
  await page.click("#qtyPlus");
  check((await text(page, "#bdPay")) === "88 STRK", "C11 quantity 2 → 88 STRK");
  for (let i = 0; i < 10; i++) await page.click("#qtyPlus", { force: true });
  check((await text(page, "#qty")) === "4", "C12 quantity capped by wallet limit (5 - 1 minted = 4)");
  await page.click("#qtyMinus"); await page.click("#qtyMinus");
  await page.click("#mintBtn");
  await page.waitForFunction(() => document.getElementById("mintStatus").textContent.includes("Minted!"));
  const calls = chain.invokes.at(-1);
  check(calls.length === 2 && calls[0].entry_point === "approve" && same(calls[0].contract_address, STRK), "C13 multicall: approve on STRK first");
  check(same(calls[0].calldata[0], sup.address) && BigInt(calls[0].calldata[1]) === 88n * STRK_UNIT && BigInt(calls[0].calldata[2]) === 0n, "C14 exact approval 88 STRK to the collection");
  check(calls[1].entry_point === "mint" && same(calls[1].contract_address, sup.address) && BigInt(calls[1].calldata[0]) === 2n, "C15 mint(2) on the collection");
  check((await text(page, "#mintStatus")).includes("#4, #5"), "C16 success shows minted token ids from the Minted event");

  // Mint receipt with one-tap sharing
  await page.waitForSelector("#receiptDialog[open]");
  const rc = await page.evaluate(() => ({
    title: document.getElementById("rcptTitle").textContent,
    ids: document.getElementById("rcptIds").textContent,
    lines: [...document.querySelectorAll("#receiptDialog .receipt-lines dd")].map((d) => d.textContent),
    links: ["rcptX", "rcptTg"].map((id) => ({ href: document.getElementById(id).href, rel: document.getElementById(id).rel })),
    tx: document.querySelector("#receiptDialog .receipt-lines a").getAttribute("href"),
  }));
  const xu = new URL(rc.links[0].href), tu = new URL(rc.links[1].href);
  const shared = new URL(xu.searchParams.get("url"));
  check(rc.title === "Superposed" && rc.ids === "#4, #5" && rc.lines.slice(0, 3).join() === "88 STRK,83.6 STRK,4.4 STRK" && /^https:\/\/voyager\.online\/tx\/0x[0-9a-f]+$/.test(rc.tx),
    "RC1 receipt: name, token ids and the paid / creator / fee split from the Minted event " + rc.lines.join(" | "));
  check(xu.origin + xu.pathname === "https://x.com/intent/tweet" && xu.searchParams.get("text").includes("Superposed #4, #5 on @StarkQuanta") && same(shared.searchParams.get("c"), sup.address) && shared.searchParams.get("token") === "4",
    "RC2 Share on X: text and a link to token #4: " + xu.searchParams.get("text"));
  check(tu.origin + tu.pathname === "https://t.me/share/url" && tu.searchParams.get("url") === shared.href && tu.searchParams.get("text") === xu.searchParams.get("text") && rc.links.every((l) => l.rel.includes("noopener")),
    "RC3 Telegram: same link and text");
  await page.waitForSelector("#receiptDialog .receipt-media.loaded");
  const [dlR] = await Promise.all([page.waitForEvent("download"), page.click("#rcptPng")]);
  const pngR = fs.readFileSync(await dlR.path());
  check(dlR.suggestedFilename() === "superposed-4.png" && pngR.subarray(1, 4).toString() === "PNG" && pngR.readUInt32BE(16) === 1080 && pngR.readUInt32BE(20) === 1350,
    `RC4 Save image: 1080x1350 PNG (${pngR.length} bytes)`);
  fs.writeFileSync(path.join(SHOTS, "receipt-card.png"), pngR);
  await shot(page, "collection-receipt");
  await page.click("#rcptClose");
  await page.waitForSelector("#receiptDialog", { state: "detached" });
  await page.click("#mintStatus .linklike:last-child");
  await page.waitForSelector("#receiptDialog[open]");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#receiptDialog", { state: "detached" });
  check(true, "RC5 receipt closes, reopens from the status line and closes with Escape");
  await page.click("#mintStatus .linklike");
  await page.waitForFunction(() => document.getElementById("galMine").classList.contains("is-active") && document.querySelectorAll("#galGrid .nft-card:not(.skeleton)").length === 3);
  const mineIds = await page.$$eval("#galGrid .nft-card .id", (x) => x.map((y) => y.textContent));
  check(mineIds.join() === "#5,#4,#2", "C17 'Mine' tab: " + mineIds.join());
  await page.click('#galGrid .nft-card[data-id="4"]');
  await page.waitForFunction(() => document.getElementById("tdName").textContent === "Unrevealed");
  check((await text(page, "#tdOwner")).startsWith("You"), "C18 token dialog shows owner");
  await page.click("#tdClose");
  await shot(page, "collection-desktop");
  check(page.errors.length === 0, "C19 no console errors on collection page " + page.errors.join(" | "));
  await page.context().close();

  // Upcoming + unverified
  const p2 = await openPage(browser, chain);
  await p2.goto(BASE + "collection.html?c=" + chain.cols[1].address);
  await p2.waitForSelector("#banners .banner-warn");
  check((await text(p2, "#banners")).includes("Unverified collection"), "C20 unverified: red warning banner");
  await p2.waitForFunction(() => document.getElementById("saleChip").textContent === "Upcoming");
  check((await text(p2, "#countdown")).startsWith("Starts in"), "C21 upcoming: countdown");
  check((await p2.locator("#mintBtn").isDisabled()) && (await text(p2, "#mintBtn")) === "Not started yet", "C22 upcoming: mint disabled");
  await p2.waitForFunction(() => document.getElementById("cDesc").textContent === "Cats from IPFS.");
  check(true, "C23 profile JSON loaded from IPFS");
  await p2.context().close();

  // Hidden, wrong token, unknown address, hostile metadata
  const p3 = await openPage(browser, chain);
  await p3.goto(BASE + "collection.html?c=" + chain.cols[2].address);
  await p3.waitForSelector("#banners .banner-danger");
  await p3.waitForFunction(() => document.getElementById("mintBtn").textContent === "Minting disabled");
  check((await text(p3, "#banners")).includes("Removed by the platform") && (await p3.locator("#mintBtn").isDisabled()), "C24 hidden: removed banner + mint disabled");
  check((await p3.getAttribute('meta[name="robots"]', "content")) === "noindex", "S2 removed collection is noindex");
  await p3.goto(BASE + "collection.html?c=" + chain.cols[5].address);
  await p3.waitForFunction(() => document.getElementById("mintBtn").textContent === "Minting disabled");
  check((await text(p3, "#banners")).includes("official STRK"), "C25 wrong payment token: minting disabled");
  await p3.goto(BASE + "collection.html?c=" + NOT_A_COLLECTION);
  await p3.waitForSelector("#banners .banner-danger");
  check((await text(p3, "#banners")).includes("Not a collection of this launchpad") && (await p3.locator("#mint").isHidden()), "C26 unknown address: refused, no mint panel");
  await p3.goto(BASE + "collection.html?c=" + chain.cols[4].address);
  await p3.waitForFunction(() => document.getElementById("cName").textContent.includes("Evil"));
  await p3.waitForTimeout(500);
  check((await p3.locator("#cLinks a").count()) === 0, "C27 javascript:/http: links in metadata are dropped");
  check(await p3.evaluate(() => !window.__xss && !document.querySelector("#cName img") && !document.querySelector("script:not([src])")), "C28 hostile name/description rendered as text");
  check(p3.errors.length === 0, "C29 no console errors " + p3.errors.join(" | "));
  await p3.context().close();

  // Rejected signature
  const p4 = await openPage(browser, chain, { reject: true });
  await p4.goto(BASE + "collection.html?c=" + sup.address);
  await connectWallet(p4);
  await p4.waitForFunction(() => document.getElementById("mintBtn").textContent.startsWith("Mint"));
  await p4.click("#mintBtn");
  await p4.waitForFunction(() => document.getElementById("mintStatus").textContent.includes("cancelled"));
  check(!(await p4.locator("#mintBtn").isDisabled()), "C30 rejected signature: clear message, button usable again");
  await p4.context().close();

  // Mobile
  const m = await openPage(browser, chain, { mobile: true });
  await m.goto(BASE + "collection.html?c=" + sup.address);
  await m.waitForFunction(() => document.getElementById("cName").textContent === "Superposed");
  await m.waitForTimeout(500);
  await shot(m, "collection-mobile");
  check(!(await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), "C31 mobile: no horizontal overflow on collection page");
  await m.context().close();
}

// D. Create wizard
{
  const chain = makeChain();
  const page = await openPage(browser, chain);
  await page.goto(BASE + "create.html");
  await page.waitForFunction(() => document.getElementById("pvFeePct").textContent === "5%");
  await page.click("#createBtn");
  check((await text(page, "#createStatus")).includes("fix the highlighted"), "D1 empty form: submit refused");
  check((await text(page, "#eName")) === "Required." && (await text(page, "#eImage")) === "Required." && (await text(page, "#ePrice")) === "Required.", "D2 required fields flagged");
  await page.fill("#fPrice", "0");
  check((await text(page, "#ePrice")) === "Must be above 0.", "D3 price 0 rejected (no free mints)");
  await page.fill("#fPrice", "0.05");
  check((await text(page, "#ePrice")) === "Minimum is 0.1 STRK.", "D22 price below 0.1 STRK rejected (dust-price guard)");
  await page.fill("#fPrice", "0.1");
  check((await text(page, "#ePrice")) === "", "D23 0.1 STRK accepted");
  await page.fill("#fSupply", "100001");
  check((await text(page, "#eSupply")).includes("100,000"), "D4 supply above 100,000 rejected");
  await page.fill("#fRoyalty", "12");
  check((await text(page, "#eRoyalty")).includes("0 to 10"), "D5 royalty above 10% rejected");
  await page.fill("#fImage", "javascript:alert(1)");
  check((await text(page, "#eImage")).includes("ipfs://"), "D6 non-ipfs/https image rejected");
  await page.check('input[name="mode"][value="revealed"]');
  await page.fill("#fBaseUri", "ipfs://" + CID.meta);
  check((await text(page, "#eBaseUri")).includes("/"), "D7 base URI without trailing slash rejected");

  // Valid launch
  await page.check('input[name="mode"][value="hidden"]');
  await page.fill("#fName", "Nebula Drifters");
  await page.fill("#fSymbol", "neb");
  check((await page.inputValue("#fSymbol")) === "NEB", "D8 symbol upper-cased");
  await page.fill("#fDesc", "Ships lost between stars. Café naïve über ✨");
  await page.fill("#fImage", "ipfs://" + CID.img);
  await page.fill("#fWebsite", "https://nebula.example");
  await page.fill("#fX", "@nebula");
  await page.fill("#fPrice", "12.5");
  await page.fill("#fSupply", "777");
  await page.fill("#fLimit", "3");
  await page.fill("#fRoyalty", "2.5");
  await page.check('input[name="start"][value="later"]');
  await page.fill("#fStart", "2030-01-15T18:00");
  await page.check("#ack1");
  await page.check("#ack2");
  check((await text(page, "#pvYou")) === "11.875 STRK" && (await text(page, "#pvFee")) === "0.625 STRK", "D9 preview: creator share after 5% fee");
  await page.waitForFunction(() => document.querySelector("#pvMedia.loaded"));
  check(true, "D10 preview image loads");
  await shot(page, "create-desktop");

  await page.click("#createBtn");
  // Not connected yet → wallet dialog
  await page.waitForSelector("#walletDialog[open]");
  await page.click("#walletList button");
  await page.waitForFunction(() => document.getElementById("walletBtn").textContent.includes("…"));
  await page.click("#createBtn");
  await page.waitForSelector("dialog.dialog[open] >> text=Launch this collection?");
  const dlg = await text(page, "dialog.dialog[open]");
  check(dlg.includes("11.875 STRK") && dlg.includes("777") && dlg.includes("2.5%"), "D11 confirmation lists price split, supply and royalty");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForSelector("#successPanel:not([hidden])");
  const calls = chain.invokes.at(-1);
  check(calls.length === 1 && calls[0].entry_point === "create_collection" && same(calls[0].contract_address, FACTORY), "D12 one call: factory.create_collection");
  const cd = calls[0].calldata;
  const s = []; let k = 0;
  for (let j = 0; j < 5; j++) { const [v, n] = readBA(cd, k); s.push(v); k = n; }
  const profile = JSON.parse(Buffer.from(s[2].replace("data:application/json;base64,", ""), "base64").toString("utf8"));
  check(s[0] === "Nebula Drifters" && s[1] === "NEB" && s[4] === "", "D13 name / symbol / no base URI");
  check(profile.description === "Ships lost between stars. Café naïve über ✨" && profile.image === "ipfs://" + CID.img && profile.external_link === "https://nebula.example" && profile.x === "@nebula", "D14 on-chain profile JSON (UTF-8 safe)");
  const hidden = JSON.parse(Buffer.from(s[3].replace("data:application/json;base64,", ""), "base64").toString("utf8"));
  check(hidden.image === "ipfs://" + CID.img && hidden.name.includes("unrevealed"), "D15 auto placeholder metadata uses the collection image");
  const start = Math.floor(new Date("2030-01-15T18:00").getTime() / 1000);
  const expected = factoryCD.compile("create_collection", {
    params: {
      name: s[0], symbol: s[1], contract_uri: s[2], unrevealed_uri: s[3], base_uri: s[4],
      max_supply: cairo.uint256(777), mint_price: cairo.uint256(125n * 10n ** 17n), max_per_wallet: 3, mint_start: start, royalty_bps: 250, treasury: "0x0",
    },
  });
  check(expected.length === cd.length && expected.every((v, i) => BigInt(v) === BigInt(cd[i])), "D16 calldata identical to starknet.js encoding with the factory ABI");
  const newAddr = await text(page, "#newAddress");
  check(same(newAddr, chain.cols[6].address), "D17 success panel shows the new address from CollectionCreated");
  await page.click("#viewLink");
  await page.waitForFunction(() => document.getElementById("cName").textContent === "Nebula Drifters");
  await page.waitForFunction(() => document.getElementById("saleChip").textContent === "Upcoming");
  check((await text(page, "#price")) === "12.5 STRK", "D18 new collection page works");
  check(page.errors.length === 0, "D19 no console errors in the launch flow " + page.errors.join(" | "));
  await page.context().close();

  // Revealed-from-start + custom payout + paused factory
  const p2 = await openPage(browser, chain);
  await p2.goto(BASE + "create.html");
  await p2.fill("#fName", "Ready Set");
  await p2.fill("#fSymbol", "RDY");
  await p2.fill("#fImage", "https://example.org/img.png");
  await p2.check('input[name="mode"][value="revealed"]');
  await p2.fill("#fBaseUri", `ipfs://${CID.meta}/`);
  await p2.fill("#fPrice", "1");
  await p2.fill("#fSupply", "10");
  await p2.fill("#fLimit", "0");
  await p2.fill("#fTreasury", OTHER);
  await p2.check("#ack1"); await p2.check("#ack2");
  await connectWallet(p2);
  chain.platform.paused = true;
  await p2.click("#createBtn");
  await p2.waitForFunction(() => document.getElementById("createStatus").textContent.includes("paused"));
  check(true, "D20 paused factory: launch refused before signing");
  chain.platform.paused = false;
  await p2.click("#createBtn");
  await p2.click("dialog.dialog[open] .btn-primary");
  await p2.waitForSelector("#successPanel:not([hidden])");
  const c2 = chain.invokes.at(-1)[0].calldata;
  const bs = []; let q = 0;
  for (let j = 0; j < 5; j++) { const [v, n] = readBA(c2, q); bs.push(v); q = n; }
  check(bs[4] === `ipfs://${CID.meta}/` && same(c2.at(-1), OTHER) && BigInt(c2.at(-4)) === 0n, "D21 revealed mode sends base URI, custom payout wallet, unlimited wallet limit");
  await p2.context().close();
}

// E. Creator panel
{
  const chain = makeChain();
  const sup = chain.cols[0];
  sup.royaltyReceiver = PTREASURY; // differs from the payout wallet: the panel must read it, not guess it
  sup.royaltyBps = 750;
  const page = await openPage(browser, chain);
  await page.goto(BASE + "manage.html");
  await connectWallet(page);
  await page.waitForSelector("#myList .list-item");
  const items = await page.$$eval("#myList .list-item b", (x) => x.map((y) => y.textContent));
  check(items.length === 1 && items[0] === "Superposed", "E1 My collections lists the wallet's collections");
  await page.click("#myList .list-item");
  await page.waitForFunction(() => document.getElementById("mName").textContent === "Superposed");
  await page.waitForFunction(() => !document.getElementById("priceBtn").disabled);
  check((await page.inputValue("#priceInput")) === "44", "E2 price input prefilled");
  check((await page.inputValue("#pDesc")).includes("512 quantum"), "E3 profile prefilled from on-chain JSON");
  check(same(await page.inputValue("#royaltyAddr"), PTREASURY) && (await page.inputValue("#royaltyPct")) === "7.5", "E21 royalty receiver and rate read with ERC-2981 royalty_info(1, 10000)");
  check(!(await page.locator("#firstMintBox").isHidden()) && (await page.locator("#firstMintBtn").isDisabled()) && (await text(page, "#firstMintHint")).includes("already minted"), "E24 owner first mint shown to the owner but disabled once a token exists");
  await shot(page, "manage-desktop");

  await page.fill("#priceInput", "0");
  await page.click("#priceBtn");
  check((await text(page, "#priceStatus")).includes("cannot be 0"), "E4 price 0 refused in the panel");
  await page.fill("#priceInput", "0.05");
  await page.click("#priceBtn");
  check((await text(page, "#priceStatus")).includes("below 0.1 STRK") && !(await page.locator("dialog.dialog[open]").count()), "E22 price below 0.1 STRK refused in the panel");
  await page.fill("#priceInput", "55.5");
  await page.click("#priceBtn");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("priceStatus").textContent.startsWith("Done"));
  let c = chain.invokes.at(-1)[0];
  const exp = collectionCD.compile("set_mint_price", { new_price: cairo.uint256(555n * 10n ** 17n) });
  check(c.entry_point === "set_mint_price" && exp.every((v, i) => BigInt(v) === BigInt(c.calldata[i])), "E5 set_mint_price calldata matches ABI encoding");
  await page.waitForFunction(() => document.getElementById("priceInput").value === "55.5");
  check(sup.price === 555n * 10n ** 17n, "E6 panel reloads after the transaction");

  await page.fill("#supplyInput", "2");
  await page.click("#supplyBtn");
  check((await text(page, "#priceStatus")).includes("below the 3"), "E7 cannot reduce supply below minted");
  await page.fill("#supplyInput", "600");
  await page.click("#supplyBtn");
  check((await text(page, "#priceStatus")).includes("only go down"), "E8 cannot raise supply");

  await page.click("#pauseBtn");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("saleStatus").textContent.startsWith("Done"));
  await page.waitForSelector("#resumeBtn", { state: "visible" });
  check(!sup.saleActive && (await page.locator("#pauseBtn").isHidden()), "E9 pause sale");

  const invokesBefore = chain.invokes.length;
  const msgs = [];
  for (const a of ["0x0", sup.address, STRK, FACTORY]) {
    await page.fill("#royaltyAddr", a);
    await page.click("#royaltyBtn");
    msgs.push(await text(page, "#payoutStatus"));
  }
  check(msgs[0].includes("0x0") && msgs[1].includes("collection contract itself") && msgs[2].includes("STRK token") && msgs[3].includes("factory")
    && chain.invokes.length === invokesBefore && !(await page.locator("dialog.dialog[open]").count()), "E23 royalty receiver 0x0 / collection / STRK / factory refused before signing");
  await page.fill("#royaltyPct", "7.5");
  await page.fill("#royaltyAddr", OTHER);
  await page.click("#royaltyBtn");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("payoutStatus").textContent.startsWith("Done"));
  c = chain.invokes.at(-1)[0];
  const expR = collectionCD.compile("set_royalty", { receiver: OTHER, royalty_bps: 750 });
  check(c.entry_point === "set_royalty" && expR.every((v, i) => BigInt(v) === BigInt(c.calldata[i])), "E10 set_royalty calldata matches ABI encoding");

  await page.fill("#revealInput", "ipfs://" + CID.meta);
  await page.click("#revealBtn");
  check((await text(page, "#metaStatus")).includes("ending with"), "E11 reveal needs a trailing slash");
  await page.fill("#revealInput", `ipfs://${CID.meta}/`);
  await page.click("#revealBtn");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("metaStatus").textContent.startsWith("Done"));
  c = chain.invokes.at(-1)[0];
  const expV = collectionCD.compile("reveal", { base_uri: `ipfs://${CID.meta}/` });
  check(c.entry_point === "reveal" && expV.length === c.calldata.length && expV.every((v, i) => BigInt(v) === BigInt(c.calldata[i])), "E12 reveal ByteArray calldata matches ABI encoding");

  await page.click("#freezeBtn");
  check((await text(page, "#metaStatus")).includes("Type FREEZE"), "E13 freeze needs the typed confirmation");
  await page.fill("#freezeInput", "FREEZE");
  await page.click("#freezeBtn");
  await page.click("dialog.dialog[open] .btn-danger");
  await page.waitForFunction(() => document.getElementById("metaStatus").textContent.startsWith("Done"));
  await page.waitForFunction(() => document.getElementById("revealBtn").disabled);
  check(sup.frozen && (await page.locator("#hiddenBtn").isDisabled()) && (await page.locator("#freezeBtn").isDisabled()), "E14 frozen: reveal and placeholder locked");

  await page.fill("#pDesc", "New description");
  await page.fill("#pWebsite", "http://insecure.example");
  await page.click("#profileBtn");
  check((await text(page, "#profileStatus")).includes("https"), "E15 profile refuses http links");
  await page.fill("#pWebsite", "https://superposed.example");
  await page.click("#profileBtn");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("profileStatus").textContent.startsWith("Done"));
  const prof = JSON.parse(Buffer.from(sup.contractUri.replace("data:application/json;base64,", ""), "base64").toString("utf8"));
  check(prof.description === "New description" && prof.external_link === "https://superposed.example" && prof.name === "Superposed", "E16 profile saved as on-chain JSON");
  const html = await page.content();
  check(!/transfer_ownership|renounce/i.test(html) && !/transfer_ownership|renounce/i.test(fs.readFileSync(path.join(SITE, "manage.js"), "utf8").replace(/\/\*[\s\S]*?\*\//, "")), "E17 no ownership transfer / renounce in the creator panel");
  check(page.errors.length === 0, "E18 no console errors in the creator panel " + page.errors.join(" | "));
  await page.context().close();

  // Not the owner → read-only
  const p2 = await openPage(browser, chain);
  await p2.goto(BASE + "manage.html?c=" + chain.cols[1].address);
  await connectWallet(p2);
  await p2.waitForFunction(() => document.getElementById("banners").textContent.includes("Read-only"));
  check(await p2.locator("#priceBtn").isDisabled(), "E19 non-owner: read-only, buttons disabled");
  check(await p2.locator("#firstMintBox").isHidden(), "E25 non-owner: no owner first mint");
  await p2.goto(BASE + "manage.html?c=" + NOT_A_COLLECTION);
  await p2.waitForSelector(".banner-danger");
  check(true, "E20 unknown address refused in the creator panel");
  await p2.context().close();
}

// M. Owner first mint (#1): one atomic multicall
{
  const chain = makeChain();
  const START = NOW + 86400 * 3;
  const gen = chain.add({
    name: "StarkQuanta Genesis", symbol: "SQPQ", creator: ACCOUNT, owner: ACCOUNT, treasury: ACCOUNT, royaltyReceiver: ACCOUNT,
    verified: true, price: 33n * STRK_UNIT, supply: 3333n, minted: 0n, saleActive: false, mintStart: START,
  });
  const page = await openPage(browser, chain);
  await page.goto(BASE + "manage.html?c=" + gen.address);
  await connectWallet(page);
  await page.waitForFunction(() => document.getElementById("mName").textContent === "StarkQuanta Genesis");
  await page.waitForFunction(() => !document.getElementById("firstMintBtn").disabled);
  check(!(await page.locator("#firstMintBox").isHidden()), "M1 owner sees Mint #1 while nothing is minted");
  await page.locator("#salePanel").screenshot({ path: path.join(SHOTS, "manage-first-mint.png") });
  await page.click("#firstMintBtn");
  await page.waitForSelector("dialog.dialog[open] >> text=Mint #1 as the owner?");
  const dlg = await text(page, "dialog.dialog[open]");
  check(dlg.includes("33 STRK (normal paid mint, exact approval for 1 NFT)") && dlg.includes("1.65 STRK platform fee") && dlg.includes("31.35 STRK to the payout wallet")
    && dlg.includes("unlocks the sale, mints token #1") && dlg.includes("Nobody can mint in between"), "M2 confirmation: exact 33 STRK paid mint, fee split, atomic unlock → mint → lock explained");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("saleStatus").textContent.startsWith("Done"));
  const calls = chain.invokes.at(-1);
  const eps = calls.map((x) => x.entry_point).join(",");
  check(chain.invokes.length === 1 && eps === "set_sale_active,set_mint_start,approve,mint,set_mint_start,set_sale_active", "M3 one transaction: resume → open start → approve → mint → restore start → pause: " + eps);
  const enc = (fn, args) => collectionCD.compile(fn, args).map((v) => BigInt(v));
  const eq = (call, fn, args) => { const e = enc(fn, args); return e.length === call.calldata.length && e.every((v, i) => v === BigInt(call.calldata[i])); };
  check(calls.every((x, i) => i === 2 || same(x.contract_address, gen.address))
    && eq(calls[0], "set_sale_active", { active: true }) && eq(calls[1], "set_mint_start", { mint_start: 0 })
    && eq(calls[3], "mint", { quantity: 1 }) && eq(calls[4], "set_mint_start", { mint_start: START }) && eq(calls[5], "set_sale_active", { active: false }), "M4 calldata matches the collection ABI and restores the exact previous start time");
  check(same(calls[2].contract_address, STRK) && same(calls[2].calldata[0], gen.address) && BigInt(calls[2].calldata[1]) === 33n * STRK_UNIT && BigInt(calls[2].calldata[2]) === 0n, "M5 exact approval: 33 STRK to the collection, for 1 NFT");
  check(same(gen.owners.get(1), ACCOUNT) && gen.minted === 1n && !gen.saleActive && gen.mintStart === START, "M6 token #1 belongs to the owner and the sale is locked again");
  await page.waitForFunction(() => document.getElementById("firstMintBtn").disabled);
  check((await text(page, "#firstMintHint")).includes("already minted"), "M7 Mint #1 disabled after the first token exists");
  check(page.errors.length === 0, "M8 no console errors in the owner first mint " + page.errors.join(" | "));
  await page.context().close();

  // Sale already open: just a normal paid mint of #1
  const open = chain.add({ name: "Open Drop", symbol: "OPEN", creator: ACCOUNT, owner: ACCOUNT, treasury: ACCOUNT, price: 2n * STRK_UNIT, minted: 0n, saleActive: true, mintStart: 0 });
  const p2 = await openPage(browser, chain);
  await p2.goto(BASE + "manage.html?c=" + open.address);
  await connectWallet(p2);
  await p2.waitForFunction(() => document.getElementById("mName").textContent === "Open Drop" && !document.getElementById("firstMintBtn").disabled);
  await p2.click("#firstMintBtn");
  await p2.waitForSelector("dialog.dialog[open] >> text=Mint #1 as the owner?");
  check((await text(p2, "dialog.dialog[open]")).includes("already open"), "M9 open sale: the dialog says it is a plain paid mint");
  await p2.click("dialog.dialog[open] .btn-primary");
  await p2.waitForFunction(() => document.getElementById("saleStatus").textContent.startsWith("Done"));
  check(chain.invokes.at(-1).map((x) => x.entry_point).join(",") === "approve,mint" && same(open.owners.get(1), ACCOUNT), "M10 open sale: only approve + mint(1), no lock changes");
  await p2.context().close();
}

// T. Creator Studio: provably fair Genesis shuffle
{
  const chain = makeChain();
  const page = await openPage(browser, chain);
  await page.goto(BASE + "tools.html#zip");
  await page.waitForSelector("#panelZip:not([hidden])");
  check((await page.locator("#zSeedBox").isHidden()) && (await page.locator("#zUnrevealedBtn").isHidden()) && !(await page.locator("#genesisVerifyPanel").isHidden()), "T1 default mode: Genesis controls hidden, Verify panel always available");
  await page.check('input[name="zMode"][value="pq-genesis"]');
  check(!(await page.locator("#zSeedBox").isHidden()) && !(await page.locator("#zUnrevealedBtn").isHidden()) && (await text(page, "#zGenesisWarn")).includes("Do not upload metadata before the mint ends"), "T2 Genesis mode: seed field, separate unrevealed.json button, no-early-upload warning");
  const IMG = "ipfs://bafybeigenesisimagesfolder000000000000000000000000/";
  await page.fill("#zImgBase", IMG);

  const [dl1] = await Promise.all([page.waitForEvent("download"), page.click("#zUnrevealedBtn")]);
  const unrev = JSON.parse(fs.readFileSync(await dl1.path(), "utf8"));
  check(dl1.suggestedFilename() === "unrevealed.json" && unrev.image === IMG + "unrevealed.png" && !unrev.attributes, "T3 unrevealed.json downloads on its own (placeholder only, no tier data)");

  // An upper-case block hash without its leading zero: must be normalized.
  const SEED_IN = "0x5C1AB9A3E1F37D6C0B7C2F9A4D8E6B1F0A3C5E7D9B2F4A6C8E0D1B3F5A7C9E1";
  const SEED = "0x05c1ab9a3e1f37d6c0b7c2f9a4d8e6b1f0a3c5e7d9b2f4a6c8e0d1b3f5a7c9e1";
  const ref = refGenesis(SEED);
  await page.fill("#zSeed", SEED_IN);
  const [dl2] = await Promise.all([page.waitForEvent("download"), page.click("#zDownloadBtn")]);
  const zip = readStoreZip(fs.readFileSync(await dl2.path()));
  const names = [...zip.keys()];
  check(dl2.suggestedFilename() === "starkquanta-genesis-metadata.zip" && names.length === 3333 && names.every((n, i) => n === "metadata/" + (i + 1)) && !names.some((n) => /unrevealed|\.json$/.test(n)),
    "T4 ZIP holds exactly metadata/1..3333 (extensionless) and NOT unrevealed.json");
  const metas = names.map((n) => JSON.parse(zip.get(n).toString("utf8")));
  const counts = {};
  for (const m of metas) { const sch = m.attributes.find((a) => a.trait_type === "Scheme").value; counts[sch] = (counts[sch] || 0) + 1; }
  check(GENESIS_TIERS.every(([name, , n]) => counts[name] === n), "T5 exact tier counts 1333 / 900 / 600 / 367 / 133: " + JSON.stringify(counts));
  check(metas.every((m, i) => m.name === `${ref.deck[i].name} #${i + 1}` && m.image === IMG + ref.deck[i].slug + ".png"), "T6 every token matches an independent Node implementation of the published SHA-256-CTR shuffle");
  const st = await text(page, "#zStatus");
  check(st.includes("Seed: " + SEED) && st.includes("Fingerprint: " + ref.fingerprint) && st.includes("NOT inside"), "T7 status shows the normalized seed and the shuffle fingerprint");

  // Same seed written differently: identical files (determinism + normalization)
  await page.fill("#zSeed", SEED.toLowerCase());
  const [dl3] = await Promise.all([page.waitForEvent("download"), page.click("#zDownloadBtn")]);
  const zip2 = readStoreZip(fs.readFileSync(await dl3.path()));
  check(names.every((n) => zip2.get(n) && zip2.get(n).equals(zip.get(n))), "T8 same seed in another form gives byte-identical metadata");

  // Verify Token ID (filled with the build seed)
  check((await page.inputValue("#gvSeed")) === SEED, "T9 verifier is prefilled with the seed just used");
  await page.fill("#gvToken", "42");
  await page.click("#gvBtn");
  await page.waitForFunction(() => document.getElementById("gvStatus").textContent.startsWith("Token #42"));
  const gv = await text(page, "#gvResult");
  check((await text(page, "#gvStatus")).includes(ref.deck[41].name) && gv.includes(ref.fingerprint) && gv.includes(SEED), "T10 Verify Token ID: #42 is " + ref.deck[41].name + ", with seed and fingerprint shown");
  await page.fill("#gvToken", "3333");
  await page.waitForFunction(() => document.getElementById("gvStatus").textContent.startsWith("Token #3333"));
  check((await text(page, "#gvStatus")).includes(ref.deck[3332].name), "T11 Verify Token ID updates as you type (#3333)");
  await page.fill("#gvToken", "3334");
  await page.waitForFunction(() => document.getElementById("gvStatus").textContent.includes("1 to 3,333"));
  await page.fill("#gvToken", "7");
  await page.fill("#gvSeed", "0xZZ");
  await page.waitForFunction(() => document.getElementById("gvStatus").textContent.includes("hex digits"));
  check(await page.locator("#gvResult").isHidden(), "T12 out-of-range token ID and malformed seed are refused");

  // A text seed works the same way in the browser and in Node
  await page.fill("#gvSeed", "StarkQuanta Genesis test seed");
  await page.waitForFunction(() => document.getElementById("gvStatus").textContent.startsWith("Token #7"));
  check((await text(page, "#gvStatus")).includes(refGenesis("StarkQuanta Genesis test seed").deck[6].name), "T13 text seeds give the same result in browser and Node");

  // Empty seed: a random one is generated, shown and kept
  await page.fill("#zSeed", "");
  const [dl4] = await Promise.all([page.waitForEvent("download"), page.click("#zDownloadBtn")]);
  const rnd = await page.inputValue("#zSeed");
  const zip3 = readStoreZip(fs.readFileSync(await dl4.path()));
  const rndCounts = {};
  for (const [, b] of zip3) { const sch = JSON.parse(b.toString("utf8")).attributes[0].value; rndCounts[sch] = (rndCounts[sch] || 0) + 1; }
  check(/^0x[0-9a-f]{64}$/.test(rnd) && (await text(page, "#zStatus")).includes("Random seed") && zip3.size === 3333 && GENESIS_TIERS.every(([name, , n]) => rndCounts[name] === n), "T14 empty seed: random seed generated, shown and reusable; counts still exact");
  check(!/Math\.random/.test(fs.readFileSync(path.join(SITE, "ipfs-tools.js"), "utf8")), "T15 no Math.random in the Genesis tools");
  check(page.errors.length === 0, "T16 no console errors in Creator Studio " + page.errors.join(" | "));
  await shot(page, "tools-genesis");
  await page.context().close();
}

// F. Platform admin
{
  const chain = makeChain();
  const page = await openPage(browser, chain, { account: PLATFORM_OWNER });
  await page.goto(BASE + "platform.html");
  await page.waitForSelector("#rows tr");
  check((await page.locator("#feeBtn").isDisabled()), "F1 disconnected: read-only");
  await connectWallet(page);
  await page.waitForFunction(() => !document.getElementById("feeBtn").disabled);
  check((await page.$$eval("#rows tr", (x) => x.length)) === 6, "F2 table lists every collection (hidden too)");
  await shot(page, "platform-desktop");
  await page.fill("#feeInput", "12");
  await page.click("#feeBtn");
  check((await text(page, "#feeStatus")).includes("10%"), "F3 fee above 10% refused");
  await page.fill("#feeInput", "8");
  await page.click("#feeBtn");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("feeStatus").textContent.startsWith("Done"));
  let c = chain.invokes.at(-1)[0];
  check(c.entry_point === "set_platform_fee_bps" && BigInt(c.calldata[0]) === 800n && chain.platform.feeBps === 800, "F4 set_platform_fee_bps(800)");
  await page.fill("#treasuryInput", STRK);
  await page.click("#treasuryBtn");
  check((await text(page, "#treasuryStatus")).includes("cannot receive"), "F5 STRK token refused as treasury");
  const row = page.locator("#rows tr", { hasText: "Cyber Cats" });
  await row.locator("button", { hasText: "Verify" }).click();
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("rowStatus").textContent.startsWith("Done"));
  c = chain.invokes.at(-1)[0];
  check(c.entry_point === "set_verified" && same(c.calldata[0], chain.cols[1].address) && BigInt(c.calldata[1]) === 1n && chain.cols[1].verified, "F6 verify a collection");
  await page.locator("#rows tr", { hasText: "Evil" }).locator("button", { hasText: "Remove" }).click();
  await page.click("dialog.dialog[open] .btn-danger");
  await page.waitForFunction(() => document.getElementById("rowStatus").textContent.startsWith("Done") && document.querySelectorAll("#rows .chip-danger").length === 2);
  check(chain.cols[4].hidden, "F7 remove (hide) a collection");
  await page.click("#pauseBtn");
  await page.click("dialog.dialog[open] .btn-danger");
  await page.waitForFunction(() => document.getElementById("pauseStatus").textContent.startsWith("Done"));
  await page.waitForSelector("#resumeBtn", { state: "visible" });
  check(chain.platform.paused, "F8 pause new launches");
  const html = await page.content();
  check(!/transfer_ownership|renounce/i.test(html), "F9 no ownership transfer / renounce in the platform panel");
  check(page.errors.length === 0, "F10 no console errors in the platform panel " + page.errors.join(" | "));
  await page.context().close();

  // Someone else → read-only
  const p2 = await openPage(browser, chain, { account: OTHER });
  await p2.goto(BASE + "platform.html");
  await connectWallet(p2);
  await p2.waitForFunction(() => document.getElementById("banners").textContent.includes("not the platform owner"));
  check(await p2.locator("#feeBtn").isDisabled(), "F11 non-owner: platform settings read-only");
  await p2.context().close();
}

// G. RPC outage
{
  const chain = makeChain();
  chain.rpcDown = true;
  const page = await openPage(browser, chain);
  await page.goto(BASE + "index.html");
  await page.waitForFunction(() => document.getElementById("msg").textContent.includes("could not be reached"));
  check(true, "G1 RPC outage: clear message on home");
  await page.goto(BASE + "collection.html?c=" + chain.cols[0].address);
  await page.waitForFunction(() => document.getElementById("banners").textContent.includes("Network unreachable"));
  check(true, "G2 RPC outage: clear message on collection page");
  await page.context().close();
}

// G3-G4. Primary RPC answers single calls but hangs on JSON-RPC batch arrays (PublicNode regression)
{
  const chain = makeChain();
  chain.cols[0].minted = 10n;
  for (let k = 1; k <= 10; k++) chain.cols[0].owners.set(k, k === 2 ? ACCOUNT : OTHER);
  const page = await openPage(browser, chain);
  let hangBatchHits = 0;
  const releasePending = [];
  await page.route(/\/config\.js$/, (r) => r.fulfill({
    contentType: "text/javascript",
    body: configJs(FACTORY).replace('mainnet: ["https://rpc.test/mainnet"]', 'mainnet: ["https://rpc.test/hang-batch", "https://rpc.test/ok"]'),
  }));
  await page.route("https://rpc.test/hang-batch", async (route) => {
    const body = JSON.parse(route.request().postData());
    if (Array.isArray(body)) {
      hangBatchHits++;
      await new Promise((r) => releasePending.push(r));
      try { await route.abort(); } catch (_) {}
      return;
    }
    return route.fallback();
  });

  await page.goto(BASE + "index.html");
  await page.waitForFunction(() => document.querySelectorAll("#featuredGrid a.c-card").length === 1 && document.querySelectorAll("#grid a.c-card").length >= 4, null, { timeout: 6000 });
  check((await text(page, "#featuredGrid h3")) === "Superposed" && hangBatchHits === 1 && !page.errors.length,
    `G3 home loads featured and full grid despite primary hanging on batches (hangBatchHits=${hangBatchHits})`);

  hangBatchHits = 0;
  await page.goto(BASE + "collection.html?c=" + chain.cols[0].address);
  await page.waitForFunction(() => document.getElementById("cName").textContent === "Superposed" && document.querySelectorAll("#galGrid .owner").length === 10 && [...document.querySelectorAll("#galGrid .owner")].every((n) => n.textContent.trim().length > 0), null, { timeout: 6000 });
  const hitsAfterGallery = hangBatchHits;
  await connectWallet(page);
  await page.click("#galMine");
  await page.waitForFunction(() => document.getElementById("galMineCount").textContent === "(1)", null, { timeout: 6000 });
  check(hitsAfterGallery === 1 && hangBatchHits === 1 && !page.errors.length,
    `G4 collection gallery hedges batch timeout to healthy node and caches unhealthy batch node (hits=${hangBatchHits})`);

  releasePending.forEach((r) => r());
  await page.context().close();
}

// H. Selectors used by the site match starknet.js
{
  const lib = fs.readFileSync(path.join(SITE, "lib.js"), "utf8");
  const block = lib.slice(lib.indexOf("const SEL = {"), lib.indexOf("};", lib.indexOf("const SEL = {")));
  const pairs = [...block.matchAll(/(\w+): "(0x[0-9a-f]+)"/g)];
  const bad = pairs.filter(([, n, v]) => !same(hash.getSelectorFromName(n), v)).map(([, n]) => n);
  check(pairs.length >= 19 && bad.length === 0 && !block.includes("default_royalty") && block.includes("royalty_info"), `H1 ${pairs.length} selectors in lib.js match starknet.js (royalty via ERC-2981 royalty_info) ${bad.join(",")}`);
}

// L. Creator Studio: Generative Layer Builder (site/generative.js)
{
  const GROOT = fs.mkdtempSync(path.join(os.tmpdir(), "sq-gen-"));
  const layersDir = makeLayerFolder(path.join(GROOT, "Test_Cats"));
  const flatDir = path.join(GROOT, "Flat");
  fs.mkdirSync(flatDir);
  fs.writeFileSync(path.join(flatDir, "a.png"), pngRGBA(8, 8, () => [1, 2, 3, 255]));
  const IMG_CID = "bafybeigenerativeimages0000000000000000000000000000000";
  const META_CID = "bafybeigenerativemetadata00000000000000000000000000000";

  const settled = (btn) => (id) => {
    const st = document.getElementById("genStatus");
    return /\b(ok|err)\b/.test(st.className) && !document.getElementById(id).disabled;
  };
  const genWait = (page, btn) => page.waitForFunction(settled(btn), btn, { timeout: 60000 });
  const loadLayers = async (page, dir) => {
    await page.setInputFiles("#genFolder", dir);
    await page.waitForFunction(() => /\b(ok|err)\b/.test(document.getElementById("genStatus").className) && !document.getElementById("genFolder").disabled, null, { timeout: 30000 });
  };
  const statusOf = (page, id) => page.evaluate((i) => ({ cls: document.getElementById(i).className, text: document.getElementById(i).textContent }), id);

  const chain = makeChain();
  const page = await openPage(browser, chain);
  const pinCalls = [];
  await page.route("https://api.pinata.cloud/pinning/pinFileToIPFS", async (route) => {
    const req = route.request();
    const body = req.postDataBuffer() || Buffer.alloc(0);
    const names = [...body.toString("latin1").matchAll(/filename="([^"]+)"/g)].map((m) => m[1]);
    pinCalls.push({ names, body: body.toString("latin1"), auth: req.headers()["authorization"] });
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ IpfsHash: pinCalls.length === 1 ? IMG_CID : META_CID }) });
  });
  await page.goto(BASE + "tools.html#gen");
  await page.waitForSelector("#panelGen:not([hidden])");
  check((await page.getAttribute("#tabGen", "aria-selected")) === "true" && (await page.locator("#genFolder").getAttribute("webkitdirectory")) !== null && (await page.locator("#panelZip").isHidden()),
    "L1 tools.html#gen opens the Generative tab with a folder picker");

  await loadLayers(page, flatDir);
  let st = await statusOf(page, "genStatus");
  check(st.cls.includes("err") && st.text.includes("not in layer subfolders") && (await page.locator("#genLayersBox").isHidden()), "L2 a folder without layer subfolders is refused with a clear message");

  await loadLayers(page, layersDir);
  const layerNames = await page.$$eval("#genLayers .gen-layer-info b", (x) => x.map((y) => y.textContent));
  const rows = await page.$$eval("#genLayers .gen-layer-info span", (x) => x.map((y) => y.textContent));
  const warns = await page.$$eval("#genWarnings li", (x) => x.map((y) => y.textContent));
  check(layerNames.join() === "Background,Eyes,Hat" && rows[2].startsWith("2 traits (1 off)") && (await text(page, "#genSummary")) === "3 layers · 7 trait images · 8 unique combinations · images 64×64",
    "L3 layer folders read in name order, number prefixes dropped, #0 traits off: " + layerNames.join() + " | " + (await text(page, "#genSummary")));
  check(warns.length === 2 && warns[0].includes("directly in the main folder") && warns[1].includes("not PNG") && (await page.inputValue("#genCount")) === "8" && (await page.inputValue("#genName")) === "Test Cats" && (await text(page, "#genNameHint")).includes("Test Cats #1"),
    "L4 stray files reported, count capped at the 8 possible combinations, name from the folder: " + warns.join(" / "));

  await page.fill("#genCount", "9");
  await page.fill("#genSeed", "seed-A");
  await page.click("#genPreviewBtn");
  await genWait(page, "genPreviewBtn");
  st = await statusOf(page, "genStatus");
  check(st.cls.includes("err") && st.text.includes("only 8 unique combinations"), "L5 asking for more NFTs than unique combinations is refused");

  await page.fill("#genCount", "8");
  await page.click("#genPreviewBtn");
  await genWait(page, "genPreviewBtn");
  const thumbs = await page.$$eval("#genPreview img", (x) => x.map((i) => i.getAttribute("src")));
  const rarity = await page.$$eval("#genRarity .gen-rarity-layer", (ls) => ls.map((l) => ({ layer: l.querySelector("b").textContent, rows: [...l.querySelectorAll("li")].map((li) => [li.dataset.trait, Number(li.querySelector(".mono").textContent.split(" ")[0])]) })));
  check(thumbs.length === 8 && thumbs.every((u) => u.startsWith("data:image/png;base64,")) && (await text(page, "#genStatus")).includes("Seed: seed-A"),
    "L6 Preview shows 8 thumbnails as data: images (strict CSP safe)");
  check(rarity.length === 3 && rarity.every((l) => l.rows.reduce((s2, [, n]) => s2 + n, 0) === 8) && !rarity.some((l) => l.rows.some(([t]) => t === "Off")) && (await text(page, "#genRarity")).includes("None (no trait)"),
    "L7 rarity table: every layer adds up to 8, #0 trait never used, None shown as no trait");

  await page.fill("#genDesc", "Layered cats.");
  await page.click("#genBuildBtn");
  await genWait(page, "genBuildBtn");
  check((await page.locator("#genOutput").isVisible()) && (await text(page, "#genOutSummary")).startsWith("8 NFTs · 64 × 64 PNG · 8 image files") && (await page.locator("#genProgress").isHidden()),
    "L8 Generate renders 8 unique PNGs and opens the publish step: " + (await text(page, "#genOutSummary")));

  // No Pinata key yet: same-tab link to the IPFS Upload tab, and the generated collection survives the round trip.
  await page.click("#genImagesUploadBtn");
  await page.waitForFunction(() => document.getElementById("genImagesStatus").className.includes("err"));
  const noKey = await page.$eval("#genImagesStatus a", (a) => [a.getAttribute("href"), a.getAttribute("target")]);
  await page.click("#genImagesStatus a");
  await page.waitForSelector("#panelUpload:not([hidden])");
  await page.fill("#pinataJwt", "eyJ.test.jwt");
  await page.click("#saveJwtBtn");
  await page.click("#tabGen");
  check(noKey[0] === "#upload" && noKey[1] === null && pinCalls.length === 0 && (await page.locator("#genOutput").isVisible()),
    "L9 without a Pinata key: same-tab link to IPFS Upload, nothing sent, generated collection kept");

  await page.click("#genImagesUploadBtn");
  await page.waitForFunction(() => /\b(ok|err)\b/.test(document.getElementById("genImagesStatus").className) && !document.getElementById("genImagesUploadBtn").disabled);
  const imgNames = pinCalls[0] ? pinCalls[0].names : [];
  check(pinCalls.length === 1 && pinCalls[0].auth === "Bearer eyJ.test.jwt" && imgNames.length === 8 && imgNames.every((n) => /^Test-Cats-images\/[0-9a-f]{16}\.png$/.test(n)) && (await page.inputValue("#genImagesUri")) === `ipfs://${IMG_CID}/`,
    "L10 images pinned as one folder of content-hashed names (no token order): " + imgNames.slice(0, 2).join(", "));

  const [dlI] = await Promise.all([page.waitForEvent("download"), page.click("#genImagesZipBtn")]);
  const izip = readStoreZip(fs.readFileSync(await dlI.path()));
  const izNames = [...izip.keys()];
  check(dlI.suggestedFilename() === "Test-Cats-images.zip" && izNames.length === 8 && izNames.every((n) => n === "images/" + crypto.createHash("sha256").update(izip.get(n)).digest("hex").slice(0, 16) + ".png")
    && izNames.map((n) => n.slice(7)).sort().join() === imgNames.map((n) => n.split("/")[1]).sort().join(),
    "L11 images ZIP: each file named by the SHA-256 of its bytes (CRCs checked), same files as pinned");

  const [dlM] = await Promise.all([page.waitForEvent("download"), page.click("#genMetaZipBtn")]);
  const mzip = readStoreZip(fs.readFileSync(await dlM.path()));
  const mNames = [...mzip.keys()];
  const metas = mNames.map((n) => JSON.parse(mzip.get(n).toString("utf8")));
  const traitsOf = (m) => Object.fromEntries(m.attributes.map((a) => [a.trait_type, a.value]));
  const combos = new Set(metas.map((m) => JSON.stringify(m.attributes)));
  check(dlM.suggestedFilename() === "Test-Cats-metadata.zip" && mNames.length === 8 && mNames.every((n, i) => n === "metadata/" + (i + 1)) && metas.every((m, i) => m.name === `Test Cats #${i + 1}` && m.description === "Layered cats." && m.image.startsWith(`ipfs://${IMG_CID}/`) && izip.has("images/" + m.image.split("/").pop())),
    "L12 metadata ZIP: metadata/1..8 with no .json, names, description and working image links");
  check(combos.size === 8 && metas.every((m) => { const t = traitsOf(m); return t.Background && t.Hat && t.Hat !== "Off" && (t.Eyes === undefined || t.Eyes === "Green") && !Object.values(t).includes("None"); }),
    "L13 all 8 trait combinations unique; None leaves the trait out; #0 never used");

  // Every image really shows its traits: decode each PNG in the browser and read pixels.
  const imgs = metas.map((m) => izip.get("images/" + m.image.split("/").pop()).toString("base64"));
  const px = await page.evaluate(async (list) => {
    const out = [];
    for (const b64 of list) {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const c = document.createElement("canvas");
      c.width = bmp.width; c.height = bmp.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      const at = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data).join();
      out.push({ w: bmp.width, h: bmp.height, bg: at(60, 60), eyes: at(15, 15), hat: at(47, 15) });
    }
    return out;
  }, imgs);
  const pixOk = metas.every((m, i) => {
    const t = traitsOf(m), p = px[i];
    return p.w === 64 && p.h === 64 && p.bg === GEN_COLORS[t.Background].join() && p.eyes === (t.Eyes ? GEN_COLORS.Green : GEN_COLORS[t.Background]).join() && p.hat === GEN_COLORS[t.Hat].join();
  });
  check(pixOk, "L14 pixels match the metadata for every token (layers stacked bottom to top)");

  await page.click("#genMetaUploadBtn");
  await page.waitForFunction(() => /\b(ok|err)\b/.test(document.getElementById("genMetaStatus").className) && !document.getElementById("genMetaUploadBtn").disabled);
  const mCall = pinCalls[1] || { names: [], body: "" };
  const launch = new URL(await page.getAttribute("#genLaunchLink", "href"), BASE);
  check(mCall.names.join() === [1, 2, 3, 4, 5, 6, 7, 8].map((i) => "Test-Cats-metadata/" + i).join() && mCall.body.includes(`"image": "ipfs://${IMG_CID}/`) && (await text(page, "#genMetaCid")) === `ipfs://${META_CID}/`,
    "L15 metadata pinned as files 1..8 pointing at the pinned images");
  check(launch.pathname.endsWith("/create.html") && launch.searchParams.get("name") === "Test Cats" && launch.searchParams.get("supply") === "8" && launch.searchParams.get("base") === `ipfs://${META_CID}/`
    && launch.searchParams.get("image") === metas[0].image && launch.searchParams.get("desc") === "Layered cats.",
    "L16 Launch link pre-fills name, supply, description, cover image and the metadata base URI");
  check(page.errors.length === 0, "L17 no console errors in the Generative tab " + page.errors.join(" | "));

  // Weighting, prefix stability and file-name parsing, straight from the engine.
  const eng = await page.evaluate(async () => {
    const G = window.LPGen;
    const layers = [
      { name: "Kind", traits: [{ name: "Common", weight: 90 }, { name: "Rare", weight: 10 }, { name: "Never", weight: 0 }] },
      { name: "Id", traits: Array.from({ length: 20000 }, (_, k) => ({ name: "T" + k, weight: 1 })) },
    ];
    const big = await G.planCollection(layers, 2000, "weights");
    const small = await G.planCollection(layers, 12, "weights");
    const again = await G.planCollection(layers, 2000, "weights");
    const other = await G.planCollection(layers, 2000, "other-seed");
    return {
      common: big.counts[0][0] / 2000, never: big.counts[0][2],
      prefix: JSON.stringify(small.combos) === JSON.stringify(big.combos.slice(0, 12)),
      same: JSON.stringify(again.combos) === JSON.stringify(big.combos),
      differs: JSON.stringify(other.combos) !== JSON.stringify(big.combos),
      unique: new Set(big.combos.map((c) => c.join("."))).size,
      parse: [G.parseTraitFile("Blue Sky#20.png"), G.parseTraitFile("Crown#0.5.webp"), G.parseTraitFile("Plain.PNG"), G.parseTraitFile("notes.txt")],
      names: [G.layerDisplayName("1_Background"), G.layerDisplayName("02 - Eyes"), G.layerDisplayName("3D Glasses")],
    };
  });
  check(eng.common > 0.86 && eng.common < 0.94 && eng.never === 0 && eng.unique === 2000, `L18 weights respected (Common#90 vs Rare#10 → ${(eng.common * 100).toFixed(1)}% common), #0 never drawn, all unique`);
  check(eng.prefix && eng.same && eng.differs, "L19 same seed → same collection; a preview is always the start of the full collection; another seed → another collection");
  check(JSON.stringify(eng.parse) === JSON.stringify([{ name: "Blue Sky", weight: 20 }, { name: "Crown", weight: 0.5 }, { name: "Plain", weight: 1 }, null]) && eng.names.join() === "Background,Eyes,3D Glasses",
    "L20 file names: Trait#weight parsing and layer folder prefixes");

  // Changing the drawing order invalidates the generated files.
  await page.click('#genLayers li:first-child button[aria-label^="Move Background forward"]');
  check((await page.locator("#genOutput").isHidden()) && (await page.$$eval("#genLayers .gen-layer-info b", (x) => x.map((y) => y.textContent))).join() === "Eyes,Background,Hat",
    "L21 reordering layers hides the old output (it no longer matches)");
  await page.context().close();

  // A fresh page with the same folder and seed rebuilds exactly the same metadata.
  const p2 = await openPage(browser, chain);
  await p2.goto(BASE + "tools.html#gen");
  await p2.waitForSelector("#panelGen:not([hidden])");
  await loadLayers(p2, layersDir);
  await p2.fill("#genSeed", "seed-A");
  await p2.fill("#genDesc", "Layered cats.");
  await p2.click("#genBuildBtn");
  await genWait(p2, "genBuildBtn");
  await p2.fill("#genImagesUri", `ipfs://${IMG_CID}`);
  const [dl2] = await Promise.all([p2.waitForEvent("download"), p2.click("#genMetaZipBtn")]);
  const metas2 = [...readStoreZip(fs.readFileSync(await dl2.path())).values()].map((b) => JSON.parse(b.toString("utf8")));
  check(JSON.stringify(metas2) === JSON.stringify(metas) && (await p2.inputValue("#genImagesUri")) === `ipfs://${IMG_CID}/`,
    "L22 rebuilding with the same layers and seed gives byte-identical metadata (and a typed CID link is normalized)");
  await p2.context().close();

  // Phone layout: no horizontal overflow with layers, preview and publish step on screen.
  const pm = await openPage(browser, chain, { mobile: true });
  await pm.goto(BASE + "tools.html#gen");
  await pm.waitForSelector("#panelGen:not([hidden])");
  await loadLayers(pm, layersDir);
  await pm.click("#genBuildBtn");
  await genWait(pm, "genBuildBtn");
  const overflow = await pm.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await pm.screenshot({ path: path.join(SHOTS, "tools-generative-mobile.png"), fullPage: true });
  check(overflow <= 0 && (await pm.locator("#genOutput").isVisible()) && pm.errors.length === 0, `L23 mobile: Generative tab fits the screen (overflow ${overflow}px), no errors`);
  await pm.context().close();
  fs.rmSync(GROOT, { recursive: true, force: true });
}

// Z. Static guards: strict CSP hygiene, cache headers, live config
{
  const files = fs.readdirSync(SITE);
  const read = (f) => fs.readFileSync(path.join(SITE, f), "utf8");
  const html = files.filter((f) => f.endsWith(".html")).map((f) => [f, read(f)]);
  const js = files.filter((f) => f.endsWith(".js")).map((f) => [f, read(f)]);
  const inlineScripts = html.filter(([, t]) => [...t.matchAll(/<script\b([^>]*)>/gi)].some(([, attrs]) => !/\bsrc=/.test(attrs) && !/application\/ld\+json/.test(attrs))).map(([f]) => f);
  const inlineStyles = html.filter(([, t]) => /<[^>]+\sstyle\s*=|<style[\s>]/i.test(t)).map(([f]) => f);
  const htmlSinks = js.filter(([, t]) => /\.innerHTML|\.outerHTML\s*=|insertAdjacentHTML|document\.write|setAttribute\(\s*["']style/.test(t)).map(([f]) => f);
  check(!inlineScripts.length && !inlineStyles.length && !htmlSinks.length, `Z1 strict CSP: no inline scripts, no inline styles, no innerHTML ${[...inlineScripts, ...inlineStyles, ...htmlSinks].join(",")}`);
  const headers = read("_headers");
  const rule = (p) => { const m = headers.match(new RegExp("^" + p.replace(/[.*]/g, "\\$&") + "\\n((?:[ \\t]+.*\\n?)+)", "m")); return m ? m[1] : ""; };
  check(/Cache-Control: public, max-age=0, must-revalidate/.test(rule("/*.js")) && /Cache-Control: public, max-age=0, must-revalidate/.test(rule("/*.css")), "Z2 _headers: every .js (config.js included) and .css revalidated on each visit");
  const cfg = read("config.js");
  check(cfg.includes('factoryAddress: "0x058e6dde28cae9d047125a3878001afeaf93d8cb72100afd6edd4433e2131f58"') && cfg.includes('network: "mainnet"')
    && /mainnet: \[\s*"https:\/\/starknet-rpc\.publicnode\.com"/.test(cfg), "Z3 config.js keeps the live mainnet factory, network and publicnode-first RPC order");
  const cspMatch = rule("/*").match(/Content-Security-Policy:\s*(.+)/);
  const cspVal = cspMatch ? cspMatch[1].trim() : "";
  check(
    cspVal.includes("frame-src https://x.cartridge.gg") &&
    cspVal.includes("script-src 'self' https://static.cloudflareinsights.com;") &&
    cspVal.includes("style-src 'self'") &&
    cspVal.includes("object-src 'none'") &&
    cspVal.includes("frame-ancestors 'none'") &&
    /Cache-Control: public, max-age=31536000, immutable/.test(rule("/vendor/*")) &&
    html.every(([, t]) => /http-equiv="Content-Security-Policy"[^>]*frame-src https:\/\/x\.cartridge\.gg/.test(t)),
    "W3 _headers & HTML meta CSP allow x.cartridge.gg frame-src with strict self rules & immutable /vendor/* cache",
  );
}

// W. Cartridge Controller wallet (lazy-loaded, works without browser extensions under strict CSP)
{
  const chain = makeChain();
  const cspHeader = fs.readFileSync(path.join(SITE, "_headers"), "utf8").match(/Content-Security-Policy:\s*(.+)/)[1].trim();
  const page = await openPage(browser, chain, { mockWallet: false });
  await page.route(BASE + "index.html", async (route) => {
    const html = fs.readFileSync(path.join(SITE, "index.html"), "utf8");
    await route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      headers: { "Content-Security-Policy": cspHeader },
      body: html,
    });
  });
  await page.route("https://x.cartridge.gg/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><html><body>cartridge stub</body></html>" }),
  );
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
    });
  });

  await page.goto(BASE + "index.html");
  await page.waitForSelector("#grid .c-card:not(.skeleton)");
  await page.click("#walletBtn");
  await page.waitForSelector("#walletDialog[open]");
  const btnText = await text(page, "#cartridgeWalletBtn");
  const noWalletVisible = await page.locator("#noWallet").isVisible();
  check(btnText.includes("Cartridge Controller") && noWalletVisible, "W1 no-extension browser sees Cartridge Controller alongside extension install links");

  await page.click("#cartridgeWalletBtn");
  await page.waitForFunction(() =>
    window.starknet_controller &&
    window.starknet_controller.id === "controller" &&
    typeof window.starknet_controller.request === "function" &&
    document.querySelector('iframe[src*="x.cartridge.gg"]'),
  );
  await page.waitForTimeout(200);
  const violations = await page.evaluate(() => window.__cspViolations);
  check(!violations.length && !page.errors.length, `W2 Cartridge lazy-load + x.cartridge.gg iframe mounts with zero CSP/console errors ${violations.join(",")};${page.errors.join(",")}`);
  await page.context().close();
}

// O. Share cards: the real Cloudflare Pages Function against the fake chain and gateway
{
  const fn = await import(new URL("../functions/collection.js", import.meta.url));
  const cfg = globalThis.window.LPCONFIG;
  cfg.factoryAddress = FACTORY;
  check(Object.entries(fn.SEL).every(([n, v]) => same(v, hash.getSelectorFromName(n))), "O1 share card selectors match starknet.js");

  const chain = makeChain();
  const PNG = "bafybeisharecardpng00000000000000000000000000000000000000";
  const art = { image: `ipfs://${PNG}/a.png`, banner_image: `ipfs://${PNG}/b.png`, description: 'Night "cats" & <b>dogs</b>' };
  chain.add({ name: "Card Cats", symbol: "CC", verified: true, price: 33n * STRK_UNIT + STRK_UNIT / 2n, contractUri: b64json(art) });
  chain.add({ name: "\u202eCard\u200b Cats", symbol: "CC", contractUri: b64json({ image: art.image }) });
  chain.add({ name: "Generic", symbol: "G", verified: true, contractUri: b64json({ ...art, banner_image: "https://starkquanta.com/assets/og-image.jpg" }) });
  let down = false, requests = 0;
  const fetcher = async (url, init = {}) => {
    requests++;
    if (down) throw new Error("offline");
    if (init.method === "POST") return Response.json(answerRpc(chain, JSON.parse(init.body)));
    const p = new URL(url).pathname.replace("/ipfs/", "");
    if (p === CID.coll) return Response.json({ image: `ipfs://${CID.img}` });
    if (p === CID.img) return new Response("", { headers: { "content-type": "image/svg+xml" } });
    if (p.startsWith(PNG)) return new Response("", { headers: { "content-type": "image/png", "content-length": "1000" } });
    return new Response("", { status: 404 });
  };
  const addr = (c) => (typeof c === "number" ? chain.cols[c] : c).address;
  const cols = chain.cols.slice(-3);
  const card = await fn.buildCard(addr(cols[0]), fetcher);
  check(card.title === "Card Cats · 33.5 STRK · StarkQuanta" && card.image.endsWith("/b.png") && card.card === "summary_large_image", "O2 card shows name, price and banner " + JSON.stringify(card));
  const c2 = await fn.buildCard(addr(cols[1]), fetcher);
  check(c2.title.startsWith("Card Cats (unverified) · ") && c2.description.startsWith("Unverified collection") && c2.card === "summary", "O3 unverified is labelled; hidden and direction characters are stripped");
  const c3 = await fn.buildCard(addr(cols[2]), fetcher);
  check(c3.image.endsWith("/a.png"), "O4 a banner equal to the site's own image falls back to the artwork");
  const svgCard = await fn.buildCard(addr(1), fetcher);
  check(svgCard && svgCard.image === "", "O5 SVG artwork keeps the generic image");
  const refused = await Promise.all([addr(2), addr(5), NOT_A_COLLECTION, "0x0", "abc", null].map((a) => fn.buildCard(a, fetcher)));
  check(refused.every((c) => c === null), "O6 removed, wrong-token, unknown and malformed addresses keep the generic card");
  const evil = await fn.buildCard(addr(4), fetcher);
  const src = fs.readFileSync(path.join(SITE, "collection.html"), "utf8");
  const out = fn.applyCard(src, evil);
  check(!out.includes("<img src=x") && out.includes("&lt;img src=x onerror=&quot;"), "O7 hostile names are escaped");
  const html = fn.applyCard(src, card);
  check(["og:title", "og:image", "og:url", "twitter:image", "twitter:card"].every((k) => html.split(`="${k}" content="`).length === 2)
    && html.includes(`="og:image" content="${card.image}"`) && !html.includes("og:image:width") && html.includes("Night &quot;cats&quot; &amp; &lt;b&gt;dogs"), "O8 tags are replaced once, without the generic image size");

  const realFetch = globalThis.fetch;
  globalThis.fetch = fetcher;
  const visit = (ua) => fn.onRequestGet({
    request: new Request("https://starkquanta.com/collection?c=" + addr(cols[0]), { headers: { "user-agent": ua } }),
    next: async () => new Response(src, { headers: { "content-type": "text/html", "x-frame-options": "DENY", etag: '"x"' } }),
  });
  requests = 0;
  const human = await (await visit("Mozilla/5.0 Chrome/140")).text();
  check(human === src && requests === 0, "O9 visitors get the static page with no lookups");
  const bot = await visit("Twitterbot/1.0");
  check((await bot.text()).includes("Card Cats · 33.5 STRK") && bot.headers.get("x-frame-options") === "DENY" && !bot.headers.get("etag"), "O10 bots get the card and the security headers are kept");
  down = true;
  check((await (await visit("TelegramBot")).text()) === src, "O11 bots get the generic page when Starknet is unreachable");
  globalThis.fetch = realFetch;
  delete globalThis.window;
}

// P1. Countdown upcoming -> live transition without stack overflow
{
  const chain = makeChain();
  chain.liveClock = true;
  const drop = chain.add({
    name: "Quantum Countdown", symbol: "QCNT", verified: true,
    mintStart: NOW + 2, price: 10n * STRK_UNIT, supply: 50n, minted: 0n,
  });
  const page = await openPage(browser, chain);
  await page.goto(BASE + "collection.html?c=" + drop.address);
  await page.waitForFunction(() => document.getElementById("cName").textContent === "Quantum Countdown");
  check((await text(page, "#saleChip")) === "Upcoming" && (await page.locator("#countdown").isVisible()) && (await page.getAttribute("#countdown", "data-was-upcoming")) === "1",
    "C33 countdown drop starts as Upcoming with visible countdown timer");

  await page.waitForFunction(() => document.getElementById("saleChip").textContent === "Live" && document.getElementById("countdown").hidden, null, { timeout: 7000 });
  await page.waitForTimeout(300);
  check(page.errors.length === 0 && (await text(page, "#saleChip")) === "Live" && (await page.locator("#countdown").isHidden()) && (await page.getAttribute("#countdown", "data-was-upcoming")) === "0",
    "C34 upcoming -> live transition updates chip, hides countdown, resets wasUpcoming=0 with zero stack-overflow/console errors " + page.errors.join(" | "));

  await connectWallet(page);
  await page.waitForFunction(() => document.getElementById("mintBtn").textContent === "Mint 1");
  await page.click("#mintBtn");
  await page.waitForFunction(() => document.getElementById("mintStatus").textContent.includes("Minted!"));
  check((await text(page, "#mintStatus")).includes("#1") && same(drop.owners.get(1), ACCOUNT) && drop.minted === 1n && page.errors.length === 0,
    "C35 minting #1 immediately after countdown crosses mintStart succeeds cleanly");
  await page.context().close();
}

// P2. Pre-mint fresh state: price-change guard & mid-session hidden guard
{
  const chain = makeChain();
  const col = chain.cols[0];
  const page = await openPage(browser, chain);
  await page.goto(BASE + "collection.html?c=" + col.address);
  await connectWallet(page);
  await page.waitForFunction(() => document.getElementById("mintBtn").textContent === "Mint 1");

  const pHidden = await openPage(browser, chain);
  await pHidden.goto(BASE + "collection.html?c=" + col.address);
  await connectWallet(pHidden);
  await pHidden.waitForFunction(() => document.getElementById("mintBtn").textContent === "Mint 1");

  // Price-change guard: mutate on-chain price from 44 STRK -> 60 STRK without reloading
  col.price = 60n * STRK_UNIT;
  await page.click("#mintBtn");
  await page.waitForSelector("dialog.dialog[open] >> text=Price updated on-chain");
  const dlgText = await text(page, "dialog.dialog[open]");
  check(chain.invokes.length === 0 && (await text(page, "#price")) === "60 STRK" && dlgText.includes("44 STRK") && dlgText.includes("60 STRK"),
    "C36 price-change guard blocks stale-price invoke, updates #price to 60 STRK, and opens confirmation showing 44 STRK vs 60 STRK");

  await page.click("dialog.dialog[open] .btn-ghost");
  await page.waitForFunction(() => !document.querySelector("dialog.dialog[open]"));
  check(chain.invokes.length === 0 && (await text(page, "#mintStatus")).toLowerCase().includes("price changed"),
    "C37 cancelling price-change confirmation performs 0 invokes and explains price changed");

  await page.click("#mintBtn");
  await page.waitForFunction(() => document.getElementById("mintStatus").textContent.includes("Minted!"));
  const mintCalls = chain.invokes.at(-1);
  check(chain.invokes.length === 1 && mintCalls[0].entry_point === "approve" && BigInt(mintCalls[0].calldata[1]) === 60n * STRK_UNIT && BigInt(mintCalls[0].calldata[2]) === 0n,
    "C38 re-clicking #mintBtn after reviewing 60 STRK mints directly with exact 60 STRK approval");

  // Mid-session hidden guard on pHidden (already open and ready to mint)
  const invBeforeHidden = chain.invokes.length;
  col.hidden = true;
  await pHidden.click("#mintBtn");
  await pHidden.waitForSelector("#banners .banner-danger");
  await pHidden.waitForFunction(() => document.getElementById("mintBtn").textContent === "Minting disabled");
  check(
    chain.invokes.length === invBeforeHidden &&
    (await text(pHidden, "#banners .banner-danger")).includes("Removed by the platform") &&
    (await pHidden.getAttribute('meta[name="robots"]', "content")) === "noindex" &&
    (await pHidden.locator("#mintBtn").isDisabled()) &&
    (await text(pHidden, "#mintBtn")) === "Minting disabled" &&
    page.errors.length === 0 &&
    pHidden.errors.length === 0,
    "C39 mid-session hidden guard blocks wallet invoke, shows Removed banner, sets noindex, and disables #mintBtn",
  );
  await page.context().close();
  await pHidden.context().close();
}

// G5-G6. Incomplete batch & partial sub-call RPC failover
{
  const chain = makeChain();

  // G5: Primary returns truncated batch array (half of requested items)
  const p5 = await openPage(browser, chain);
  let partialHits = 0;
  await p5.route(/\/config\.js$/, (r) => r.fulfill({
    contentType: "text/javascript",
    body: configJs(FACTORY).replace('mainnet: ["https://rpc.test/mainnet"]', 'mainnet: ["https://rpc.test/partial-batch", "https://rpc.test/ok"]'),
  }));
  await p5.route("https://rpc.test/partial-batch", async (route) => {
    const body = JSON.parse(route.request().postData());
    if (Array.isArray(body)) {
      partialHits++;
      const half = body.slice(0, Math.floor(body.length / 2)).map((q) => answerRpc(chain, q));
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(half) });
    }
    return route.fallback();
  });
  await p5.goto(BASE + "index.html");
  await p5.waitForFunction(() => document.querySelectorAll("#grid .c-card:not(.skeleton)").length === 4);
  const g5Names = await p5.$$eval("#grid .c-card h3", (n) => n.map((x) => x.textContent));
  check(
    partialHits >= 1 &&
    g5Names.length === 4 &&
    g5Names.includes("Superposed") &&
    g5Names.includes("Cyber Cats") &&
    g5Names.includes("Sold Out Club") &&
    g5Names.some((x) => x.includes("Evil")) &&
    !g5Names.includes("Untitled") &&
    p5.errors.length === 0,
    `G5 incomplete batch response fails over cleanly and loads all 4 collections with full names (${g5Names.join(", ")})`,
  );
  await p5.context().close();

  // G6: Primary returns JSON-RPC error { code: 429, message: "rate limited" } on SEL.name and SEL.contract_uri inside a batch
  // (and fails single calls for those selectors too), while https://rpc.test/ok answers single calls normally.
  const p6 = await openPage(browser, chain);
  let rateErrHits = 0;
  await p6.route(/\/config\.js$/, (r) => r.fulfill({
    contentType: "text/javascript",
    body: configJs(FACTORY).replace('mainnet: ["https://rpc.test/mainnet"]', 'mainnet: ["https://rpc.test/subcall-err", "https://rpc.test/ok"]'),
  }));
  const isNameOrUri = (q) =>
    q && q.method === "starknet_call" && q.params && q.params.request &&
    (same(q.params.request.entry_point_selector, SEL.name) || same(q.params.request.entry_point_selector, SEL.contract_uri));
  await p6.route("https://rpc.test/subcall-err", async (route) => {
    const body = JSON.parse(route.request().postData());
    if (Array.isArray(body)) {
      const out = body.map((q) => {
        if (isNameOrUri(q)) {
          rateErrHits++;
          return { jsonrpc: "2.0", id: q.id, error: { code: 429, message: "rate limited" } };
        }
        return answerRpc(chain, q);
      });
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(out) });
    }
    if (isNameOrUri(body)) {
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: 429, message: "rate limited" } }) });
    }
    return route.fallback();
  });
  await p6.route("https://rpc.test/ok", async (route) => {
    const body = JSON.parse(route.request().postData());
    if (Array.isArray(body)) return route.fulfill({ status: 400, body: "single calls only" });
    return route.fallback();
  });
  await p6.goto(BASE + "index.html");
  await p6.waitForFunction(() => document.querySelectorAll("#grid .c-card:not(.skeleton)").length === 4);
  await p6.waitForFunction(() => {
    const cat = [...document.querySelectorAll("#grid .c-card")].find((c) => c.querySelector("h3").textContent === "Cyber Cats");
    return cat && !cat.querySelector(".c-desc").hidden && cat.querySelector(".c-desc").textContent.includes("Cats from IPFS.");
  });
  const g6Names = await p6.$$eval("#grid .c-card h3", (n) => n.map((x) => x.textContent));
  check(
    rateErrHits >= 1 &&
    g6Names.length === 4 &&
    g6Names.includes("Superposed") &&
    g6Names.includes("Cyber Cats") &&
    g6Names.includes("Sold Out Club") &&
    !g6Names.includes("Untitled") &&
    p6.errors.length === 0,
    `G6 partial sub-call 429 errors on name/contract_uri recover via single-call failover with zero Untitled cards (${g6Names.join(", ")})`,
  );
  await p6.context().close();

  // G6b: Partial batch slot error (lagging node code 24 on name/contract_uri inside accepted batch) recovered via loadCollections retries
  const p6b = await openPage(browser, chain);
  let slotErrHits = 0;
  await p6b.route(/\/config\.js$/, (r) => r.fulfill({
    contentType: "text/javascript",
    body: configJs(FACTORY).replace('mainnet: ["https://rpc.test/mainnet"]', 'mainnet: ["https://rpc.test/slot-err", "https://rpc.test/ok"]'),
  }));
  await p6b.route("https://rpc.test/slot-err", async (route) => {
    const body = JSON.parse(route.request().postData());
    if (Array.isArray(body)) {
      const out = body.map((q) => {
        if (isNameOrUri(q)) {
          slotErrHits++;
          return { jsonrpc: "2.0", id: q.id, error: { code: 24, message: "Block not found" } };
        }
        return answerRpc(chain, q);
      });
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(out) });
    }
    if (isNameOrUri(body)) {
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: 429, message: "rate limited" } }) });
    }
    return route.fallback();
  });
  await p6b.goto(BASE + "index.html");
  await p6b.waitForFunction(() => document.querySelectorAll("#grid .c-card:not(.skeleton)").length === 4);
  const g6bNames = await p6b.$$eval("#grid .c-card h3", (n) => n.map((x) => x.textContent));
  check(
    slotErrHits >= 1 &&
    g6bNames.length === 4 &&
    g6bNames.includes("Superposed") &&
    g6bNames.includes("Cyber Cats") &&
    !g6bNames.includes("Untitled") &&
    p6b.errors.length === 0,
    "G6b loadCollections retries individual failed sub-call slots onto healthy RPC with zero Untitled cards",
  );
  await p6b.context().close();
}

// C32. Large-collection gallery virtualization & scanMine() early exit
{
  const chain = makeChain();
  const big = chain.add({
    name: "Mega Quantum", symbol: "MEGA", verified: true,
    supply: 3333n, minted: 3333n, price: 10n * STRK_UNIT,
  });
  for (let id = 1; id <= 3333; id++) {
    big.owners.set(id, id === 3332 || id === 3310 ? ACCOUNT : OTHER);
  }
  let totalOwnerOf = 0;
  chain.onCall = (to, sel) => {
    if (same(to, big.address) && same(sel, SEL.owner_of)) totalOwnerOf++;
  };

  const page = await openPage(browser, chain);
  await page.goto(BASE + "collection.html?c=" + big.address);
  await page.waitForFunction(() => document.getElementById("cName").textContent === "Mega Quantum");
  await page.waitForFunction(() => document.querySelectorAll("#galGrid .nft-card:not(.skeleton)").length === 24);
  check(
    (await page.locator("#galGrid .nft-card").count()) === 24 && (await page.locator("#galMore").isVisible()),
    "C32a 3,333-token gallery virtualizes initial DOM to 24 cards with Load more button",
  );

  await connectWallet(page);
  await page.waitForFunction(() => document.getElementById("walletLine").textContent.includes("Balance:"));
  const beforeScan = totalOwnerOf;
  await page.click("#galMine");
  await page.waitForFunction(() =>
    document.getElementById("galMineCount").textContent === "(2)" &&
    document.querySelectorAll("#galGrid .nft-card:not(.skeleton)").length === 2,
  );
  const mineIds = await page.$$eval("#galGrid .nft-card .id", (x) => x.map((y) => y.textContent));
  const scanOwnerCalls = totalOwnerOf - beforeScan;
  check(
    (await text(page, "#galMineCount")) === "(2)" &&
    mineIds.join() === "#3332,#3310" &&
    scanOwnerCalls > 0 &&
    scanOwnerCalls <= 64 &&
    page.errors.length === 0,
    `C32 scanMine() finds #3332,#3310 and exits early in first chunk (scan owner_of=${scanOwnerCalls} <= 64, total=${totalOwnerOf})`,
  );
  await page.context().close();
}

// P5. Post-mint showcase (#postMintCard), 1200x630 share card (#shareDialog), dynamic OG meta & mobile sticky mint bar (#mobileMintBar)
{
  const chain = makeChain();
  const sup = chain.cols[0];
  const page = await openPage(browser, chain);
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
    });
  });
  await page.goto(BASE + "collection.html?c=" + sup.address);
  await page.waitForFunction(() => document.getElementById("cName").textContent === "Superposed");

  const ogTitle = await page.getAttribute('meta[property="og:title"]', "content");
  const twTitle = await page.getAttribute('meta[name="twitter:title"]', "content");
  check(
    Boolean(ogTitle && ogTitle.includes("Superposed")) && Boolean(twTitle && twTitle.includes("Superposed")),
    `S3 dynamic og:title and twitter:title include collection name ("${ogTitle}")`,
  );

  await connectWallet(page);
  await page.waitForFunction(() => document.getElementById("mintBtn").textContent === "Mint 1");
  await page.click("#mintBtn");
  await page.waitForFunction(() => document.getElementById("mintStatus").textContent.includes("Minted!") && !document.getElementById("postMintCard").hidden);
  const pmText = await text(page, "#postMintCard");
  check(
    !(await page.locator("#postMintCard").isHidden()) && pmText.includes("Just minted") && pmText.includes("#4"),
    "C40 #postMintCard appears after mint showing 'Just minted' and minted token #4",
  );

  await page.click("#rcptClose");
  await page.locator("#postMintCard button", { hasText: "Receipt & share" }).click();
  await page.waitForSelector("#receiptDialog[open]");
  await page.click("#rcptClose");
  await page.click("#shareCardBtn");
  await page.waitForSelector("#shareDialog[open]");
  await page.waitForTimeout(200);
  const shareExport = await page.evaluate(async () => {
    const c = document.getElementById("shareCanvas");
    const url = c.toDataURL("image/png");
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    return {
      canvasW: c.width,
      canvasH: c.height,
      imgW: img.naturalWidth,
      imgH: img.naturalHeight,
      validPng: url.startsWith("data:image/png;base64,") && url.length > 4000,
      csp: window.__cspViolations || [],
    };
  });
  check(
    shareExport.validPng &&
    shareExport.canvasW === 1200 &&
    shareExport.canvasH === 630 &&
    shareExport.imgW === 1200 &&
    shareExport.imgH === 630 &&
    shareExport.csp.length === 0 &&
    page.errors.length === 0,
    `C41 #shareDialog exports valid 1200x630 PNG data URL with zero console/CSP errors (${shareExport.imgW}x${shareExport.imgH})`,
  );
  await page.context().close();

  const m = await openPage(browser, chain, { mobile: true });
  await m.goto(BASE + "collection.html?c=" + sup.address);
  await m.waitForFunction(() => document.getElementById("cName").textContent === "Superposed");
  await m.evaluate(() => document.getElementById("gallery").scrollIntoView({ behavior: "instant" }));
  await m.waitForSelector("#mobileMintBar", { state: "visible" });
  const mBarOverflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check(
    (await m.locator("#mobileMintBar").isVisible()) &&
    (await text(m, "#mobileMintBar")).includes("44 STRK") &&
    !mBarOverflow &&
    m.errors.length === 0,
    "C42 mobile: scrolling to #gallery reveals #mobileMintBar with collection price and zero horizontal overflow",
  );
  await m.context().close();
}

// Q1-Q7. Home Genesis deduplication + live bar, guided stepper & Quick Launch
{
  const chain = makeChain();
  const g = await openPage(browser, chain, { genesis: chain.cols[0].address });
  await g.goto(BASE + "index.html");
  await g.waitForSelector("#grid .c-card:not(.skeleton)");
  await g.waitForSelector("#genesisLiveBar:not([hidden])");
  await g.waitForTimeout(200);
  const liveBarText = await text(g, "#genesisLiveBar");
  check(
    (await g.locator("#featuredSection").isHidden()) &&
    (await g.locator("#genesisLiveBar").isVisible()) &&
    liveBarText.includes("3 / 512 minted") &&
    liveBarText.includes("44 STRK"),
    "Q1 home: Genesis collection is deduplicated from #featuredSection and #genesisLiveBar shows '3 / 512 minted' and '44 STRK'",
  );
  check(
    (await g.locator('#launchPaths a[href="create.html#quick"]').count()) === 1 &&
    (await g.locator('a[href*="create.html?"]').count()) === 0 &&
    g.errors.length === 0,
    "Q2 home: #launchPaths links to create.html#quick while zero create.html?... preset links exist",
  );
  await g.context().close();

  // Guided stepper step-1 validation
  const pStep = await openPage(browser, chain);
  await pStep.goto(BASE + "create.html");
  await pStep.waitForFunction(() => document.getElementById("pvFeePct").textContent === "5%");
  await pStep.click('[data-next-step="2"]');
  const step1HasErr = await pStep.locator('.wizard-step[data-step="1"]').evaluate((n) => n.classList.contains("has-error"));
  check(
    (await text(pStep, "#eName")) === "Required." && step1HasErr && pStep.errors.length === 0,
    "Q3 create.html: clicking [data-next-step='2'] on empty form flags #eName='Required.' and adds .has-error to step 1",
  );
  await pStep.context().close();

  // Quick Launch desktop flow (create.html#quick)
  const pQuick = await openPage(browser, chain);
  await pQuick.goto(BASE + "create.html#quick");
  await pQuick.waitForFunction(() => document.getElementById("pvFeePct").textContent === "5%");
  const quickActive = await pQuick.locator("#modeQuickBtn").evaluate((n) => n.classList.contains("is-active") && n.getAttribute("aria-selected") === "true");
  check(quickActive && (await pQuick.locator("#step3").isHidden()),
    "Q4 create.html#quick activates #modeQuickBtn (aria-selected=true) and hides #step3");

  await pQuick.fill("#fName", "Quantum Bloom");
  check((await pQuick.inputValue("#fSymbol")) === "QBLM",
    "Q5 Quick Launch auto-derives uppercase ticker 'QBLM' from 'Quantum Bloom'");

  await pQuick.fill("#fImage", "ipfs://" + CID.img);
  await pQuick.fill("#fPrice", "15");
  await pQuick.fill("#fSupply", "100");
  await pQuick.check("#ack1");
  await pQuick.check("#ack2");
  await connectWallet(pQuick);
  await pQuick.click("#createBtn");
  await pQuick.waitForSelector("dialog.dialog[open] >> text=Launch this collection?");
  await pQuick.click("dialog.dialog[open] .btn-primary");
  await pQuick.waitForSelector("#successPanel:not([hidden])");

  const qCall = chain.invokes.at(-1)[0];
  const qStrings = [];
  let qIdx = 0;
  for (let j = 0; j < 5; j++) { const [v, n] = readBA(qCall.calldata, qIdx); qStrings.push(v); qIdx = n; }
  const qEditionMeta = JSON.parse(Buffer.from(qStrings[3].replace("data:application/json;base64,", ""), "base64").toString("utf8"));
  check(
    qCall.entry_point === "create_collection" &&
    qStrings[0] === "Quantum Bloom" &&
    qStrings[1] === "QBLM" &&
    qStrings[4] === "" &&
    qEditionMeta.name === "Quantum Bloom" &&
    !qEditionMeta.name.includes("unrevealed") &&
    qEditionMeta.image === "ipfs://" + CID.img &&
    pQuick.errors.length === 0,
    "Q6 Quick Launch deploys clean on-chain edition metadata (name === 'Quantum Bloom', no 'unrevealed', base_uri === '')",
  );
  await pQuick.context().close();

  // Quick Launch mobile payout bar
  const mQuick = await openPage(browser, chain, { mobile: true });
  await mQuick.goto(BASE + "create.html#quick");
  await mQuick.waitForFunction(() => document.getElementById("pvFeePct").textContent === "5%");
  await mQuick.fill("#fPrice", "20");
  const layout = await mQuick.evaluate(() => {
    const bar = document.getElementById("mobilePayoutBar").getBoundingClientRect();
    const btn = document.getElementById("createBtn").getBoundingClientRect();
    return {
      aboveBtn: bar.height > 0 && bar.bottom <= btn.top + 2,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  check(
    (await mQuick.locator("#mobilePayoutBar").isVisible()) &&
    layout.aboveBtn &&
    (await text(mQuick, "#mpvYou")) === "19 STRK" &&
    (await text(mQuick, "#mobilePayoutBar")).includes("19 STRK") &&
    !layout.overflow &&
    mQuick.errors.length === 0,
    "Q7 mobile create.html#quick: #mobilePayoutBar visible above #createBtn showing 19 STRK creator share with zero horizontal overflow",
  );
  await mQuick.context().close();
}

// A successful connection does not prove the wallet is still on the right
// network when the user later asks to sign.
for (const mode of ["unknown", "changed"]) {
  const chain = makeChain();
  const page = await openPage(browser, chain);
  await page.goto(BASE + "collection.html?c=" + chain.cols[0].address);
  await connectWallet(page);
  await page.waitForFunction(() => document.getElementById("mintBtn").textContent === "Mint 1");
  await page.evaluate(mode => {
    const w = window.starknet_mock;
    const request = w.request;
    w.request = async args => {
      if (args.type !== "wallet_requestChainId") return request(args);
      if (mode === "unknown") throw new Error("Chain ID unavailable");
      return "0x534e5f5345504f4c4941";
    };
  }, mode);
  await page.click("#mintBtn");
  await page.waitForFunction(() => document.getElementById("walletBtn").textContent === "Wrong network");
  check(chain.invokes.length === 0 && !page.errors.length,
    "Wallet " + mode + " network blocks signing even without a change event");
  await page.context().close();
}

// Community pages use the contract's original Minted amounts, including when
// the price or the set of current token holders has since changed.
{
  const chain = makeChain();
  const drop = chain.cols[0];
  chain.cols[3].minted = 0n;
  const mint = (first, qty, total, buyer) => ({
    from_address: drop.address, keys: [SEL.Minted, buyer],
    data: [...u256f(first), hex(qty), ...u256f(total), ...u256f(total / 20n)],
    transaction_hash: hex(0x900 + first), block_number: 850 + first,
  });
  const original = mint(1, 2, 20n * STRK_UNIT, OTHER);
  const latest = mint(3, 1, 30n * STRK_UNIT, ACCOUNT);
  chain.eventPage = filter => {
    if (!same(filter.address, drop.address) || !same(filter.keys[0][0], SEL.Minted)) throw new Error("Bad event filter");
    if (!filter.continuation_token) return { events: [], continuation_token: "empty" };
    if (filter.continuation_token === "empty") return { events: [original], continuation_token: "second" };
    return { events: [original, latest] };
  };
  const page = await openPage(browser, chain, { mobile: true });
  await page.goto(BASE + "activity.html");
  await page.waitForSelector("#activityStatusPill.is-live");
  check(await text(page, "#statMints") === "2" && await text(page, "#statLaunches") === "4"
    && (await text(page, "#activityFeed .activity-row")).includes("30 STRK"), "P1 activity reads paginated logs, deduplicates and orders newest first");
  await page.click('#activityFilters [data-filter="launch"]');
  const feed = await text(page, "#activityFeed");
  check(!feed.includes("Scam Apes") && !feed.includes("Wrong Token") && feed.includes("Superposed")
    && await page.locator("#activityFeed .activity-row").count() === 4, "P2 activity filters hidden and non-STRK collections");
  await page.click('#activityFilters [data-filter="mint"]');
  check(await page.locator("#activityFeed .activity-row").count() === 2 && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "P3 mobile mint feed fits viewport");
  const history = await page.evaluate(a => SQEvents.analytics(a), ACCOUNT);
  const events = history.rows[0].events;
  check(!history.partial && history.rows.length === 1 && events.reduce((s, e) => s + e.amount - e.fee, 0n) === 475n * STRK_UNIT / 10n,
    "P4 analytics uses exact event payouts instead of latest price times supply");
  const profile = await openPage(browser, chain, { mobile: true });
  drop.owner = OTHER;
  await profile.goto(BASE + "creator.html?a=" + ACCOUNT);
  await profile.waitForSelector("#collectionsGrid .creator-card-link, #retryBtn, #emptyState:not([hidden])");
  if (!await profile.locator("#collectionsGrid .creator-card-link").count()) {
    throw new Error("Creator profile missing: " + profile.errors.join(" | ") + " " + await text(profile, "main"));
  }
  check(await text(profile, "#statDrops") === "1" && await text(profile, "#statMinted") === "3"
    && (await text(profile, "#collectionsGrid")).includes("Superposed") && await text(profile, "#statRetained") === "0 / 1",
    "P4a profile uses original creator after ownership transfer");
  await profile.click("#analyticsLink");
  await profile.waitForSelector("#analyticsContent:not([hidden])");
  check(await text(profile, "#valPayout") === "47.5 STRK" && await text(profile, "#valGross") === "50 STRK"
    && await text(profile, "#valFees") === "2.5 STRK" && await text(profile, "#valUniqueWallets") === "2"
    && !(await text(profile, "#analyticsContent")).includes("null"),
    "P4b analytics shows exact payout, gross, fees and two distinct buyers");
  check(await profile.evaluate(() => document.documentElement.scrollWidth <= innerWidth) &&
    !profile.errors.length && !chain.invokes.length, "P4c public analytics fits mobile without a wallet " + profile.errors.join(" | "));
  drop.minted++;
  chain.eventPage = () => ({ events: [original], continuation_token: "stuck" });
  await profile.click("#refreshBtn");
  await profile.waitForSelector("#partialBanner");
  check(await text(profile, "#valGross") === "20 STRK", "P4d missing history is labeled and only indexed proceeds are shown");
  await profile.goto(BASE + "creator.html?a=" + OTHER);
  await profile.waitForSelector("#collectionsGrid .creator-card-link, #retryBtn, #emptyState:not([hidden])");
  if (!await profile.locator("#collectionsGrid .creator-card-link").count()) {
    throw new Error("Creator profile missing: " + profile.errors.join(" | ") + " " + await text(profile, "main"));
  }
  const cards = await text(profile, "#collectionsGrid");
  check(cards.includes("Cyber Cats") && !cards.includes("Scam Apes") && !cards.includes("Wrong Token")
    && !cards.includes("Superposed") && await profile.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "P4e creator excludes hidden, wrong-token and acquired collections");
  chain.onCall = (to, sel, cd) => {
    if (same(sel, SEL.creator_collection_at) && same(cd[1], "0x0")) throw new RpcError(429, "temporarily busy");
  };
  await profile.reload();
  await profile.waitForSelector("#retryBtn");
  chain.onCall = null;
  await profile.click("#retryBtn");
  await profile.waitForSelector("#collectionsGrid .creator-card-link");
  check((await text(profile, "#collectionsGrid")).includes("Cyber Cats"),
    "P4f a missing creator row can be retried without dropping a collection");
  await profile.fill("#collectionSearch", "no-matches");
  await profile.waitForSelector("#collectionsMsg:not([hidden])");
  check(!(await text(profile, "#collectionsMsg")).includes("null"), "P4g profile search has a clean empty state");
  await profile.context().close();
  await page.click("#refreshBtn");
  await page.waitForSelector("#partialBanner");
  check(await text(page, "#statMints") === "1" && page.errors.length === 0, "P5 repeated cursor produces partial feed without duplicates " + page.errors.join(" | "));
  await page.goto(BASE + "collection.html?c=" + drop.address + "&token=2");
  await page.waitForSelector("#tokenDialog[open]");
  await page.waitForSelector("#tdOwner[href]");
  check(await text(page, "#tdId") === "#2" && (await page.getAttribute("#cChips a", "href")) === "creator.html?a=" + ACCOUNT,
    "P6 token links open the correct NFT and collection byline links the creator");
  await page.context().close();
}

{
  const chain = makeChain();
  const page = await openPage(browser, chain, { mobile: true });
  await page.goto(BASE + "portfolio.html");
  await page.waitForSelector("#gateBtn");
  await connectWallet(page);
  await page.waitForSelector("#nftGrid .portfolio-card");
  await page.waitForSelector("#progressPanel", { state: "hidden" });
  check(await text(page, "#statNfts") === "1" &&
    (await page.getAttribute("#nftGrid .portfolio-card", "href")).endsWith("&token=2") &&
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "P7 mobile portfolio finds the current owner's NFT");
  chain.cols[0].owners.set(2, OTHER);
  await page.click("#refreshBtn");
  await page.waitForSelector("#progressPanel", { state: "hidden" });
  check(await page.locator("#nftGrid .portfolio-card").count() === 0 && !page.errors.length && !chain.invokes.length,
    "P8 transferred NFT disappears after refresh without wallet signature " + page.errors.join(" | "));
  const big = chain.cols[3];
  big.minted = big.supply = 2001n;
  for (let i = 1; i <= 2001; i++) big.owners.set(i, i === 1 ? ACCOUNT : OTHER);
  await page.click("#refreshBtn");
  await page.getByText("Run full scan").click();
  await page.waitForSelector('#nftGrid a[data-token-id="1"]');
  check(await text(page, "#statNfts") === "1", "P8a full scan retrieves older NFTs outside the initial scan budget");
  await page.context().close();
}

{
  const chain = makeChain();
  const page = await openPage(browser, chain, { mobile: true });
  await page.goto(BASE + "tools.html#rarity");
  await page.waitForSelector("#rTierList input");
  await page.fill("#rName", "Night garden");
  await page.fill("#rSeed", "reproducible-deck");
  const tiers = page.locator("#rTierList [data-tier-row]");
  for (const [i, count] of [3, 2, 1].entries()) {
    await tiers.nth(i).locator('[data-field="count"]').fill(String(count));
    await tiers.nth(i).locator('[data-field="image"]').fill("ipfs://" + CID.img + "/" + i + ".png");
  }
  await page.waitForFunction(() => document.querySelector("#rLookupMax").textContent === "6");
  const download = async () => {
    const [file] = await Promise.all([page.waitForEvent("download", { timeout: 5000 }), page.click("#rExportZipBtn")]);
    return readStoreZip(fs.readFileSync(await file.path()));
  };
  const zip = await download();
  const data = Array.from(zip.values(), b => JSON.parse(b.toString()));
  const names = data.map(x => x.attributes[0].value);
  check(Array.from(zip.keys()).join() === Array.from({ length: 6 }, (_, i) => "metadata/" + (i + 1)).join() &&
    ["Common", "Rare", "Legendary"].every((n, i) => names.filter(x => x === n).length === 3 - i),
    "P9 Custom Rarity exports numbered metadata with exact tier counts");
  await page.fill("#rLookupToken", "5");
  await page.click("#rLookupBtn");
  check((await text(page, "#rLookupResult")).includes(names[4]) && data[4].name === "Night garden #5",
    "P10 token lookup matches exported metadata");
  await page.click("#rSaveLocalBtn");
  await page.reload();
  await page.waitForSelector("#rTierList input");
  const zip2 = await download();
  check(zip2.size === zip.size && Array.from(zip).every(([name, b]) => b.equals(zip2.get(name))),
    "P11 saved rarity configuration restores byte-identical token files");
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth) && !page.errors.length && !chain.invokes.length,
    "P12 Custom Rarity fits mobile and requires no signatures " + page.errors.join(" | "));
  await page.click("#rLaunch");
  await page.waitForURL("**/create.html?*");
  await page.waitForLoadState("load");
  check(await page.inputValue("#fName") === "Night garden" && await page.inputValue("#fSupply") === "6"
    && !page.url().includes("reproducible-deck") && !page.url().includes(CID.img),
    "P13 rarity wizard handoff keeps the seed and artwork out of the URL");
  await page.context().close();
}

// R. Regressions: duplicate launch, creator panel data loss, home search / retry, metadata retry
{
  const chain = makeChain();
  const page = await openPage(browser, chain);
  await page.goto(BASE + "create.html");
  await page.fill("#fName", "Only Once");
  await page.fill("#fSymbol", "ONCE");
  await page.fill("#fImage", "ipfs://" + CID.img);
  await page.fill("#fPrice", "1");
  await page.fill("#fSupply", "10");
  await page.check("#ack1"); await page.check("#ack2");
  await connectWallet(page);
  await page.evaluate(() => { const b = document.getElementById("createBtn"); b.click(); b.click(); });
  await page.waitForSelector("dialog.dialog[open]");
  await page.waitForTimeout(300);
  check(await page.locator("dialog.dialog[open]").count() === 1, "R1 a double click opens one launch confirmation");
  while (await page.locator("dialog.dialog[open]").count() > 1) await page.locator("dialog.dialog[open] .btn-ghost").last().click();
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForSelector("#successPanel:not([hidden])");
  await page.click("#createBtn");
  await page.waitForTimeout(400);
  check(!(await page.locator("dialog.dialog[open]").count()) && (await text(page, "#createStatus")).includes("already launched"),
    "R2 the same form cannot be launched twice by accident");
  if (await page.locator("dialog.dialog[open]").count()) await page.click("dialog.dialog[open] .btn-ghost");
  await page.fill("#fName", "Second Drop");
  await page.click("#createBtn");
  await page.waitForSelector("dialog.dialog[open]");
  check(chain.invokes.length === 1 && !page.errors.length, "R3 an edited form can be launched as a new collection");
  await page.context().close();
}

{
  const chain = makeChain();
  const col = chain.cols[0];
  col.contractUri = b64json({ name: col.name, description: "Old", image: "ipfs://" + CID.img, twitter: "@old", telegram: "https://t.me/superposed" });
  col.mintStart = NOW + 86400;
  const page = await openPage(browser, chain);
  await page.goto(BASE + "manage.html?c=" + col.address);
  await connectWallet(page);
  await page.waitForFunction(() => !document.getElementById("priceBtn").disabled);
  await page.fill("#pDesc", "Unsaved text");
  await page.fill("#supplyInput", "600");
  await page.fill("#priceInput", "50");
  await page.click("#priceBtn");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("overview").textContent.includes("50 STRK"));
  check(await page.inputValue("#pDesc") === "Unsaved text" && await page.inputValue("#supplyInput") === "600",
    "R4 saving one setting keeps unsaved edits in the others");
  await page.fill("#pX", "");
  await page.click("#profileBtn");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("profileStatus").textContent.startsWith("Done"));
  const prof = JSON.parse(Buffer.from(col.contractUri.split(",")[1], "base64").toString("utf8"));
  check(prof.description === "Unsaved text" && prof.telegram === "https://t.me/superposed" && !("twitter" in prof) && !("x" in prof),
    "R5 saving the profile keeps extra on-chain fields and can clear a link");
  await page.click("#startNowBtn");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("overview").textContent.includes("At launch"));
  check(await page.inputValue("#startInput") === "", "R6 the old mint start is cleared after opening the mint now");
  check(!page.errors.length, "R7 no console errors " + page.errors.join(" | "));

  // The current profile cannot be read (IPFS down): saving must warn that it replaces everything.
  col.contractUri = "ipfs://bafybeimissingprofile0000000000000000000000000000000000";
  await page.reload();
  await page.waitForFunction(() => document.getElementById("mName").textContent === "Superposed");
  if (!(await text(page, "#walletBtn")).includes("…")) await connectWallet(page);
  await page.waitForFunction(() => !document.getElementById("profileBtn").disabled);
  check((await text(page, "#profileStatus")).includes("could not be loaded"), "R8 an unreadable profile is reported instead of looking empty");
  await page.fill("#pDesc", "Replacement");
  await page.click("#profileBtn");
  check((await text(page, "dialog.dialog[open]")).includes("replaces the whole profile"), "R9 replacing an unreadable profile needs an explicit confirmation");
  await page.context().close();
}

{
  const chain = makeChain();
  const page = await openPage(browser, chain);
  await page.clock.install();
  chain.rpcDown = true;
  await page.goto(BASE + "index.html");
  await page.waitForFunction(() => document.getElementById("msg").textContent.includes("could not be reached"), null, { timeout: 60000 }).catch(() => {});
  for (let i = 0; i < 40 && !(await text(page, "#msg")).includes("could not be reached"); i++) { await page.clock.runFor(1000); await page.waitForTimeout(50); }
  chain.rpcDown = false;
  for (let i = 0; i < 40 && !(await page.locator("#grid a.c-card").count()); i++) { await page.clock.runFor(1000); await page.waitForTimeout(50); }
  check(await page.locator("#grid a.c-card").count() > 0, "R10 home recovers by itself after a network outage");
  chain.rpcDown = true;
  await page.fill("#search", chain.cols[0].address);
  for (let i = 0; i < 60 && (await page.locator("#msg").isHidden()); i++) { await page.clock.runFor(1000); await page.waitForTimeout(50); }
  const m = await text(page, "#msg");
  check(m.includes("could not be reached") && !m.includes("not a collection"), "R11 an outage is not reported as a fake collection");
  await page.context().close();
}

{
  const chain = makeChain();
  const page = await openPage(browser, chain);
  // The registry check of the first address answers late, after a second address was searched.
  const [slow, fast] = [chain.cols[0], chain.cols[1]];
  await page.goto(BASE + "index.html");
  await page.waitForSelector("#grid a.c-card");
  let held = 0;
  await page.route("https://rpc.test/**", async (route) => {
    const body = route.request().postData();
    if (body.includes(BigInt(slow.address).toString(16)) && !body.includes(BigInt(fast.address).toString(16))) { held++; await new Promise((r) => setTimeout(r, 1200)); }
    await route.fallback();
  });
  await page.fill("#search", slow.address);
  await page.waitForTimeout(500);
  await page.fill("#search", fast.address);
  await page.waitForFunction((a) => { const c = document.querySelectorAll("#grid a.c-card"); return c.length === 1 && c[0].href.endsWith(a); }, fast.address);
  await page.waitForTimeout(3500);
  check(held > 0 && (await page.locator("#grid a.c-card").getAttribute("href")).endsWith(fast.address), "R12 a late answer does not replace a newer address search");
  await page.context().close();
}

{
  const chain = makeChain();
  const col = chain.cols[0];
  col.contractUri = "ipfs://" + CID.coll;
  const page = await openPage(browser, chain);
  await page.clock.install();
  let down = true;
  for (const g of ["https://ipfs.io/ipfs/**", "https://dweb.link/ipfs/**", "https://gateway.pinata.cloud/ipfs/**", "https://ipfs.filebase.io/ipfs/**"])
    await page.route(g, (r) => (down ? r.fulfill({ status: 504, body: "" }) : r.fallback()));
  await page.goto(BASE + "collection.html?c=" + col.address);
  await page.waitForFunction(() => document.getElementById("cName").textContent === "Superposed");
  await page.waitForTimeout(300);
  down = false;
  for (let i = 0; i < 70 && !(await page.locator("body").innerText()).includes("Cats from IPFS."); i++) { await page.clock.runFor(1000); await page.waitForTimeout(30); }
  check((await page.locator("body").innerText()).includes("Cats from IPFS."), "R13 collection artwork and description load once IPFS is back, without a reload");
  await page.context().close();
}

// Every visible text field has an accessible name.
{
  const page = await openPage(browser, makeChain());
  const missing = [];
  for (const f of fs.readdirSync(SITE).filter((x) => x.endsWith(".html"))) {
    await page.goto(BASE + f);
    missing.push(...(await page.evaluate(() => [...document.querySelectorAll("input:not([type=hidden]):not([type=file]), select, textarea")]
      .filter((n) => !n.labels.length && !n.getAttribute("aria-label") && !n.getAttribute("aria-labelledby")).map((n) => n.id || n.name))).map((id) => f + "#" + id));
  }
  check(!missing.length, "R14 form fields have an accessible name " + missing.join(", "));
  await page.context().close();
}

await browser.close();
server.close();
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
