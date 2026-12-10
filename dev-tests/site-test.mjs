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
import { handleSponsor } from "../functions/api/sponsor.js";

const { chromium, devices } = createRequire(import.meta.url)("playwright");
const ROOT = new URL("..", import.meta.url).pathname;
const SITE = path.join(ROOT, "site");
const SHOTS = path.join(ROOT, "dev-tests", "shots");
fs.mkdirSync(SHOTS, { recursive: true });

const abiOf = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, "contracts/target/release", `strknftlaunch_${name}.contract_class.json`), "utf8")).abi;
const factoryCD = new CallData(abiOf("LaunchpadFactory"));
const collectionCD = new CallData(abiOf("LaunchCollection"));
const factoryV2CD = new CallData(abiOf("LaunchpadFactoryV2"));
const collectionV2CD = new CallData(abiOf("LaunchCollectionV2"));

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
  "CollectionCreated", "Minted", "trust_info"].map((n) => [n, hash.getSelectorFromName(n)]));

const FACTORY = a64("0x01fac70000000000000000000000000000000000000000000000000000000f1");
const FACTORY_V2 = a64("0x02fac70000000000000000000000000000000000000000000000000000000f2");
const sha256n = (str) => BigInt("0x" + crypto.createHash("sha256").update(Buffer.from(str, "utf8")).digest("hex"));
const AUTO_FREEZE = 604800;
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
  rar: "bafybeiraritytraitsfolder0000000000000000000000000000000",
};
/** Traits of the rarity test folder (CID.rar): 8 tokens, #3 rarest, #7 lacks "Spin". */
const rarTraits = (id) => [
  ...(id === 7 ? [] : [{ trait_type: "Spin", value: id % 2 ? "Up" : "Down" }]),
  { trait_type: "Charge", value: id === 3 ? "Exotic" : "Neutral" },
  { trait_type: "Glow", value: id % 4 === 0 ? "Bright" : "Dim" },
];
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
    platformV2: { owner: PLATFORM_OWNER, treasury: PTREASURY, feeBps: 400, paused: false, classHash: "0x5678ef" },
    cols: [],
    receipts: new Map(),
    invokes: [],
    rpcDown: false,
    nonce: 1,
  };
  const add = (o) => {
    const serial = chain.cols.length;
    const reg = (o && o.factory) || FACTORY;
    const index = chain.cols.filter((x) => same(x.factory, reg)).length;
    const c = {
      address: a64(0xc011ec7000n + BigInt(serial)),
      creator: OTHER, index, createdAt: NOW - 86400 * (10 - serial), feeBps: 500, verified: false, hidden: false,
      name: "Collection " + index, symbol: "C" + index,
      contractUri: b64json({ name: "x", description: "A test collection.", image: `ipfs://${CID.img}` }),
      hiddenUri: `ipfs://${CID.hidden}`, baseUri: "",
      minted: 0n, supply: 100n, price: 10n * STRK_UNIT, token: STRK, saleActive: true, maxPerWallet: 5, revealed: false,
      mintStart: 0, frozen: false, royaltyBps: 500, royaltyReceiver: OTHER, owner: OTHER, treasury: OTHER, factory: FACTORY,
      owners: new Map(), mintedBy: new Map(),
      // v2 trust pack (ignored for v1 collections)
      commit: 0n, reserve: 0, reserveMinted: 0, revealedAt: 0,
      ...o,
    };
    if (c.revealed && !c.revealedAt && same(c.factory, FACTORY_V2)) c.revealedAt = NOW;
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

const ba = (str) => CallData.compile([byteArray.byteArrayFromString(str)]).map(hex);
const u256f = (v) => [hex(BigInt(v) & ((1n << 128n) - 1n)), hex(BigInt(v) >> 128n)];
const entryFelts = (c) => [c.address, c.creator, hex(c.index), hex(c.createdAt), hex(c.feeBps), c.verified ? "0x1" : "0x0", c.hidden ? "0x1" : "0x0"];

class RpcError extends Error { constructor(code, message) { super(message); this.code = code; } }

const isV2Col = (c) => same(c.factory, FACTORY_V2);
const regCols = (chain, reg) => chain.cols.filter((c) => same(c.factory, reg));
/** v2: metadata freezes 7 days after the reveal. */
const frozenNow = (c) => c.frozen || (isV2Col(c) && c.revealed && NOW >= c.revealedAt + AUTO_FREEZE);

function callContract(chain, to, sel, cd) {
  if (same(to, FACTORY) || same(to, FACTORY_V2)) {
    const reg = same(to, FACTORY) ? FACTORY : FACTORY_V2;
    const p = reg === FACTORY ? chain.platform : chain.platformV2;
    const cols = regCols(chain, reg);
    if (same(sel, SEL.platform_info)) return [p.owner, p.treasury, hex(p.feeBps), hex(1000), STRK, p.classHash, hex(cols.length), p.paused ? "0x1" : "0x0"];
    if (same(sel, SEL.collections_page)) {
      const start = Number(BigInt(cd[0])), count = Math.min(Number(BigInt(cd[1])), 100);
      const rows = cols.slice(start, start + count);
      return [hex(rows.length), ...rows.flatMap(entryFelts)];
    }
    const col = cd[0] && cols.find((c) => same(c.address, cd[0]));
    if (same(sel, SEL.is_collection)) return [col ? "0x1" : "0x0"];
    if (same(sel, SEL.collection_entry)) { if (!col) throw new RpcError(40, "Not a launchpad collection"); return entryFelts(col); }
    if (same(sel, SEL.creator_collection_count)) return [hex(cols.filter((c) => same(c.creator, cd[0])).length)];
    if (same(sel, SEL.creator_collection_at)) return [cols.filter((c) => same(c.creator, cd[0]))[Number(BigInt(cd[1]))].address];
  }
  if (same(to, STRK) && same(sel, SEL.balance_of)) return u256f(1000n * STRK_UNIT);
  const c = chain.cols.find((x) => same(x.address, to));
  if (!c) throw new RpcError(20, "Contract not found");
  if (same(sel, SEL.launch_info)) {
    return [...u256f(c.minted), ...u256f(c.supply), ...u256f(c.price), c.token, c.saleActive ? "0x1" : "0x0", hex(c.maxPerWallet), c.revealed ? "0x1" : "0x0",
      hex(c.mintStart), hex(NOW), frozenNow(c) ? "0x1" : "0x0", hex(c.feeBps), hex(c.royaltyBps), c.owner, c.treasury, c.factory];
  }
  if (same(sel, SEL.trust_info)) {
    if (!isV2Col(c)) throw new RpcError(21, "Entry point not found");
    const pub = c.minted - BigInt(c.reserveMinted);
    return [hex(2), ...u256f(c.commit), hex(c.reserve), hex(c.reserveMinted), ...u256f(pub), hex(c.revealedAt), hex(c.revealed ? c.revealedAt + AUTO_FREEZE : 0), pub > 0n ? "0x1" : "0x0"];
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
      if (NOW < c.mintStart) throw "Mint has not started";
      if (c.minted + BigInt(qty) > c.supply) throw "Exceeds max supply";
      if (isV2Col(c) && (same(account, c.owner) || same(account, c.treasury))) {
        if (c.reserveMinted + qty > c.reserve) throw "Creator reserve exceeded";
        c.reserveMinted += qty;
      }
      const first = c.minted + 1n;
      for (let i = 0; i < qty; i++) c.owners.set(Number(first) + i, account);
      c.minted += BigInt(qty);
      c.mintedBy.set(account, (c.mintedBy.get(account) || 0) + qty);
      const fee = (amount * BigInt(c.feeBps)) / 10000n;
      events.push({ from_address: c.address, keys: [SEL.Minted, account], data: [...u256f(first), hex(qty), ...u256f(amount), ...u256f(fee)] });
      k++;
      continue;
    }
    if (same(to, FACTORY) || same(to, FACTORY_V2)) {
      const reg = same(to, FACTORY) ? FACTORY : FACTORY_V2;
      const p = reg === FACTORY ? chain.platform : chain.platformV2;
      if (ep === "create_collection") {
        if (p.paused) throw "Creation is paused";
        let i = 0; const s = [];
        for (let j = 0; j < 5; j++) { const [v, n] = readBA(cd, i); s.push(v); i = n; }
        const supply = BigInt(cd[i]) + (BigInt(cd[i + 1]) << 128n);
        const price = BigInt(cd[i + 2]) + (BigInt(cd[i + 3]) << 128n);
        const limit = Number(BigInt(cd[i + 4])), start = Number(BigInt(cd[i + 5])), royalty = Number(BigInt(cd[i + 6])), treasury = cd[i + 7];
        if (price <= 0n) throw "Price must be > 0";
        let v2 = {};
        if (reg === FACTORY_V2) {
          if (cd.length !== i + 11) throw "v2 calldata: bad length";
          const commit = BigInt(cd[i + 8]) + (BigInt(cd[i + 9]) << 128n);
          const reserve = Number(BigInt(cd[i + 10]));
          if (BigInt(reserve) * 10000n > supply * 1000n) throw "Reserve above 10%";
          if (s[4].length && commit !== 0n && sha256n(s[4]) !== commit) throw "Reveal does not match commit";
          v2 = { commit, reserve, revealedAt: s[4].length ? NOW : 0 };
        } else if (cd.length !== i + 8) throw "v1 calldata: bad length";
        const c = chain.add({
          name: s[0], symbol: s[1], contractUri: s[2], hiddenUri: s[3], baseUri: s[4], revealed: s[4].length > 0,
          supply, price, maxPerWallet: limit, mintStart: start, royaltyBps: royalty, creator: account, owner: account,
          treasury: BigInt(treasury) === 0n ? account : a64(treasury), royaltyReceiver: account, createdAt: NOW, feeBps: p.feeBps,
          factory: reg, ...v2,
        });
        events.push({ from_address: reg, keys: [SEL.CollectionCreated, c.address, account], data: [hex(c.index), hex(p.feeBps)] });
        continue;
      }
      if (!same(account, p.owner)) throw "Caller is not the owner";
      if (ep === "set_platform_fee_bps") { p.feeBps = Number(BigInt(cd[0])); continue; }
      if (ep === "set_platform_treasury") { p.treasury = a64(cd[0]); continue; }
      if (ep === "set_creation_paused") { p.paused = BigInt(cd[0]) === 1n; continue; }
      const c = regCols(chain, reg).find((x) => same(x.address, cd[0]));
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
      case "set_mint_price": {
        const np = BigInt(cd[0]) + (BigInt(cd[1]) << 128n);
        if (np === 0n) throw "Price must be > 0";
        if (isV2Col(c) && c.minted - BigInt(c.reserveMinted) > 0n && np > c.price) throw "Price can only go down";
        c.price = np;
        break;
      }
      case "set_max_per_wallet": c.maxPerWallet = Number(BigInt(cd[0])); break;
      case "reduce_max_supply": c.supply = BigInt(cd[0]) + (BigInt(cd[1]) << 128n); break;
      case "set_treasury": c.treasury = a64(cd[0]); break;
      case "set_royalty": c.royaltyReceiver = a64(cd[0]); c.royaltyBps = Number(BigInt(cd[1])); break;
      case "set_contract_uri": c.contractUri = readBA(cd, 0)[0]; break;
      case "set_unrevealed_uri": c.hiddenUri = readBA(cd, 0)[0]; break;
      case "reveal": {
        const u = readBA(cd, 0)[0];
        if (frozenNow(c)) throw "Metadata is frozen";
        if (isV2Col(c) && c.commit !== 0n && sha256n(u) !== c.commit) throw "Reveal does not match commit";
        if (isV2Col(c) && !c.revealed) c.revealedAt = NOW;
        c.baseUri = u;
        c.revealed = true;
        break;
      }
      case "reserve_mint": {
        if (!isV2Col(c)) throw "Entry point not found";
        const qty = Number(BigInt(cd[1]));
        if (c.reserveMinted + qty > c.reserve) throw "Creator reserve exceeded";
        if (c.minted + BigInt(qty) > c.supply) throw "Exceeds max supply";
        const first = c.minted + 1n;
        for (let k = 0; k < qty; k++) c.owners.set(Number(first) + k, a64(cd[0]));
        c.minted += BigInt(qty);
        c.reserveMinted += qty;
        break;
      }
      case "freeze_metadata": c.frozen = true; break;
      default: throw "unknown collection call " + ep;
    }
  }
  return events;
}

