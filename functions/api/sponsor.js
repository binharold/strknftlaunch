// Gas-free mints: a Cloudflare Pages Function served at /api/sponsor.
//
// The site asks this endpoint to have a SNIP-29 paymaster (AVNU by default) pay the network
// fee of a mint. The paymaster API key stays here, on the server; the browser never sees it.
//
// Exactly one kind of transaction is ever sponsored:
//     [ approve(payment token, collection, price x qty), collection.mint(qty) ]
// on a collection that one of the platform's factories registered (verified and not removed,
// by default). Every request is checked against the chain before it reaches the paymaster, so
// the key cannot be used to pay for anything else. Paymaster credits are prepaid: the most this
// can ever spend is what you put on the key.
//
// Settings (Cloudflare dashboard > Pages project > Settings):
//   AVNU_API_KEY             secret. Paymaster API key from portal.avnu.fi. Unset = off.
//   SPONSOR_KV               KV namespace binding. Required: daily limits are kept there.
//   SPONSOR_FACTORIES        comma-separated factory addresses (v1 and v2). Required.
//   SPONSOR_NETWORK          "mainnet" (default) or "sepolia". Must match config.js.
//   SPONSOR_TOKEN            payment token (default: STRK).
//   SPONSOR_VERIFIED_ONLY    "1" (default): only collections the platform verified.
//   SPONSOR_MIN_PRICE_STRK   smallest order (price x qty) to sponsor, in STRK (default 1).
//   SPONSOR_PER_WALLET_DAY   sponsored mints per wallet per UTC day (default 3).
//   SPONSOR_TOTAL_DAY        sponsored mints per UTC day for everyone (default 300).
//   SPONSOR_MAX_FEE_STRK     largest network fee to pay for one mint, in STRK (default 0.5).
//   RPC_URL, PAYMASTER_URL   optional overrides.
//
// Protocol (same origin, JSON):
//   GET                                          -> { enabled, network, verifiedOnly, minPrice, perWalletDay }
//   POST { action: "build", user, calls }        -> { typed_data, fee }
//   POST { action: "execute", user, typed_data, signature } -> { transaction_hash }
//   Errors: { error, code } with code bad_request | not_eligible | limit | paymaster | off.

const STRK = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const NETWORKS = {
  mainnet: { chainId: 0x534e5f4d41494en, rpc: "https://starknet-rpc.publicnode.com", paymaster: "https://starknet.paymaster.avnu.fi" },
  sepolia: { chainId: 0x534e5f5345504f4c4941n, rpc: "https://starknet-sepolia-rpc.publicnode.com", paymaster: "https://sepolia.paymaster.avnu.fi" },
};
// starknet_keccak of the entry point names (checked against starknet.js in dev-tests).
const SEL = {
  approve: 0x219209e083275171774dab1df80982e9df2096516f06319c5c6d71ae0a8480cn,
  mint: 0x2f0b3c5710379609eb5495f1ecd348cb28167711b73609fe565a72734550354n,
  is_collection: 0x30d78f64340b6eb1f57dac034fb4fba910e3935537120e94082ed6d59be4671n,
  collection_entry: 0x2a94beeb74a7feb5db545e9e77d70e3f18f13291840c1947d0b25a20db4d122n,
  launch_info: 0x1e6b0c9ff639a97fe0ca65851f4be8d36692aa8590cccaf23cfa12d0651dca3n,
  minted_by: 0x1b3d1f3c72cd185a92290f16ee65b247b5add9a3e30562cbce9ab991d1f9907n,
  balance_of: 0x35a73cd311a05d46deda634c5ee045db92f811b4e74bca4437fcb5302b7af33n,
};
const FELT_MAX = (1n << 251n) + 17n * (1n << 192n); // field prime - 1
const U128 = 1n << 128n;
const MAX_PER_TX = 20n;
const MAX_BODY = 64 * 1024;
const MAX_SIGNATURE = 512;
const WAD = 10n ** 18n;

class Refusal extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (m) => new Refusal(400, "bad_request", m);
const notEligible = (m) => new Refusal(403, "not_eligible", m);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

/** A felt as a BigInt: "0x..." or decimal, within the field. Throws on anything else. */
function felt(v) {
  if (typeof v !== "string" && typeof v !== "number" && typeof v !== "bigint") throw bad("Bad number");
  const s = String(v).trim();
  if (!/^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(s)) throw bad("Bad number");
  const n = BigInt(s);
  if (n > FELT_MAX) throw bad("Number out of range");
  return n;
}
const hex = (n) => "0x" + BigInt(n).toString(16);
const strkToWei = (s, dflt) => {
  const m = /^(\d{1,12})(?:\.(\d{1,18}))?$/.exec(String(s ?? "").trim());
  if (!m) return dflt;
  return BigInt(m[1]) * WAD + BigInt((m[2] || "").padEnd(18, "0"));
};
const intSetting = (s, dflt) => {
  const n = Number(s);
  return Number.isInteger(n) && n >= 0 ? n : dflt;
};

