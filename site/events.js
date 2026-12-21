/* Read-only history for Activity and Analytics. A Minted event records the
 * actual STRK split, even after price or payout changes. */
(() => {
  "use strict";
  const { LP } = window;

  // First CollectionCreated (index zero) for the original Mainnet factory.
  // Other deployments must not inherit this lower bound.
  const startBlock = LP.network === "mainnet" && LP.sameAddr(LP.factory,
    "0x058e6dde28cae9d047125a3878001afeaf93d8cb72100afd6edd4433e2131f58") ? 19146034 : 0;

  async function parallel(items, work) {
    let index = 0;
    async function worker() {
      while (index < items.length) await work(items[index++]);
    }
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
  }

  // Never list an event solely by its selector. Resolve registered contracts
  // first, including current visibility and the factory/payment token checks.
  async function registry(creator) {
    const platform = await LP.loadPlatform();
    if (!platform) throw new Error("Launchpad unavailable");
    const rows = [];
    let partial = false;
    for (let end = platform.count; end > 0; end -= 100) {
      const size = Math.min(end, 100);
      const entries = await LP.loadEntries(end - size, size);
      if (entries.length !== size) partial = true;
      const visible = entries.reverse().filter(e => !e.hidden && (!creator || LP.sameAddr(creator, e.creator)));
      const details = await LP.loadCollections(visible.map(e => e.collection));
      visible.forEach((entry, k) => {
        const d = details[k];
        if (!d) { partial = true; return; }
        if (!LP.tokenOk(d.info)) return;
        rows.push({ ...entry, name: d.name || LP.short(entry.collection), minted: Number(d.info.minted),
          supply: Number(d.info.supply), partial: false, events: [] });
      });
    }
    return { rows, partial };
  }

  function mintEvent(event, row) {
    const { keys, data, block_number: block, transaction_hash: tx } = event;
    if (!LP.sameAddr(event.from_address, row.collection) || !LP.sameAddr(keys?.[0], LP.SEL.Minted)
      || !LP.isAddress(keys[1]) || data?.length !== 7 || !Number.isSafeInteger(block)
      || !/^0x[0-9a-f]{1,64}$/i.test(tx)) throw new Error("Invalid mint");
    const firstId = Number(LP.u256(data[0], data[1]));
    const quantity = LP.num(data[2]);
    const amount = LP.u256(data[3], data[4]);
    const fee = LP.u256(data[5], data[6]);
    if (firstId < 1 || quantity < 1 || quantity > LP.LIMITS.maxPerTx || firstId + quantity - 1 > row.minted
      || fee < 0n || amount <= fee) throw new Error("Invalid mint values");
    return { buyer: LP.addr64(keys[1]), firstId, quantity, amount, fee, block, tx };
  }

  // Start with recent blocks for the feed. A continuation token may accompany
  // an empty page. Bound retries and expose incomplete history to callers.
  async function history(row, head, feed) {
    if (!row.minted) return;
    const seen = new Set();
    let count = 0;
    let end = head;
    let span = feed && row.minted > 100 ? 2048 : head + 1;
    let budget = feed ? 12 : 1000;
    try {
      while (end >= startBlock && count < row.minted) {
        const from = Math.max(startBlock, end - span + 1);
        const filter = { address: row.collection, keys: [[LP.SEL.Minted]], chunk_size: 100,
          from_block: { block_number: from }, to_block: { block_number: end } };
        const tokens = new Set();
        do {
          if (!budget--) throw new Error("Event page limit");
          const page = await LP.rpc("starknet_getEvents", { filter });
          for (const raw of page.events) {
            const mint = mintEvent(raw, row);
            if (mint.block < from || mint.block > end || seen.has(mint.firstId)) continue;
            seen.add(mint.firstId);
            row.events.push(mint);
            count += mint.quantity;
          }
          const token = page.continuation_token;
          if (!token) break;
          if (tokens.has(token)) throw new Error("Repeated event page");
          tokens.add(token);
          filter.continuation_token = token;
        } while (count < row.minted);
        if (feed && row.events.length >= 50) return;
        end = from - 1;
        span *= 8;
      }
    } catch (_) { row.partial = true; }
    row.events.sort((a, b) => a.firstId - b.firstId);
    let next = 1;
    for (const e of row.events) {
      if (e.firstId !== next) row.partial = true;
      next = e.firstId + e.quantity;
    }
    if (count !== row.minted) row.partial = true;
  }

  // Reuse only complete feed results. The registry and mint count are always
  // re-read, and even unchanged entries expire to bound the effect of a reorg.
  const feedCache = new Map();
  async function load(creator) {
    const result = await registry(creator);
    const block = await LP.rpc("starknet_blockNumber", []);
    if (!Number.isSafeInteger(block) || block < startBlock) throw new Error("Block height unavailable");
    await parallel(result.rows, async row => {
      if (!row.minted) return;
      const cached = !creator && feedCache.get(row.collection);
      if (cached && cached.minted === row.minted && cached.expires > Date.now()) {
        row.events = cached.events;
        return;
      }
      await history(row, block, !creator);
      if (!creator && !row.partial) {
        const events = row.events.sort((a, b) => b.firstId - a.firstId).slice(0, 50);
        row.events = events;
        feedCache.set(row.collection, { minted: row.minted, events, expires: Date.now() + 180000 });
      }
    });
    return { rows: result.rows, block, registryPartial: result.partial, partial: result.partial || result.rows.some(r => r.partial) };
  }

  const times = new Map();
  async function recent() {
    const { rows, block, partial } = await load(null);
    const items = [];
    for (const { collection, name, creator, createdAt, events } of rows) {
      const base = { collection, name, creator };
      items.push({ ...base, type: "launch", time: createdAt, block: 0, tx: "" });
      for (const e of events) items.push({ ...base, ...e, type: "mint", time: 0 });
    }
    // Only the newest 50 mints could make the combined 50-item feed.
    const mints = items.filter(i => i.type === "mint").sort((a, b) => b.block - a.block || b.firstId - a.firstId).slice(0, 50);
    const blocks = [...new Set(mints.map(m => m.block))];
    await parallel(blocks.filter(n => !times.has(n)), async n => {
      try {
        const b = await LP.rpc("starknet_getBlockWithTxHashes", { block_id: { block_number: n } });
        if (Number.isSafeInteger(b.timestamp)) times.set(n, b.timestamp);
      } catch (_) { /* A block link is still useful without a timestamp. */ }
    });
    for (const m of mints) m.time = times.get(m.block) || 0;
    const feed = items.filter(i => i.type === "launch").concat(mints);
    feed.sort((a, b) => b.time - a.time || b.block - a.block || (b.firstId || 0) - (a.firstId || 0));
    return { items: feed.slice(0, 50), block, partial: partial || mints.some(m => !m.time) };
  }

  async function analytics(address) {
    if (!LP.isAddress(address)) throw new Error("Invalid creator address");
    return load(address);
  }

  window.SQEvents = Object.freeze({ recent, analytics });
})();