/** One JSON-RPC request against the fake chain (used by the page and by the sponsor function). */
function rpcOne(chain, q) {
  try {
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

// ---------------------------------------------------------------------------
// Gas-free mints: the real functions/api/sponsor.js, a fake SNIP-29 paymaster and a fake KV
// ---------------------------------------------------------------------------
const SPONSOR_URL = "https://sponsor.test/api/sponsor";
const PM_KEY = "test-paymaster-key-0123456789";
const FORWARDER = a64("0x0127021a1b5a52d3174c2ab077c2b043c80369250d29428cee956d76ee51584f");
const FAKE_SIG = ["0x5157", "0x1a2b"];
const NAME_OF = new Map(["approve", "mint", "transfer"].map((n) => [BigInt(hash.getSelectorFromName(n)), n]));
const today = () => new Date().toISOString().slice(0, 10);

function makeSponsor(chain, { key = PM_KEY, kv = true, fee = 2n * 10n ** 16n, extraCall = false, env = {} } = {}) {
  const store = new Map();
  const sp = {
    builds: [], executes: [], keysSeen: [], hits: [], store,
    opts: { fee, extraCall },
    env: {
      AVNU_API_KEY: key, SPONSOR_FACTORIES: `${FACTORY},${FACTORY_V2}`, SPONSOR_NETWORK: "mainnet",
      RPC_URL: "https://rpc.test/server", PAYMASTER_URL: "https://paymaster.test",
      ...(kv ? { SPONSOR_KV: { get: async (k) => (store.has(k) ? store.get(k) : null), put: async (k, v) => { store.set(k, v); } } } : {}),
      ...env,
    },
  };
  const reply = (x) => new Response(JSON.stringify(x), { headers: { "content-type": "application/json" } });
  sp.fetch = async (url, init) => {
    const q = JSON.parse(init.body);
    if (url === "https://rpc.test/server") return reply(rpcOne(chain, q));
    if (url !== "https://paymaster.test") throw new Error("unexpected fetch " + url);
    const k = init.headers["x-paymaster-api-key"];
    sp.keysSeen.push(k);
    if (k !== PM_KEY) return reply({ jsonrpc: "2.0", id: q.id, error: { code: 163, message: "An error occurred (UNKNOWN_ERROR)", data: "x-paymaster-api-key is invalid" } });
    if (q.method === "paymaster_buildTransaction") {
      sp.builds.push(q.params);
      const calls = q.params.transaction.invoke.calls.map((c) => ({ To: c.to, Selector: c.selector, Calldata: c.calldata }));
      if (sp.opts.extraCall) calls.push({ To: STRK, Selector: hash.getSelectorFromName("transfer"), Calldata: [FORWARDER, "0x1", "0x0"] });
      return reply({ jsonrpc: "2.0", id: q.id, result: {
        type: "invoke",
        typed_data: {
          types: { StarknetDomain: [], OutsideExecution: [], Call: [] },
          domain: { name: "Account.execute_from_outside", version: "2", chainId: "SN_MAIN", revision: "1" },
          primaryType: "OutsideExecution",
          message: { Caller: FORWARDER, Nonce: "0x85a1249e", "Execute After": "0x1", "Execute Before": hex(NOW + 3600), Calls: calls },
        },
        parameters: { version: "0x1", fee_mode: { mode: "sponsored", tip: "normal" }, time_bounds: null },
        fee: { gas_token_price_in_strk: hex(10n ** 18n), estimated_fee_in_strk: hex(sp.opts.fee), estimated_fee_in_gas_token: hex(sp.opts.fee),
          suggested_max_fee_in_strk: hex(sp.opts.fee * 6n), suggested_max_fee_in_gas_token: hex(sp.opts.fee * 6n) },
      } });
    }
    if (q.method === "paymaster_executeTransaction") {
      const inv = q.params.transaction.invoke;
      sp.executes.push(q.params);
      if (inv.signature.length !== FAKE_SIG.length || !inv.signature.every((x, i) => same(x, FAKE_SIG[i]))) {
        return reply({ jsonrpc: "2.0", id: q.id, error: { code: 153, message: "An error occurred (INVALID_SIGNATURE)" } });
      }
      const user = a64(inv.user_address);
      const calls = inv.typed_data.message.Calls.map((c) => ({ contract_address: c.To, entry_point: NAME_OF.get(BigInt(c.Selector)), calldata: c.Calldata }));
      const h = hex(0xfee000n + BigInt(chain.nonce++));
      try {
        chain.receipts.set(h, { transaction_hash: h, execution_status: "SUCCEEDED", finality_status: "ACCEPTED_ON_L2", events: applyCalls(chain, calls, user) });
      } catch (e) {
        chain.receipts.set(h, { transaction_hash: h, execution_status: "REVERTED", finality_status: "ACCEPTED_ON_L2", revert_reason: String(e), events: [] });
      }
      return reply({ jsonrpc: "2.0", id: q.id, result: { transaction_hash: h, tracking_id: "0x1" } });
    }
    return reply({ jsonrpc: "2.0", id: q.id, error: { code: -32601, message: "method not found" } });
  };
  /** Calls the real function: { status, body }. */
  sp.call = async (method, body) => {
    const init = { method, headers: { "content-type": "application/json" } };
    if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);
    const r = await handleSponsor(new Request(SPONSOR_URL, init), sp.env, sp.fetch);
    const text = await r.text();
    sp.hits.push(method);
    return { status: r.status, text, body: JSON.parse(text), headers: r.headers };
  };
  return sp;
}

// ---------------------------------------------------------------------------
// Page setup: routes for config, RPC, IPFS; fake wallet
// ---------------------------------------------------------------------------
// Replaces whatever factory address config.js holds (the live mainnet one included).
function configJs(factory, { genesis = "", v2 = "", sponsor = "" } = {}) {
  return fs.readFileSync(path.join(SITE, "config.js"), "utf8")
    .replace(/factoryAddress: "[^"]*"/, `factoryAddress: "${factory}"`)
    .replace(/factoryV2Address: "[^"]*"/, `factoryV2Address: "${v2}"`)
    .replace(/sponsorUrl: "[^"]*"/, `sponsorUrl: "${sponsor}"`)
    .replace(/featured: \[[^\]]*\]/, `featured: ["${a64(0xc011ec7000n)}"]`)
    .replace(/genesisCollection: "[^"]*"/, `genesisCollection: "${genesis}"`)
    .replace(/mainnet: \[[^\]]*\]/, 'mainnet: ["https://rpc.test/mainnet"]');
}