function settings(env) {
  const network = env.SPONSOR_NETWORK === "sepolia" ? "sepolia" : "mainnet";
  const net = NETWORKS[network];
  let factories = [];
  try {
    factories = String(env.SPONSOR_FACTORIES || "").split(",").map((s) => s.trim()).filter(Boolean).map(felt).filter((n) => n > 0n);
  } catch (_) {
    factories = [];
  }
  let token;
  try { token = felt(env.SPONSOR_TOKEN || STRK); } catch (_) { token = 0n; }
  const kv = env.SPONSOR_KV && typeof env.SPONSOR_KV.get === "function" && typeof env.SPONSOR_KV.put === "function" ? env.SPONSOR_KV : null;
  return {
    network,
    chainId: net.chainId,
    rpc: env.RPC_URL || net.rpc,
    paymaster: env.PAYMASTER_URL || net.paymaster,
    key: typeof env.AVNU_API_KEY === "string" ? env.AVNU_API_KEY.trim() : "",
    kv,
    factories,
    token,
    verifiedOnly: env.SPONSOR_VERIFIED_ONLY !== "0",
    minPrice: strkToWei(env.SPONSOR_MIN_PRICE_STRK, WAD),
    perWalletDay: intSetting(env.SPONSOR_PER_WALLET_DAY, 3),
    totalDay: intSetting(env.SPONSOR_TOTAL_DAY, 300),
    maxFee: strkToWei(env.SPONSOR_MAX_FEE_STRK, WAD / 2n),
  };
}
const enabled = (cfg) => !!(cfg.key && cfg.kv && cfg.factories.length && cfg.token > 0n);

// ---------------------------------------------------------------------------
// The only transaction shape this endpoint pays for
// ---------------------------------------------------------------------------
/** One call in any of the shapes we accept: {to, selector, calldata}, SNIP-9 v1 or v2. */
function normCall(c) {
  if (!c || typeof c !== "object") throw bad("Bad call");
  const to = c.To ?? c.to;
  const selector = c.Selector ?? c.selector;
  const calldata = c.Calldata ?? c.calldata;
  if (!Array.isArray(calldata) || calldata.length > 8) throw bad("Bad call");
  return { to: felt(to), selector: felt(selector), calldata: calldata.map(felt) };
}

/** [approve(token, collection, amount), collection.mint(qty)] -> { collection, qty, amount }. */
function mintOrder(calls, cfg) {
  if (!Array.isArray(calls) || calls.length !== 2) throw notEligible("Only a mint can be sponsored");
  const [a, m] = calls.map(normCall);
  if (a.to !== cfg.token || a.selector !== SEL.approve || a.calldata.length !== 3) throw notEligible("Only a mint can be sponsored");
  if (m.selector !== SEL.mint || m.calldata.length !== 1) throw notEligible("Only a mint can be sponsored");
  if (a.calldata[0] !== m.to) throw notEligible("The approval must be for the collection");
  if (a.calldata[1] >= U128 || a.calldata[2] >= U128) throw bad("Bad amount");
  const qty = m.calldata[0];
  if (qty < 1n || qty > MAX_PER_TX) throw notEligible("Quantity out of range");
  return { collection: m.to, qty, amount: a.calldata[1] + (a.calldata[2] << 128n) };
}

/** Calls inside paymaster typed data (SNIP-9 v1 or v2). Anything else is refused. */
function typedDataCalls(td, cfg) {
  if (!td || typeof td !== "object" || !td.domain || !td.message) throw bad("Bad typed data");
  if (td.domain.name !== "Account.execute_from_outside") throw bad("Not an outside execution");
  if (chainIdOf(td.domain.chainId) !== cfg.chainId) throw bad("Wrong network");
  const m = td.message;
  const v2 = Array.isArray(m.Calls), v1 = Array.isArray(m.calls);
  if (v1 === v2 || "Fee" in m) throw bad("Unsupported outside execution");
  return v2 ? m.Calls : m.calls;
}
function chainIdOf(v) {
  const s = String(v ?? "");
  if (/^0x[0-9a-fA-F]+$/.test(s)) return BigInt(s);
  if (!/^[A-Z0-9_]{1,31}$/.test(s)) return -1n;
  let n = 0n;
  for (const ch of s) n = (n << 8n) + BigInt(ch.charCodeAt(0));
  return n;
}

