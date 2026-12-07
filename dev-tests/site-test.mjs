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
  "launch_info", "name", "symbol", "contract_uri", "unrevealed_uri", "base_uri", "minted_by", "balance_of", "owner_of", "token_uri", "default_royalty",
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

const ba = (str) => CallData.compile([byteArray.byteArrayFromString(str)]).map(hex);
const u256f = (v) => [hex(BigInt(v) & ((1n << 128n) - 1n)), hex(BigInt(v) >> 128n)];
const entryFelts = (c) => [c.address, c.creator, hex(c.index), hex(c.createdAt), hex(c.feeBps), c.verified ? "0x1" : "0x0", c.hidden ? "0x1" : "0x0"];

class RpcError extends Error { constructor(code, message) { super(message); this.code = code; } }

function callContract(chain, to, sel, cd) {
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
      hex(c.mintStart), hex(NOW), c.frozen ? "0x1" : "0x0", hex(c.feeBps), hex(c.royaltyBps), c.owner, c.treasury, c.factory];
  }
  if (same(sel, SEL.name)) return ba(c.name);
  if (same(sel, SEL.symbol)) return ba(c.symbol);
  if (same(sel, SEL.contract_uri)) return ba(c.contractUri);
  if (same(sel, SEL.unrevealed_uri)) return ba(c.hiddenUri);
  if (same(sel, SEL.base_uri)) return ba(c.baseUri);
  if (same(sel, SEL.minted_by)) return [hex(c.mintedBy.get(a64(cd[0])) || 0)];
  if (same(sel, SEL.balance_of)) return u256f([...c.owners.values()].filter((o) => same(o, cd[0])).length);
  if (same(sel, SEL.default_royalty)) return [c.royaltyReceiver, hex(c.royaltyBps), hex(10000)];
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
function configJs(factory) {
  return fs.readFileSync(path.join(SITE, "config.js"), "utf8")
    .replace('factoryAddress: ""', `factoryAddress: "${factory}"`)
    .replace("featured: []", `featured: ["${a64(0xc011ec7000n)}"]`)
    .replace(/mainnet: \[[^\]]*\]/, 'mainnet: ["https://rpc.test/mainnet"]');
}

async function openPage(browser, chain, { factory = FACTORY, account = ACCOUNT, mobile = false, reject = false } = {}) {
  const context = await browser.newContext(mobile ? { ...devices["iPhone 13"] } : { viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  await page.route(/\/config\.js$/, (r) => r.fulfill({ contentType: "text/javascript", body: configJs(factory) }));
  await page.route("https://rpc.test/**", async (route) => {
    if (chain.rpcDown) return route.fulfill({ status: 503, body: "down" });
    const body = JSON.parse(route.request().postData());
    const one = (q) => {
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
    };
    const out = Array.isArray(body) ? body.map(one) : one(body);
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(out) });
  });
  const ipfs = async (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\/ipfs\//, "");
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
  await page.route("https://ipfs.io/ipfs/**", ipfs);
  await page.route("https://dweb.link/ipfs/**", ipfs);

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
  await page.context().close();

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
  await shot(page, "manage-desktop");

  await page.fill("#priceInput", "0");
  await page.click("#priceBtn");
  check((await text(page, "#priceStatus")).includes("cannot be 0"), "E4 price 0 refused in the panel");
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
  await p2.goto(BASE + "manage.html?c=" + NOT_A_COLLECTION);
  await p2.waitForSelector(".banner-danger");
  check(true, "E20 unknown address refused in the creator panel");
  await p2.context().close();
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

// H. Selectors used by the site match starknet.js
{
  const lib = fs.readFileSync(path.join(SITE, "lib.js"), "utf8");
  const block = lib.slice(lib.indexOf("const SEL = {"), lib.indexOf("};", lib.indexOf("const SEL = {")));
  const pairs = [...block.matchAll(/(\w+): "(0x[0-9a-f]+)"/g)];
  const bad = pairs.filter(([, n, v]) => !same(hash.getSelectorFromName(n), v)).map(([, n]) => n);
  check(pairs.length >= 19 && bad.length === 0, `H1 ${pairs.length} selectors in lib.js match starknet.js ${bad.join(",")}`);
}

await browser.close();
server.close();
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