async function openPage(browser, chain, { factory = FACTORY, v2 = "", account = ACCOUNT, mobile = false, reject = false, genesis = "", mockWallet = true, sponsor = null, rejectSign = false } = {}) {
  const context = await browser.newContext(mobile ? { ...devices["iPhone 13"] } : { viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  await page.route(/\/config\.js$/, (r) => r.fulfill({ contentType: "text/javascript", body: configJs(factory, { genesis, v2, sponsor: sponsor ? SPONSOR_URL : "" }) }));
  page.sponsorRequests = 0;
  page.on("request", (rq) => { if (rq.url().startsWith("https://sponsor.test/")) page.sponsorRequests++; });
  if (sponsor) {
    // The real Pages Function, called in-process (the site itself would reach it same-origin).
    await page.route(SPONSOR_URL, async (route) => {
      const rq = route.request();
      const init = { method: rq.method(), headers: { "content-type": "application/json" } };
      if (rq.method() === "POST") init.body = rq.postData();
      const r = await handleSponsor(new Request(SPONSOR_URL, init), sponsor.env, sponsor.fetch);
      const body = await r.text();
      sponsor.pageBodies = (sponsor.pageBodies || []).concat(body);
      await route.fulfill({ status: r.status, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body });
    });
  }
  await page.route("https://rpc.test/**", async (route) => {
    if (chain.rpcDown) return route.fulfill({ status: 503, body: "down" });
    const body = JSON.parse(route.request().postData());
    const one = (q) => rpcOne(chain, q);
    const out = Array.isArray(body) ? body.map(one) : one(body);
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(out) });
  });
  const ipfs = async (rt) => {
    // Public gateways answer with CORS headers (the receipt card draws the art on a canvas).
    const route = { fulfill: (o) => rt.fulfill({ ...o, headers: { "access-control-allow-origin": "*", ...(o.contentType ? { "content-type": o.contentType } : {}) } }) };
    const p = new URL(rt.request().url()).pathname.replace(/^\/ipfs\//, "");
    if (p.startsWith(CID.rar + "/")) {
      const id = Number(p.split("/")[1]);
      if (!(id >= 1 && id <= 8)) return route.fulfill({ status: 404, body: "" });
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ name: "Rare Bird #" + id, image: `ipfs://${CID.img}`, attributes: rarTraits(id) }) });
    }
    if (p === CID.coll) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ description: "Cats from IPFS.", image: `ipfs://${CID.img}` }) });
    if (p === CID.img) return route.fulfill({ contentType: "image/svg+xml", body: svg("◆", 200) });
    if (p === CID.hidden) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ name: "Unrevealed", image: `ipfs://${CID.hiddenImg}` }) });
    if (p === CID.hiddenImg) return route.fulfill({ contentType: "image/svg+xml", body: svg("?", 270) });
    if (p.startsWith(CID.meta + "/")) {
      const id = Number(p.split("/")[1]);
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ name: "Superposed #" + id, description: "Revealed.", image: `ipfs://${CID.img}`, attributes: [{ trait_type: "State", value: "Ground" }] }) });
    }
    return route.fulfill({ status: 404, body: "" });
  };
  for (const g of ["https://ipfs.io/ipfs/**", "https://dweb.link/ipfs/**", "https://gateway.pinata.cloud/ipfs/**", "https://ipfs.filebase.io/ipfs/**"]) await page.route(g, ipfs);

  page.signed = [];
  await page.exposeFunction("__sign", (tdJson) => {
    page.signed.push(JSON.parse(tdJson));
    return rejectSign ? "reject" : JSON.stringify(FAKE_SIG);
  });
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
          if (type === "wallet_signTypedData") {
            const r = await window.__sign(JSON.stringify(params));
            if (r === "reject") throw new Error("User abort");
            return JSON.parse(r);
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
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" })); // html has scroll-behavior: smooth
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
  check((await text(page, "#statCount")) === "Soon", "A2 preview mode: stats show Soon");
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
  check((await text(page, "#statCount")) === "6" && (await text(page, "#statFee")) === "5%", "B5 platform stats from platform_info");
  const supCard = page.locator("#grid .c-card", { hasText: "Superposed" });
  check((await supCard.locator(".chip-verified").count()) === 1, "B6 verified badge on verified collection");
  const catCard = page.locator("#grid .c-card", { hasText: "Cyber Cats" });
  check((await catCard.locator(".chip-warn").innerText()).includes("Unverified"), "B7 amber Unverified chip");
  const seals = await page.evaluate(() => {
    const lum = (c) => { const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const v = document.querySelector("#grid .chip-verified"), w = document.querySelector("#grid .chip-warn");
    const lv = lum(getComputedStyle(v).backgroundColor), lw = lum(getComputedStyle(w).backgroundColor);
    return { texts: [v.textContent, w.textContent].join(), ratio: (Math.max(lv, lw) + 0.05) / (Math.min(lv, lw) + 0.05) };
  });
  check(seals.texts === "Verified,Unverified" && seals.ratio >= 3, `B27 Verified and Unverified seals differ in lightness, not only hue (${seals.ratio.toFixed(1)}:1), plain-text labels: ${seals.texts}`);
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
  // Removing a stat or a rule must never leave a hole in a row (grid rules, not fixed counts).
  const rowsFilled = (sel, pg = page) => pg.evaluate((s) => {
    const box = document.querySelector(s), b = box.getBoundingClientRect(), cs = getComputedStyle(box);
    const L = b.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft), R = b.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
    const rows = new Map();
    for (const c of box.children) {
      const r = c.getBoundingClientRect(), k = Math.round(r.top), row = rows.get(k) || { l: Infinity, r: -Infinity };
      row.l = Math.min(row.l, r.left); row.r = Math.max(row.r, r.right); rows.set(k, row);
    }
    return box.children.length + (([...rows.values()].every((row) => Math.abs(row.l - L) < 2 && Math.abs(row.r - R) < 2)) ? " ok" : " gap");
  }, sel);
  const layouts = [await rowsFilled(".telemetry-bar .stats"), await rowsFilled(".rules-matrix")];
  await page.evaluate(() => { document.querySelector(".telemetry-bar .stat:last-child").remove(); document.querySelector(".rules-matrix > :last-child").remove(); });
  layouts.push(await rowsFilled(".telemetry-bar .stats"), await rowsFilled(".rules-matrix"));
  await page.evaluate(() => document.querySelector(".rules-matrix > :last-child").remove());
  layouts.push(await rowsFilled(".rules-matrix"));
  await page.setViewportSize({ width: 900, height: 900 });
  await page.evaluate(() => document.querySelector(".rules-matrix > :last-child").remove());
  layouts.push(await rowsFilled(".rules-matrix"), await rowsFilled(".telemetry-bar .stats"));
  check(layouts.every((x) => x.endsWith(" ok")), "B28 stats strip and rules matrix keep full rows when items are removed: " + layouts.join(", "));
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
  // Page-level overflow guards can hide clipping, so audit every box and text run in the hero (390 px, then 320 px).
  const heroCut = () => m.evaluate(() => {
    const W = document.documentElement.clientWidth, out = [];
    const name = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className.trim() ? "." + e.className.trim().split(/\s+/).join(".") : "");
    const shown = (e) => { for (let p = e; p; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.display === "none" || cs.visibility === "hidden") return false; } return true; };
    const cutBy = (r, e) => {
      if (r.left < -0.5 || r.right > W + 0.5) return "viewport";
      for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
        const pr = p.getBoundingClientRect();
        if (r.left < pr.left - 0.5 || r.right > pr.right + 0.5 || r.top < pr.top - 0.5 || r.bottom > pr.bottom + 0.5) return name(p);
      }
      return "";
    };
    const hero = document.querySelector(".hero");
    const walk = document.createTreeWalker(hero, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      if (!t.textContent.trim() || !shown(t.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const r of range.getClientRects()) { const why = r.width && cutBy(r, t.parentElement); if (why) { out.push(`"${t.textContent.trim().slice(0, 24)}" cut by ${why}`); break; } }
    }
    for (const e of hero.querySelectorAll("*")) {
      if (!shown(e)) continue;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const why = cutBy(r, e);
      if (why) out.push(`${name(e)} cut by ${why}`);
      if (getComputedStyle(e).overflowX !== "visible" && e.scrollWidth > e.clientWidth + 1) out.push(`${name(e)} content wider than its box`);
    }
    return out;
  });
  const cut = await heroCut();
  await m.setViewportSize({ width: 320, height: 640 });
  await m.waitForTimeout(200);
  cut.push(...(await heroCut()));
  check(cut.length === 0 && !(await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), "B29 390 and 320 px: nothing in the home hero is clipped, no horizontal overflow at 320 px " + cut.slice(0, 4).join(" | "));
  const mobileStats = [await rowsFilled(".telemetry-bar .stats", m)];
  await m.evaluate(() => document.querySelector(".telemetry-bar .stat:last-child").remove());
  mobileStats.push(await rowsFilled(".telemetry-bar .stats", m));
  check(mobileStats.every((x) => x.endsWith(" ok")), "B30 320 px: two-column stats keep full rows with an odd number of stats: " + mobileStats.join(", "));
  await m.context().close();
}