// ---------------------------------------------------------------------------
// Chain checks
// ---------------------------------------------------------------------------
async function rpcCall(cfg, fetchImpl, to, selector, calldata = []) {
  const res = await fetchWithTimeout(fetchImpl, cfg.rpc, {
    jsonrpc: "2.0", id: 1, method: "starknet_call",
    params: { request: { contract_address: hex(to), entry_point_selector: hex(selector), calldata: calldata.map(hex) }, block_id: "latest" },
  }, {}, 10000);
  if (!res || res.error || !Array.isArray(res.result)) return null;
  return res.result.map((x) => BigInt(x));
}

async function checkOrder(cfg, fetchImpl, user, order) {
  const { collection, qty, amount } = order;
  const [regs, li, bal, mine] = await Promise.all([
    Promise.all(cfg.factories.map((f) => rpcCall(cfg, fetchImpl, f, SEL.is_collection, [collection]))),
    rpcCall(cfg, fetchImpl, collection, SEL.launch_info),
    rpcCall(cfg, fetchImpl, cfg.token, SEL.balance_of, [user]),
    rpcCall(cfg, fetchImpl, collection, SEL.minted_by, [user]),
  ]);
  if (regs.some((r) => !r)) throw new Refusal(503, "paymaster", "Starknet could not be reached");
  const k = regs.findIndex((r) => r[0] === 1n);
  if (k === -1) throw notEligible("Not a collection of this launchpad");
  const entry = await rpcCall(cfg, fetchImpl, cfg.factories[k], SEL.collection_entry, [collection]);
  if (!entry || entry.length < 7 || !li || li.length < 17 || !bal || bal.length < 2 || !mine) {
    throw new Refusal(503, "paymaster", "Starknet could not be reached");
  }
  if (entry[6] === 1n) throw notEligible("This collection was removed");
  if (cfg.verifiedOnly && entry[5] !== 1n) throw notEligible("Only verified collections have gas-free mints");

  const minted = li[0] + (li[1] << 128n);
  const supply = li[2] + (li[3] << 128n);
  const price = li[4] + (li[5] << 128n);
  const token = li[6], saleActive = li[7] === 1n, maxPerWallet = li[8], mintStart = li[10], now = li[11];
  const owner = li[15], treasury = li[16];
  if (token !== cfg.token) throw notEligible("Wrong payment token");
  if (user === owner || user === treasury) throw notEligible("Creators pay their own network fee");
  if (amount !== price * qty) throw notEligible("The approval does not match the price");
  if (amount < cfg.minPrice) throw notEligible("Order below the gas-free minimum");
  if (!saleActive || now < mintStart) throw notEligible("Sale is not live");
  if (minted + qty > supply) throw notEligible("Not enough left");
  if (maxPerWallet > 0n && mine[0] + qty > maxPerWallet) throw notEligible("Wallet limit reached");
  if (bal[0] + (bal[1] << 128n) < amount) throw notEligible("Not enough balance for the price");
}

// ---------------------------------------------------------------------------
// Daily limits (KV, eventually consistent: a soft limit on top of the prepaid credits)
// ---------------------------------------------------------------------------
const day = () => new Date().toISOString().slice(0, 10);
const walletKey = (user) => `w:${day()}:${hex(user)}`;
const totalKey = () => `t:${day()}`;
async function count(kv, key) {
  const v = Number(await kv.get(key));
  return Number.isFinite(v) && v > 0 ? v : 0;
}
async function checkLimits(cfg, user) {
  const [w, t] = await Promise.all([count(cfg.kv, walletKey(user)), count(cfg.kv, totalKey())]);
  if (w >= cfg.perWalletDay) throw new Refusal(429, "limit", "Gas-free mints for this wallet are used up for today");
  if (t >= cfg.totalDay) throw new Refusal(429, "limit", "Today's gas-free mints are used up");
}
async function recordMint(cfg, user) {
  const opts = { expirationTtl: 2 * 86400 };
  const [w, t] = await Promise.all([count(cfg.kv, walletKey(user)), count(cfg.kv, totalKey())]);
  await Promise.all([cfg.kv.put(walletKey(user), String(w + 1), opts), cfg.kv.put(totalKey(), String(t + 1), opts)]);
}