// C. Collection page + mint
{
  const chain = makeChain();
  const sup = chain.cols[0];
  // Trust state as rendered: profile seal, mint-panel seal, status pill, quantity stepper.
  const trust = (pg) => pg.evaluate(() => {
    const t = (sel) => { const e = document.querySelector(sel); return e ? e.className.replace(/^chip /, "") + ":" + e.textContent : ""; };
    return {
      profile: t("#cTrust .chip"), panel: t(".mint-head > .chip:not(#saleChip)"),
      pill: document.getElementById("saleChip").hidden ? "hidden" : document.getElementById("saleChip").textContent,
      stepper: ["qtyMinus", "qtyPlus", "qtyMax"].map((id) => document.getElementById(id).disabled ? "off" : "on").join("/"),
      seals: document.querySelectorAll("main .chip-verified, main .chip-warn, main .chip-danger").length,
      symbol: (document.querySelector("#cChips .symbol:not(.chip)") || {}).textContent || "",
    };
  });
  const page = await openPage(browser, chain);
  await page.goto(BASE + "collection.html?c=" + sup.address);
  await page.waitForFunction(() => document.getElementById("cName").textContent === "Superposed");
  await page.waitForSelector("#detailsList dt");
  check((await page.locator("#banners .banner").count()) === 0, "C1 verified collection: no warning banner");
  const exLinks = await page.$$eval('a[href*="voyager"]', (as) => as.map((a) => a.getAttribute("href")));
  const detailLinks = await page.$$eval("#detailsList a[href]", (as) => as.map((a) => a.getAttribute("href")));
  check(exLinks.length >= 6 && exLinks.every((h) => /^https:\/\/voyager\.online\/(contract|tx)\/0x[0-9a-f]{64}$/.test(h)) && detailLinks.length === 5 && detailLinks.includes("https://voyager.online/contract/" + STRK),
    "C1b explorer links are voyager.online/contract/0x… with a single slash (contract, creator, owner, payout, STRK): " + exLinks[0]);
  const seo = await page.evaluate(() => ({ canonical: (document.querySelector('link[rel="canonical"]') || {}).href, robots: document.querySelector('meta[name="robots"]'), desc: document.querySelector('meta[name="description"]').content }));
  check(seo.canonical === "https://starkquanta.com/collection?c=" + sup.address && !seo.robots && seo.desc.startsWith("Mint Superposed NFTs"), "S1 collection page: canonical URL + description, indexable");
  check((await text(page, "#saleChip")) === "Live" && (await text(page, "#price")) === "44 STRK", "C2 live status and price");
  let ts = await trust(page);
  check(ts.profile === "chip-verified:Verified" && ts.panel === "chip-verified:Verified" && ts.seals === 2 && ts.symbol === "QBIT", "C32 verified: Verified seal on the profile and the mint panel, symbol as plain text " + JSON.stringify(ts));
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

  // R. Mint receipt with one-tap sharing
  await page.waitForSelector("#receiptDialog[open]");
  const rc = await page.evaluate(() => ({
    title: document.getElementById("rcptTitle").textContent,
    ids: document.getElementById("rcptIds").textContent,
    lines: [...document.querySelectorAll("#receiptDialog .receipt-lines dd")].map((d) => d.textContent),
    x: document.getElementById("rcptX").href, tg: document.getElementById("rcptTg").href,
    rel: document.getElementById("rcptX").rel + "|" + document.getElementById("rcptTg").rel,
    tx: document.querySelector("#receiptDialog .receipt-lines a").getAttribute("href"),
  }));
  const xu = new URL(rc.x), tu = new URL(rc.tg);
  const sharedUrl = new URL(xu.searchParams.get("url"));
  check(rc.title === "Superposed" && rc.ids === "#4, #5" && rc.lines[0] === "88 STRK" && rc.lines[1] === "83.6 STRK" && rc.lines[2] === "4.4 STRK" && /^https:\/\/voyager\.online\/tx\/0x[0-9a-f]+$/.test(rc.tx),
    "R1 receipt: collection, token ids, paid / creator / fee split from the Minted event, tx link " + JSON.stringify(rc.lines));
  check(xu.origin === "https://twitter.com" && xu.pathname === "/intent/tweet" && xu.searchParams.get("text").includes("Superposed #4, #5")
    && sharedUrl.pathname.endsWith("/collection.html") && same(sharedUrl.searchParams.get("c"), sup.address) && sharedUrl.searchParams.get("t") === "4" && rc.rel.split("|").every((r) => r.includes("noopener")),
    "R2 Share on X: tweet intent with the text and a link that opens token #4: " + xu.searchParams.get("text"));
  check(tu.origin === "https://t.me" && tu.pathname === "/share/url" && tu.searchParams.get("url") === sharedUrl.href && tu.searchParams.get("text") === xu.searchParams.get("text"),
    "R3 Share on Telegram: t.me/share/url with the same link and text");
  await page.waitForFunction(() => document.querySelector("#receiptDialog .receipt-media.loaded"));
  const [dlR] = await Promise.all([page.waitForEvent("download"), page.click("#rcptPng")]);
  const pngR = fs.readFileSync(await dlR.path());
  check(dlR.suggestedFilename() === "superposed-4.png" && pngR.subarray(1, 4).toString() === "PNG" && pngR.readUInt32BE(16) === 1080 && pngR.readUInt32BE(20) === 1350 && pngR.length > 20000,
    `R4 Save image: a 1080×1350 PNG receipt card with the art (${pngR.length} bytes)`);
  await shot(page, "collection-receipt");
  await page.click("#rcptClose");
  await page.waitForSelector("#receiptDialog", { state: "detached" });
  check((await page.locator("#mintStatus .linklike").count()) === 2, "R5 receipt closes; the status line keeps 'See in gallery' and 'Receipt'");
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
  check((await text(p2, "#banners")).includes("Unverified collection"), "C20 unverified: amber caution banner");
  await p2.waitForFunction(() => document.getElementById("saleChip").textContent === "Upcoming");
  check((await text(p2, "#countdown")).startsWith("Starts in"), "C21 upcoming: countdown");
  check((await p2.locator("#mintBtn").isDisabled()) && (await text(p2, "#mintBtn")) === "Not started yet", "C22 upcoming: mint disabled");
  await p2.waitForSelector("#cTrust .chip");
  ts = await trust(p2);
  check(ts.profile === "chip-warn:Unverified" && ts.panel === "chip-warn:Unverified" && ts.seals === 2 && ts.pill === "Upcoming"
    && (await p2.locator("#banners .banner-danger").count()) === 0, "C33 unverified: Unverified seal on the profile and the mint panel, caution banner is not the danger style " + JSON.stringify(ts));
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
  await p3.waitForSelector("#cTrust .chip");
  ts = await trust(p3);
  check(ts.profile === "chip-danger:Removed" && ts.panel === "chip-danger:Removed" && ts.pill === "hidden" && ts.stepper === "off/off/off", "C34 removed: Removed seal, no Live pill, quantity stepper disabled " + JSON.stringify(ts));
  await p3.goto(BASE + "collection.html?c=" + chain.cols[5].address);
  await p3.waitForFunction(() => document.getElementById("mintBtn").textContent === "Minting disabled");
  check((await text(p3, "#banners")).includes("official STRK"), "C25 wrong payment token: minting disabled");
  await p3.waitForSelector("#cTrust .chip");
  ts = await trust(p3);
  check(ts.pill === "hidden" && ts.stepper === "off/off/off" && ts.profile === "chip-warn:Unverified", "C35 wrong payment token: no Live pill, quantity stepper disabled " + JSON.stringify(ts));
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

// V. Contract v2 trust pack: two registries, trust rows, reserve, locked reveal, price lock
function makeV2Chain() {
  const chain = makeChain();
  const q = chain.add({
    factory: FACTORY_V2, name: "Quantum Trust", symbol: "QT", creator: ACCOUNT, owner: ACCOUNT, treasury: ACCOUNT, royaltyReceiver: ACCOUNT,
    verified: true, price: 10n * STRK_UNIT, supply: 100n, minted: 5n, reserve: 10, reserveMinted: 2, feeBps: 400,
    commit: sha256n(`ipfs://${CID.rar}/`),
  });
  for (const [id, o] of [[1, ACCOUNT], [2, ACCOUNT], [3, OTHER], [4, OTHER], [5, OTHER]]) q.owners.set(id, o);
  return { chain, q };
}
const walletBack = (page) => page.waitForFunction(() => document.getElementById("walletBtn").textContent.includes("…"));
{
  const { chain, q } = makeV2Chain();
  const page = await openPage(browser, chain, { v2: FACTORY_V2 });
  await page.goto(BASE + "index.html");
  await page.waitForSelector("#grid .c-card:not(.skeleton)");
  await page.waitForTimeout(300);
  const names = await page.$$eval("#grid .c-card h3", (n) => n.map((x) => x.textContent));
  check(names[0] === "Quantum Trust" && names.includes("Superposed") && names.length === 5 && (await text(page, "#statCount")) === "7" && (await text(page, "#statFee")) === "4%",
    "V1 home lists the v2 registry first, then every v1 collection; stats count both, fee from v2: " + names.join(", "));

  await page.goto(BASE + "collection.html?c=" + q.address);
  await page.waitForFunction(() => document.getElementById("cName").textContent === "Quantum Trust");
  await page.waitForFunction(() => document.getElementById("detailsList").textContent.includes("Creator reserve"));
  const det = await page.$$eval("#detailsList dt", (dts) => Object.fromEntries(dts.map((dt) => [dt.textContent, dt.nextElementSibling.textContent])));
  check(det["Reveal"].startsWith("Locked at launch") && det["Creator reserve"].startsWith("2 of 10 used") && det["Price lock"].startsWith("Active") && det["Auto-freeze"].includes("7 days after the reveal"),
    "V2 v2 collection page shows the trust pack: locked reveal, reserve 2 of 10, price lock, auto-freeze " + JSON.stringify([det["Reveal"], det["Creator reserve"]]));
  check((await text(page, "#rulePaid")).includes("10 NFTs, 2 used"), "V3 'Before you mint' states the declared reserve instead of 'no free mint'");
  await page.locator("#details").screenshot({ path: path.join(SHOTS, "collection-v2-trust.png") });

  await connectWallet(page);
  await page.goto(BASE + "collection.html?c=" + chain.cols[0].address);
  await page.waitForFunction(() => document.getElementById("mintBtn").textContent === "Mint 1");
  check((await page.locator("#detailsList dt", { hasText: "Creator reserve" }).count()) === 0, "V4 a v1 collection stays listed and mintable next to v2 (no trust rows for v1)");

  await page.goto(BASE + "manage.html?c=" + q.address);
  await walletBack(page);
  await page.waitForFunction(() => document.getElementById("mName").textContent === "Quantum Trust" && !document.getElementById("reserveBox").hidden);
  check((await page.locator("#firstMintBox").isHidden()) && (await text(page, "#reserveLeft")).includes("8 of 10 left") && (await text(page, "#overview")).includes("Locked at launch"),
    "V5 creator panel (v2): the paid first mint is replaced by the creator reserve (8 of 10 left), trust rows in the overview");
  const before = chain.invokes.length;
  await page.fill("#reserveTo", OTHER);
  await page.fill("#reserveQty", "9");
  await page.click("#reserveBtn");
  check((await text(page, "#saleStatus")).includes("Only 8 left") && chain.invokes.length === before, "V6 reserve: asking for more than is left is refused before signing");
  await page.fill("#reserveQty", "3");
  await page.click("#reserveBtn");
  await page.waitForSelector("dialog.dialog[open] >> text=Mint from the creator reserve?");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("reserveLeft").textContent.includes("5 of 10 left"));
  const rcall = chain.invokes.at(-1)[0];
  check(rcall.entry_point === "reserve_mint" && same(rcall.contract_address, q.address) && same(rcall.calldata[0], OTHER) && BigInt(rcall.calldata[1]) === 3n && q.owners.get(8) === OTHER && q.reserveMinted === 5,
    "V7 reserve_mint(to, 3) signed; the public reserve counter moves to 5 of 10");

  const b2 = chain.invokes.length;
  await page.fill("#priceInput", "20");
  await page.click("#priceBtn");
  check((await text(page, "#priceStatus")).includes("can only go down") && chain.invokes.length === b2, "V8 price lock: a higher price is refused before signing once public minting started");
  await page.fill("#priceInput", "8");
  await page.click("#priceBtn");
  await page.waitForSelector("dialog.dialog[open] >> text=Change the price?");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("priceStatus").className.includes("ok"));
  check(q.price === 8n * STRK_UNIT, "V9 lowering the price still works");

  const b3 = chain.invokes.length;
  await page.fill("#revealInput", `ipfs://${CID.meta}/`);
  await page.click("#revealBtn");
  await page.waitForFunction(() => document.getElementById("metaStatus").textContent.includes("does not match"));
  check(chain.invokes.length === b3, "V10 locked reveal: a different folder is refused before signing (local sha256 check)");
  await page.fill("#revealInput", `ipfs://${CID.rar}/`);
  await page.click("#revealBtn");
  await page.waitForSelector("dialog.dialog[open] >> text=Matches the folder committed at launch");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForFunction(() => document.getElementById("metaState").textContent.includes("freezes automatically"));
  check(q.revealed && q.baseUri === `ipfs://${CID.rar}/` && q.revealedAt === NOW, "V11 the committed folder reveals; the auto-freeze date is shown");

  await page.goto(BASE + "create.html");
  await walletBack(page);
  await page.waitForSelector("#reserveField:not([hidden])");
  check((await text(page, "#ack2Text")).includes("reserve declared here") && !(await page.locator("#lockBox").isHidden()), "V12 launch form on v2: reserve field, lock-the-reveal field, rules mention the reserve");
  await page.fill("#fName", "Locked Owls");
  await page.fill("#fSymbol", "owl");
  await page.fill("#fImage", "ipfs://" + CID.img);
  await page.fill("#fPrice", "5");
  await page.fill("#fSupply", "50");
  await page.fill("#fLimit", "2");
  await page.fill("#fReserve", "6");
  check((await text(page, "#eReserve")).includes("Max 10% of supply (5"), "V13 a reserve above 10% of supply is refused");
  await page.fill("#fReserve", "5");
  await page.fill("#fLockBase", `ipfs://${CID.rar}`);
  check((await text(page, "#eLockBase")).includes("/"), "V14 the locked folder must end with /");
  await page.fill("#fLockBase", `ipfs://${CID.rar}/`);
  await page.check("#ack1");
  await page.check("#ack2");
  await page.click("#createBtn");
  await page.waitForSelector("dialog.dialog[open] >> text=Launch this collection?");
  const dlgV = await text(page, "dialog.dialog[open]");
  check(dlgV.includes("5 free NFTs for you") && dlgV.includes("Locked to ipfs://"), "V15 confirmation lists the reserve and the locked reveal");
  await page.click("dialog.dialog[open] .btn-primary");
  await page.waitForSelector("#successPanel:not([hidden])");
  const cc = chain.invokes.at(-1)[0];
  const cdv = cc.calldata;
  const sv = []; let kv = 0;
  for (let j = 0; j < 5; j++) { const [v, n] = readBA(cdv, kv); sv.push(v); kv = n; }
  const expectedV2 = factoryV2CD.compile("create_collection", {
    params: {
      name: sv[0], symbol: sv[1], contract_uri: sv[2], unrevealed_uri: sv[3], base_uri: "",
      max_supply: cairo.uint256(50), mint_price: cairo.uint256(5n * STRK_UNIT), max_per_wallet: 2, mint_start: 0, royalty_bps: 500, treasury: "0x0",
      reveal_commitment: cairo.uint256(sha256n(`ipfs://${CID.rar}/`)), creator_reserve: 5,
    },
  });
  check(same(cc.contract_address, FACTORY_V2) && sv[0] === "Locked Owls" && expectedV2.length === cdv.length && expectedV2.every((v, i) => BigInt(v) === BigInt(cdv[i])),
    "V16 create_collection goes to the v2 factory; calldata identical to starknet.js with the v2 ABI (commitment = sha256 of the folder, reserve 5)");
  const owl = chain.cols.at(-1);
  check(owl.factory === FACTORY_V2 && owl.reserve === 5 && owl.commit === sha256n(`ipfs://${CID.rar}/`) && same(await text(page, "#newAddress"), owl.address), "V17 success panel shows the new v2 collection");
  check((await page.evaluate((a) => localStorage.getItem("lp_lock_" + a), owl.address)) === `ipfs://${CID.rar}/`, "V18 the locked folder is remembered on this device for the reveal");
  check(page.errors.length === 0, "V19 no console errors on the v2 pages " + page.errors.join(" | "));
  await page.context().close();

  const admin = await openPage(browser, chain, { v2: FACTORY_V2, account: PLATFORM_OWNER });
  await admin.goto(BASE + "platform.html");
  await admin.waitForSelector("#factoryPick:not([hidden])");
  await admin.waitForFunction(() => document.querySelectorAll("#rows tr").length === 2);
  const opts = await admin.$$eval("#factorySelect option", (o) => o.map((x) => x.textContent));
  await admin.selectOption("#factorySelect", FACTORY);
  await admin.waitForFunction(() => document.querySelectorAll("#rows tr").length === 6);
  check(opts.length === 2 && opts[0].startsWith("v2") && opts[1].startsWith("v1") && (await text(admin, "#overview")).includes(FACTORY) && admin.errors.length === 0,
    "V20 platform admin: a factory picker switches between the v2 registry (2 collections) and the legacy v1 one (6)");
  await admin.context().close();
}

// N. My NFTs: every NFT of a wallet across both registries
{
  const { chain } = makeV2Chain();
  const soc = chain.cols[3]; // Sold Out Club, 50 minted
  for (let id = 1; id <= 50; id++) soc.owners.set(id, id === 7 || id === 42 ? ACCOUNT : OTHER);
  chain.cols[2].owners.set(1, ACCOUNT); chain.cols[2].minted = 1n; // removed collection: never shown
  chain.cols[5].owners.set(1, ACCOUNT); chain.cols[5].minted = 1n; // foreign payment token: never shown
  const page = await openPage(browser, chain, { v2: FACTORY_V2 });
  await page.goto(BASE + "mynfts.html");
  check((await text(page, "#myMsg")).includes("Connect your wallet") && (await page.locator("#myGroups .btn-primary").count()) === 1 && (await page.getAttribute(".topnav a[aria-current]", "href")) === "mynfts.html",
    "N1 My NFTs in the top navigation; not connected: asks to connect or paste an address");
  await connectWallet(page);
  await page.waitForFunction(() => document.querySelectorAll("#myGroups .my-group").length === 3 && document.getElementById("myProgress").hidden);
  const groups = await page.$$eval("#myGroups .my-group", (gs) => gs.map((g) => g.querySelector("b").textContent + ":" + [...g.querySelectorAll(".nft-card")].map((c) => c.dataset.id).join("/")));
  check(groups.join(" | ") === "Quantum Trust:2/1 | Sold Out Club:42/7 | Superposed:2" && (await text(page, "#myCount")) === "5" && (await text(page, "#myCols")) === "3" && (await text(page, "#myWalletLabel")) === "Your wallet",
    "N2 connected wallet: NFTs from the v2 and v1 registries, newest first; removed and foreign-token collections skipped: " + groups.join(" | "));
  const card42 = page.locator(`#myGroups .my-group[data-c="${soc.address}"] .nft-card[data-id="42"]`);
  check((await card42.getAttribute("href")) === `collection.html?c=${soc.address}&t=42`, "N3 each card opens the token on its collection page");
  await page.waitForFunction(() => document.querySelector("#myGroups .nft-card .media.loaded"));
  check(true, "N4 token art loads lazily from the token metadata");
  const shareX = new URL(await page.getAttribute("#myShareX", "href"));
  check(same(new URL(shareX.searchParams.get("url")).searchParams.get("a"), ACCOUNT) && shareX.searchParams.get("text").includes("5 NFTs from 3 collections"), "N5 portfolio share (?a=wallet) to X / Telegram");
  await shot(page, "mynfts");
  await page.goto(BASE + "mynfts.html?a=" + OTHER);
  await page.waitForFunction(() => document.getElementById("myCols").textContent === "3" && document.getElementById("myProgress").hidden);
  check((await text(page, "#myCount")) === "53" && (await text(page, "#myWalletLabel")) === "Wallet" && same(await page.inputValue("#lookupAddr"), OTHER), "N6 ?a=<address> shows any wallet read-only (53 NFTs)");
  await page.goto(BASE + "mynfts.html?a=" + NOT_A_COLLECTION);
  await page.waitForFunction(() => !document.getElementById("myMsg").hidden && document.getElementById("myMsg").textContent.includes("does not hold"));
  check((await text(page, "#myCount")) === "0", "N7 a wallet without NFTs gets a clear empty state");
  check(page.errors.length === 0, "N8 no console errors on My NFTs " + page.errors.join(" | "));
  await page.context().close();
  const pm = await openPage(browser, chain, { v2: FACTORY_V2, mobile: true });
  await pm.goto(BASE + "mynfts.html?a=" + ACCOUNT);
  await pm.waitForFunction(() => document.getElementById("myCols").textContent === "3" && document.getElementById("myProgress").hidden);
  const ov = await pm.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(ov <= 0, `N9 mobile: My NFTs fits the screen (overflow ${ov}px)`);
  await pm.screenshot({ path: path.join(SHOTS, "mynfts-mobile.png") });
  await pm.context().close();
}