// ---------------------------------------------------------------------------
// Paymaster
// ---------------------------------------------------------------------------
async function fetchWithTimeout(fetchImpl, url, body, headers, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    return await res.json();
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function paymaster(cfg, fetchImpl, method, params) {
  const res = await fetchWithTimeout(fetchImpl, cfg.paymaster, { jsonrpc: "2.0", id: 1, method, params },
    { "x-paymaster-api-key": cfg.key }, 30000);
  if (!res) throw new Refusal(502, "paymaster", "The paymaster did not answer");
  if (res.error) {
    const d = res.error.data;
    const why = typeof d === "string" ? d : d && d.execution_error ? "the transaction would fail" : res.error.message;
    throw new Refusal(502, "paymaster", "Paymaster: " + String(why || "error").slice(0, 160));
  }
  return res.result;
}
const PARAMS = { version: "0x1", fee_mode: { mode: "sponsored" } };

async function build(cfg, fetchImpl, body) {
  const user = felt(body.user);
  if (user === 0n) throw bad("Bad user");
  const order = mintOrder(body.calls, cfg);
  await checkLimits(cfg, user);
  await checkOrder(cfg, fetchImpl, user, order);
  const calls = body.calls.map(normCall).map((c) => ({ to: hex(c.to), selector: hex(c.selector), calldata: c.calldata.map(hex) }));
  const r = await paymaster(cfg, fetchImpl, "paymaster_buildTransaction", {
    transaction: { type: "invoke", invoke: { user_address: hex(user), calls } },
    parameters: PARAMS,
  });
  if (!r || r.type !== "invoke" || !r.typed_data) throw new Refusal(502, "paymaster", "Unexpected paymaster answer");
  // What comes back must still be exactly this mint (SNIP-29: sponsored = no extra calls).
  let back = null;
  try { back = mintOrder(typedDataCalls(r.typed_data, cfg), cfg); } catch (_) { back = null; }
  if (!back || back.collection !== order.collection || back.qty !== order.qty || back.amount !== order.amount) {
    throw new Refusal(502, "paymaster", "Unexpected paymaster answer");
  }
  let fee;
  try { fee = BigInt(r.fee && r.fee.estimated_fee_in_strk); } catch (_) { fee = -1n; }
  if (fee < 0n || fee > cfg.maxFee) throw new Refusal(503, "limit", "Network fees are too high right now");
  return { typed_data: r.typed_data, fee: { estimated_fee_in_strk: hex(fee) } };
}

async function execute(cfg, fetchImpl, body) {
  const user = felt(body.user);
  if (user === 0n) throw bad("Bad user");
  const order = mintOrder(typedDataCalls(body.typed_data, cfg), cfg);
  if (!Array.isArray(body.signature) || !body.signature.length || body.signature.length > MAX_SIGNATURE) throw bad("Bad signature");
  const signature = body.signature.map(felt).map(hex);
  await checkLimits(cfg, user);
  await checkOrder(cfg, fetchImpl, user, order);
  const r = await paymaster(cfg, fetchImpl, "paymaster_executeTransaction", {
    transaction: { type: "invoke", invoke: { user_address: hex(user), typed_data: body.typed_data, signature } },
    parameters: PARAMS,
  });
  const h = r && r.transaction_hash;
  if (typeof h !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(h)) throw new Refusal(502, "paymaster", "Unexpected paymaster answer");
  try { await recordMint(cfg, user); } catch (_) { /* the mint went through; a missed count is not worth failing it */ }
  return { transaction_hash: h };
}

/** Entry point for tests and the Pages handlers below. */
export async function handleSponsor(request, env, fetchImpl = fetch) {
  const cfg = settings(env || {});
  if (request.method === "GET") {
    if (!enabled(cfg)) return json({ enabled: false });
    return json({
      enabled: true,
      network: cfg.network,
      verifiedOnly: cfg.verifiedOnly,
      minPrice: hex(cfg.minPrice),
      perWalletDay: cfg.perWalletDay,
    });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed", code: "bad_request" }, 405);
  if (!enabled(cfg)) return json({ error: "Gas-free mints are off", code: "off" }, 503);
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) throw bad("Request too large");
    let body;
    try { body = JSON.parse(raw); } catch (_) { throw bad("Bad JSON"); }
    if (!body || typeof body !== "object") throw bad("Bad request");
    if (body.action === "build") return json(await build(cfg, fetchImpl, body));
    if (body.action === "execute") return json(await execute(cfg, fetchImpl, body));
    throw bad("Unknown action");
  } catch (e) {
    if (e instanceof Refusal) return json({ error: e.message, code: e.code }, e.status);
    return json({ error: "Server error", code: "paymaster" }, 500);
  }
}

export const onRequestGet = (ctx) => handleSponsor(ctx.request, ctx.env);
export const onRequestPost = (ctx) => handleSponsor(ctx.request, ctx.env);