// Q. Rarity viewer (revealed collections)
{
  const chain = makeChain();
  const rb = chain.add({ name: "Rare Birds", symbol: "BIRD", verified: true, supply: 8n, minted: 5n, revealed: true, baseUri: `ipfs://${CID.rar}/` });
  for (let id = 1; id <= 5; id++) rb.owners.set(id, id === 3 ? ACCOUNT : OTHER);
  const page = await openPage(browser, chain);
  await page.goto(BASE + "collection.html?c=" + rb.address);
  await page.waitForSelector("#rarity:not([hidden])");
  check((await text(page, "#rarBtn")) === "Compute rarity (8 NFTs)" && (await page.locator("#rarBody").isHidden()), "Q1 revealed collection: rarity on demand over the whole supply (8), nothing fetched before the click");
  await page.click("#rarBtn");
  await page.waitForSelector("#rarBody:not([hidden])");
  const grid = () => page.$$eval("#rarGrid .rar-card", (c) => c.map((x) => x.dataset.id + ":" + x.querySelector(".rar-rank").textContent));
  check((await grid()).join() === "3:Rank 1,7:Rank 2,4:Rank 3,8:Rank 3,1:Rank 5,5:Rank 5,2:Rank 7,6:Rank 7", "Q2 ranked by summed trait rarity (missing trait = None, ties share a rank): " + (await grid()).join());
  const vals = await page.$$eval("#rarTraits .rar-val", (b) => b.map((x) => x.textContent));
  check(vals.includes("Exotic12.5%") && vals.includes("None12.5%") && vals.includes("Bright25.0%") && vals.includes("Down50.0%"), "Q3 trait panel with value frequencies: " + vals.join(" | "));
  await page.click("#rarTraits .rar-val:has-text('Bright')");
  check((await grid()).join() === "4:Rank 3,8:Rank 3" && (await text(page, "#rarInfo")).includes("2 match"), "Q4 filter by trait: Glow = Bright → #4, #8");
  await page.click("#rarClear");
  await page.check("#rarMintedOnly");
  check((await grid()).map((x) => x.split(":")[0]).join() === "3,4,1,5,2", "Q5 'Minted only' hides unminted tokens");
  await page.selectOption("#rarSort", "id");
  check((await grid()).map((x) => x.split(":")[0]).join() === "1,2,3,4,5", "Q6 sort by token #");
  await page.click('#rarGrid .rar-card[data-id="3"]');
  await page.waitForSelector("#tokenDialog[open]");
  await page.waitForFunction(() => document.getElementById("tdAttrs").textContent.includes("Rarity rank"));
  const attrs = await text(page, "#tdAttrs");
  check(attrs.includes("#1 of 8") && attrs.includes("Exotic · 12.5%"), "Q7 token dialog shows the rank and each trait's frequency");
  await page.click("#tdClose");
  await page.uncheck("#rarMintedOnly");
  await page.selectOption("#rarSort", "rare");
  await page.locator("#rarity").screenshot({ path: path.join(SHOTS, "collection-rarity.png") });
  await page.click('#rarGrid .rar-card[data-id="7"]');
  await page.waitForFunction(() => document.getElementById("tdName").textContent === "Rare Bird #7");
  check((await text(page, "#tdOwner")) === "Not minted yet" && (await page.locator('#rarGrid .rar-card[data-id="7"] .rar-tag').count()) === 1, "Q8 unminted tokens open from base URI + id and are marked Unminted");
  await page.goto(BASE + `collection.html?c=${rb.address}&t=3`);
  await page.waitForSelector("#tokenDialog[open]");
  await page.waitForFunction(() => document.getElementById("tdName").textContent === "Rare Bird #3");
  check(true, "Q9 ?t=3 (the receipt's share link) opens token #3");
  check(page.errors.length === 0, "Q10 no console errors with the rarity viewer " + page.errors.join(" | "));
  await page.context().close();
}

// Y. Gas-free mints: functions/api/sponsor.js (the real code) behind the mint panel
{
  const chain = makeChain();
  const sup = chain.cols[0];  // verified, owned by the test wallet
  const scam = chain.cols[2]; // removed
  const club = chain.add({ name: "Gas Free Club", symbol: "GFC", verified: true, price: 5n * STRK_UNIT });
  const open = chain.add({ name: "Open Edition", symbol: "OPEN", price: 5n * STRK_UNIT }); // unverified
  const cheap = chain.add({ name: "Penny Drop", symbol: "PNY", verified: true, price: STRK_UNIT / 2n });
  const foreign = chain.add({ name: "Other Coin", symbol: "OTH", verified: true, token: FAKE_TOKEN, price: 5n * STRK_UNIT });
  const soon = chain.add({ name: "Soon", symbol: "SOON", verified: true, price: 5n * STRK_UNIT, mintStart: NOW + 3600 });
  const SELA = hash.getSelectorFromName("approve"), SELM = hash.getSelectorFromName("mint"), SELT = hash.getSelectorFromName("transfer");
  const mintCalls = (c, qty = 1, amount = c.price * BigInt(qty), spender = c.address, token = STRK) => [
    { to: token, selector: SELA, calldata: [spender, ...u256f(amount)] },
    { to: c.address, selector: SELM, calldata: [hex(qty)] },
  ];
  const BUYER = a64("0xb0b0b0b005"); // owns nothing, created nothing
  const build = (sp, calls, user = BUYER) => sp.call("POST", { action: "build", user, calls });
  const wKey = (a) => `w:${today()}:${hex(a)}`;

  const sp = makeSponsor(chain);
  let r = await sp.call("GET");
  const off = await Promise.all([makeSponsor(chain, { key: "" }), makeSponsor(chain, { kv: false }), makeSponsor(chain, { env: { SPONSOR_FACTORIES: "" } })].map((x) => x.call("GET")));
  check(r.status === 200 && r.body.enabled === true && r.body.network === "mainnet" && r.body.verifiedOnly === true && BigInt(r.body.minPrice) === STRK_UNIT && r.body.perWalletDay === 3
    && off.every((o) => o.body.enabled === false) && r.headers.get("cache-control") === "no-store",
    "Y1 sponsor is on only with an API key, a KV namespace and the factories; defaults: verified only, 1 STRK minimum, 3 a day per wallet");

  r = await build(sp, mintCalls(club, 2));
  const td = r.body.typed_data;
  check(r.status === 200 && td && td.message.Calls.length === 2 && same(td.message.Calls[1].To, club.address) && BigInt(r.body.fee.estimated_fee_in_strk) === 2n * 10n ** 16n
    && sp.builds.length === 1 && sp.builds[0].parameters.fee_mode.mode === "sponsored" && sp.keysSeen.every((k) => k === PM_KEY) && !r.text.includes(PM_KEY),
    "Y2 build: approve + mint on a verified collection → sponsored typed data; the API key only goes to the paymaster");

  const refusals = [
    ["transfer", [{ to: STRK, selector: SELT, calldata: [OTHER, "0x1", "0x0"] }, mintCalls(club)[1]]],
    ["extra call", [...mintCalls(club), { to: STRK, selector: SELT, calldata: [OTHER, "0x1", "0x0"] }]],
    ["foreign spender", mintCalls(club, 1, club.price, BUYER)],
    ["wrong amount", mintCalls(club, 1, club.price - 1n)],
    ["unverified", mintCalls(open)],
    ["removed", mintCalls(scam)],
    ["approve on another token", mintCalls(foreign, 1, foreign.price, foreign.address, a64("0x0bad"))],
    ["collection paid in another token", mintCalls(foreign)],
    ["unknown contract", mintCalls({ address: a64("0xdead"), price: 5n * STRK_UNIT })],
    ["under 1 STRK", mintCalls(cheap)],
    ["21 at once", mintCalls(club, 21)],
    ["not started", mintCalls(soon)],
  ];
  const before = sp.builds.length;
  const bad = [];
  for (const [what, calls] of refusals) {
    const x = await build(sp, calls);
    if (x.status !== 403 || !x.body.error) bad.push(`${what}:${x.status}`);
  }
  const own = await build(sp, mintCalls(sup), ACCOUNT); // the test wallet created Superposed
  check(!bad.length && own.status === 403 && /Creators pay/.test(own.body.error) && sp.builds.length === before,
    "Y3 refused before the paymaster: transfers, extra calls, foreign approvals, wrong amounts, unverified / removed / foreign-token / unknown collections, under 1 STRK, over 20, not started, the creator's own collection " + bad.join(","));

  const m = await Promise.all([
    sp.call("POST", "{not json"), sp.call("POST", { action: "drain" }), sp.call("PUT", "{}"), sp.call("POST", "x".repeat(70000)),
    build(sp, mintCalls(club).map((c) => ({ ...c, to: "0x" + "f".repeat(64) }))),
  ]);
  check(m.map((x) => x.status).join() === "400,400,405,400,400", "Y4 bad JSON, unknown actions, other methods, oversized bodies and out-of-range numbers are refused " + m.map((x) => x.status).join());

  const x1 = await build(makeSponsor(chain, { extraCall: true }), mintCalls(club));
  const x2 = await build(makeSponsor(chain, { fee: 6n * 10n ** 17n }), mintCalls(club));
  const x3 = await build(makeSponsor(chain, { key: "wrong-key" }), mintCalls(club));
  check(x1.status === 502 && x2.status === 503 && /too high/.test(x2.body.error) && x3.status === 502 && /api-key is invalid/.test(x3.body.error) && !x3.text.includes("wrong-key"),
    "Y5 the paymaster's answer is checked too: an added call, a fee above 0.5 STRK or a refused key stop the mint (the key is never echoed) " + [x1, x2, x3].map((x) => x.status).join());

  const tdOk = (await build(sp, mintCalls(club))).body.typed_data;
  const swapped = JSON.parse(JSON.stringify(tdOk));
  swapped.message.Calls[0] = { To: STRK, Selector: SELT, Calldata: [BUYER, ...u256f(10n ** 21n)] };
  const sepolia = JSON.parse(JSON.stringify(tdOk));
  sepolia.domain.chainId = "SN_SEPOLIA";
  const exec = (t, signature = FAKE_SIG) => sp.call("POST", { action: "execute", user: BUYER, typed_data: t, signature });
  const e = [await exec(swapped), await exec(sepolia), await exec(tdOk, [])];
  const sentBefore = sp.executes.length;
  const ok = await exec(tdOk);
  const rc = chain.receipts.get(ok.body.transaction_hash);
  check(e.map((x) => x.status).join() === "403,400,400" && sentBefore === 0 && ok.status === 200 && rc && rc.execution_status === "SUCCEEDED"
    && sp.store.get(wKey(BUYER)) === "1" && sp.store.get(`t:${today()}`) === "1",
    "Y6 execute: a swapped-in transfer, another network or a missing signature are refused; a signed mint is sent and counted for the wallet and the day");

  sp.store.set(wKey(BUYER), "3");
  const l1 = await build(sp, mintCalls(club));
  sp.store.set(wKey(BUYER), "0");
  sp.store.set(`t:${today()}`, "300");
  const l2 = await build(sp, mintCalls(club));
  check(l1.status === 429 && /this wallet/.test(l1.body.error) && l2.status === 429 && /Today/.test(l2.body.error), "Y7 at most 3 gas-free mints per wallet and 300 in total per day");

  // In the browser
  const spp = makeSponsor(chain);
  const page = await openPage(browser, chain, { sponsor: spp });
  await page.goto(BASE + "collection.html?c=" + club.address);
  await page.waitForFunction(() => document.getElementById("cName").textContent === "Gas Free Club");
  await connectWallet(page);
  await page.waitForFunction(() => document.getElementById("mintBtn").textContent === "Mint 1" && !document.getElementById("bdGasRow").hidden);
  check((await text(page, "#bdGasRow")).replace(/\s+/g, " ").includes("Free · paid by StarkQuanta") && (await text(page, "#bdPayLabel")) === "You pay (no network fee)"
    && (await text(page, "#approveHint")).startsWith("Your wallet asks you to sign exactly this STRK approval and mint"),
    "Y8 verified collection: the breakdown says the network fee is free, paid by StarkQuanta, and what the wallet will ask to sign");
  await page.locator(".mint-panel").screenshot({ path: path.join(SHOTS, "collection-gasfree-breakdown.png") });
  const inv0 = chain.invokes.length;
  await page.click("#mintBtn");
  await page.waitForFunction(() => document.getElementById("mintStatus").textContent.includes("Minted!"));
  const sent = spp.executes.at(-1);
  check(page.signed.length === 1 && page.signed[0].domain.name === "Account.execute_from_outside" && page.signed[0].message.Calls.length === 2 && chain.invokes.length === inv0
    && sent && same(sent.transaction.invoke.user_address, ACCOUNT) && sent.transaction.invoke.signature.every((x, i) => same(x, FAKE_SIG[i])),
    "Y9 Mint: the wallet signs one outside execution of approve + mint and the paymaster sends it; no wallet transaction");
  await page.waitForSelector("#receiptDialog[open]");
  const gasLine = await page.evaluate(() => { const d = document.querySelector("#receiptDialog dd.gas-free"); return d ? d.previousElementSibling.textContent + ": " + d.textContent : ""; });
  check(/#\d/.test(await text(page, "#mintStatus")) && gasLine === "Network fee: Free · paid by StarkQuanta", "Y10 receipt: minted ids and 'Network fee: Free · paid by StarkQuanta'");
  await shot(page, "collection-gasfree-receipt");
  await page.click("#rcptClose");
  check(spp.store.get(wKey(ACCOUNT)) === "1" && (spp.pageBodies || []).length >= 3 && !spp.pageBodies.some((b) => b.includes(PM_KEY)),
    "Y11 the mint is counted for today; nothing the browser receives contains the API key");

  const gasRowAfterLoad = async (c) => {
    await page.goto(BASE + "collection.html?c=" + c.address);
    await page.waitForFunction(() => /^Mint \d/.test(document.getElementById("mintBtn").textContent));
    await page.evaluate(() => window.LP.sponsorStatus());
    await page.waitForTimeout(150);
    return page.isHidden("#bdGasRow");
  };
  check((await gasRowAfterLoad(sup)) && (await gasRowAfterLoad(open)) && (await text(page, "#bdPayLabel")) === "You pay (+ network fee)",
    "Y12 no gas-free mint on your own collection or on an unverified one");

  spp.store.set(wKey(ACCOUNT), "3");
  await page.goto(BASE + "collection.html?c=" + club.address);
  await page.waitForFunction(() => document.getElementById("mintBtn").textContent === "Mint 1" && !document.getElementById("bdGasRow").hidden);
  const inv1 = chain.invokes.length, sig1 = page.signed.length;
  await page.click("#mintBtn");
  await page.waitForFunction(() => document.getElementById("mintStatus").textContent.includes("Minted!"));
  await page.waitForSelector("#receiptDialog[open]");
  check(chain.invokes.length === inv1 + 1 && page.signed.length === sig1 && (await page.locator("#receiptDialog dd.gas-free").count()) === 0,
    "Y13 daily limit reached: the mint goes ahead as a normal wallet transaction (nothing signed, no gas-free line on the receipt)");
  await page.click("#rcptClose");

  const page2 = await openPage(browser, chain, { sponsor: makeSponsor(chain), rejectSign: true });
  await page2.goto(BASE + "collection.html?c=" + club.address);
  await connectWallet(page2);
  await page2.waitForFunction(() => document.getElementById("mintBtn").textContent === "Mint 1" && !document.getElementById("bdGasRow").hidden);
  const inv2 = chain.invokes.length;
  await page2.click("#mintBtn");
  await page2.waitForFunction(() => document.getElementById("mintStatus").textContent.includes("Signature cancelled"));
  const afterDecline = { row: await page2.isHidden("#bdGasRow"), invokes: chain.invokes.length };
  await page2.click("#mintBtn");
  await page2.waitForFunction(() => document.getElementById("mintStatus").textContent.includes("Minted!"));
  check(page2.signed.length === 1 && afterDecline.row && afterDecline.invokes === inv2 && chain.invokes.length === inv2 + 1,
    "Y14 signature declined: nothing is sent and the page says so; the next Mint is a normal wallet transaction");

  const checks18 = await page2.evaluate((t) => {
    const calls = t.message.Calls.map((c) => ({ to: c.To, selector: c.Selector, calldata: c.Calldata }));
    const clone = () => JSON.parse(JSON.stringify(t));
    const extra = clone(); extra.message.Calls.push(extra.message.Calls[0]);
    const fee = clone(); fee.message.Fee = { "Pay Fee": [] };
    const net = clone(); net.domain.chainId = "SN_SEPOLIA";
    const name = clone(); name.domain.name = "Something else";
    const data = clone(); data.message.Calls[0].Calldata[1] = "0xffff";
    return [window.LP.typedDataIsExactly(t, calls), ...[extra, fee, net, name, data].map((x) => window.LP.typedDataIsExactly(x, calls))];
  }, tdOk);
  check(checks18.join() === "true,false,false,false,false,false", "Y15 the page only signs typed data that is exactly its calls on its network (SNIP-29): " + checks18.join());

  const page3 = await openPage(browser, chain);
  await page3.goto(BASE + "collection.html?c=" + club.address);
  await page3.waitForFunction(() => document.getElementById("cName").textContent === "Gas Free Club");
  await page3.waitForTimeout(300);
  check(page3.sponsorRequests === 0 && (await page3.isHidden("#bdGasRow")), "Y16 sponsorUrl empty (the default): no request to any sponsor, the fee line is unchanged");

  const fnSrc = fs.readFileSync(path.join(ROOT, "functions/api/sponsor.js"), "utf8");
  const selBad = ["approve", "mint", "is_collection", "collection_entry", "launch_info", "minted_by", "balance_of"]
    .filter((n) => { const mm = fnSrc.match(new RegExp(`\\b${n}: (0x[0-9a-f]+)n`)); return !mm || !same(mm[1], hash.getSelectorFromName(n)); });
  const siteMentionsKey = fs.readdirSync(SITE).filter((f) => /\.(js|html)$/.test(f)).filter((f) => /AVNU_API_KEY|x-paymaster-api-key/i.test(fs.readFileSync(path.join(SITE, f), "utf8")));
  check(!selBad.length && !siteMentionsKey.length, "Y17 the function's selectors match starknet.js; no site file mentions the paymaster key " + [...selBad, ...siteMentionsKey].join(","));
  check(page.errors.length === 0 && page2.errors.length === 0 && page3.errors.length === 0, "Y18 no console errors with gas-free mints " + [...page.errors, ...page2.errors, ...page3.errors].join(" | "));
  const pageM = await openPage(browser, chain, { sponsor: makeSponsor(chain), mobile: true });
  await pageM.goto(BASE + "collection.html?c=" + club.address);
  await connectWallet(pageM);
  await pageM.waitForFunction(() => !document.getElementById("bdGasRow").hidden);
  const overflowM = await pageM.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflowM <= 0 && pageM.errors.length === 0, `Y19 mobile: the gas-free line fits the screen (overflow ${overflowM}px)`);
  for (const p of [page, page2, page3, pageM]) await p.context().close();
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

  // K. 60-second launch: one click from a layers folder to a pre-filled launch form
  {
    const pq = await openPage(browser, chain);
    const qPins = [];
    await pq.route("https://api.pinata.cloud/pinning/pinFileToIPFS", async (route) => {
      qPins.push(route.request().headers()["authorization"]);
      await route.fulfill({ contentType: "application/json", body: JSON.stringify({ IpfsHash: qPins.length === 1 ? IMG_CID : META_CID }) });
    });
    await pq.goto(BASE + "tools.html#gen");
    await pq.waitForSelector("#panelGen:not([hidden])");
    await loadLayers(pq, layersDir);
    await pq.click("#genQuickBtn");
    check((await text(pq, "#genQuickStatus")).includes("Pinata JWT") && qPins.length === 0 && !(await pq.locator("#genQuickJwtBox").isHidden()) && (await pq.locator("#genOutput").isHidden()),
      "K1 60-second launch asks for the Pinata key first: nothing generated or sent");
    await pq.fill("#genQuickJwt", "eyJ.quick.jwt");
    await Promise.all([pq.waitForURL(/create\.html/, { timeout: 60000 }), pq.click("#genQuickBtn")]);
    const qu = new URL(pq.url());
    check(qPins.length === 2 && qPins.every((a) => a === "Bearer eyJ.quick.jwt") && qu.searchParams.get("quick") === "1" && qu.searchParams.get("symbol") === "TC"
      && qu.searchParams.get("base") === `ipfs://${META_CID}/` && qu.searchParams.get("supply") === "8" && qu.searchParams.get("name") === "Test Cats",
      "K2 one click: generate → pin images → pin metadata → launch form " + qu.search);
    await pq.waitForSelector("#banners .banner");
    await pq.waitForFunction(() => document.activeElement && document.activeElement.id === "fPrice", null, { timeout: 5000 }).catch(() => {});
    check((await text(pq, "#banners")).includes("ready to launch") && (await pq.inputValue("#fSymbol")) === "TC" && (await pq.inputValue("#fBaseUri")) === `ipfs://${META_CID}/`
      && (await pq.isChecked('input[name="mode"][value="revealed"]')) && (await pq.evaluate(() => document.activeElement.id)) === "fPrice",
      "K3 the launch form arrives pre-filled (name, symbol, supply, cover, metadata) with the price field focused");
    check(pq.errors.length === 0, "K4 no console errors in the 60-second launch " + pq.errors.join(" | "));
    await pq.context().close();
  }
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
    cspVal.includes("script-src 'self'") &&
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

// P. Content pages: guide and 404 (screenshots for design review)
{
  const chain = makeChain();
  const errs = [], wide = [];
  for (const mobile of [false, true]) {
    for (const pg of ["guide", "404"]) {
      const page = await openPage(browser, chain, { mobile });
      await page.goto(BASE + pg + ".html");
      await page.waitForSelector("h1");
      await page.waitForTimeout(300);
      await shot(page, pg + (mobile ? "-mobile" : "-desktop"));
      errs.push(...page.errors);
      if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) wide.push(pg + (mobile ? " mobile" : " desktop"));
      await page.context().close();
    }
  }
  check(!errs.length && !wide.length, "P1 guide and 404 render with no console errors and no horizontal overflow (desktop and mobile) " + [...errs, ...wide].join(" | "));
}

await browser.close();
server.close();
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
