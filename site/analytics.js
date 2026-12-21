/* Phase 2 — Creator Analytics.
 * Consumes window.SQEvents.analytics(address) => Promise<{ rows, partial }>.
 * All STRK sums (gross, platform fees, net payout) use exact 18-decimal BigInt arithmetic
 * directly from indexed Minted events and never infer proceeds from current mint prices. */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const RECENT_LIMIT = 25;
  const BLOCK_BUCKETS = 20;

  const st = {
    mode: "wallet", // "wallet" | "custom" | "invalid"
    target: "",
    rawInvalid: "",
    loading: false,
    reqId: 0,
    data: null,
    error: "",
    forceWrongNetWalletLoad: false,
    pendingWalletSwitch: false,
    lastWalletSnap: "",
  };

  // ------------------------------------------------------------------
  // Exact BigInt & SVG helpers
  // ------------------------------------------------------------------
  function asBigInt(v) {
    if (typeof v === "bigint") return v >= 0n ? v : 0n;
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) return BigInt(v);
    if (typeof v === "string") {
      const s = v.trim();
      if (/^(?:0x[0-9a-fA-F]+|\d+)$/.test(s)) return BigInt(s);
    }
    return 0n;
  }

  function fmtExactUnits(v, dec = LP.decimals) {
    const val = asBigInt(v);
    const base = 10n ** BigInt(dec);
    const whole = (val / base).toLocaleString("en-US");
    const rem = val % base;
    if (rem === 0n) return whole;
    const frac = rem.toString().padStart(dec, "0").replace(/0+$/, "");
    return `${whole}.${frac}`;
  }

  const fmtExactToken = (v) => `${fmtExactUnits(v)} ${LP.symbol}`;
  const isHexHash = (h) => typeof h === "string" && /^0x[0-9a-fA-F]{1,64}$/.test(h.trim());

  /** Basis-point ratio in 0..1000 from BigInt part / whole (for 1000-unit SVG viewBoxes). */
  function permille(part, whole) {
    if (whole <= 0n || part <= 0n) return 0;
    if (part >= whole) return 1000;
    return Number((part * 1000n) / whole);
  }

  function pctText(part, whole) {
    if (whole <= 0n || part <= 0n) return "0%";
    const bps = Number((part * 10000n) / whole);
    return `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  }

  function svgEl(tag, attrs, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        node.setAttribute(k, String(v));
      }
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  const partialChip = (label = "Partial") => el("span", { className: "chip chip-partial", text: label });

  // ------------------------------------------------------------------
  // Data normalization (exact BigInt aggregation)
  // ------------------------------------------------------------------
  function normalizeAnalytics(raw) {
    const rawRows = Array.isArray(raw && raw.rows) ? raw.rows : [];
    const topPartial = Boolean(raw && (raw.registryPartial ?? raw.partial));
    const creatorBuyers = new Set();
    const allEvents = [];

    let totalGross = 0n;
    let totalFees = 0n;
    let totalPayout = 0n;
    let totalMinted = 0n;
    let totalSupply = 0n;
    let totalIndexedUnits = 0n;
    let totalSales = 0;

    const rows = rawRows.map((r, idx) => {
      const colRaw = String((r && r.collection) || "").trim();
      const collection = LP.isAddress(colRaw) ? LP.addr64(colRaw) : "";
      const name = LP.clip((r && r.name) || "", 120) || (collection ? LP.short(collection) : `Collection #${idx + 1}`);
      const minted = asBigInt(r && r.minted);
      const supply = asBigInt(r && r.supply);
      const partial = Boolean(r && r.partial);
      const rawEvents = Array.isArray(r && r.events) ? r.events : [];

      const rowBuyers = new Set();
      let gross = 0n;
      let fees = 0n;
      let payout = 0n;
      let indexedUnits = 0n;

      const events = rawEvents.map((ev) => {
        const buyerRaw = String((ev && ev.buyer) || "").trim();
        const buyer = LP.isAddress(buyerRaw) ? LP.addr64(buyerRaw) : "";
        const buyerKey = buyer || buyerRaw.toLowerCase();
        if (buyerKey) {
          rowBuyers.add(buyerKey);
          creatorBuyers.add(buyerKey);
        }
        const firstId = asBigInt(ev && ev.firstId);
        const quantity = asBigInt(ev && ev.quantity);
        const amount = asBigInt(ev && ev.amount);
        const fee = asBigInt(ev && ev.fee);
        const net = amount >= fee ? amount - fee : 0n;
        const blockNum = Number(ev && ev.block);
        const block = Number.isFinite(blockNum) && blockNum > 0 ? Math.trunc(blockNum) : 0;
        const txRaw = String((ev && ev.tx) || "").trim();
        const tx = isHexHash(txRaw) ? LP.addr64(txRaw) : "";

        gross += amount;
        fees += fee;
        payout += net;
        indexedUnits += quantity;

        const item = { collection, collectionName: name, buyer, buyerRaw, firstId, quantity, amount, fee, net, block, tx, partial };
        allEvents.push(item);
        return item;
      });

      totalGross += gross;
      totalFees += fees;
      totalPayout += payout;
      totalMinted += minted;
      totalSupply += supply;
      totalIndexedUnits += indexedUnits;
      totalSales += events.length;

      return {
        collection,
        name,
        minted,
        supply,
        partial,
        events,
        salesCount: events.length,
        indexedUnits,
        uniqueWallets: rowBuyers.size,
        gross,
        fees,
        payout,
      };
    });

    const partialCollections = rows.filter((r) => r.partial).length;
    const isPartial = topPartial || partialCollections > 0;

    allEvents.sort((a, b) => (b.block - a.block) || (b.firstId > a.firstId ? 1 : b.firstId < a.firstId ? -1 : 0));

    return {
      rows,
      topPartial,
      partialCollections,
      isPartial,
      totalGross,
      totalFees,
      totalPayout,
      totalMinted,
      totalSupply,
      totalIndexedUnits,
      totalSales,
      uniqueWallets: creatorBuyers.size,
      allEvents,
    };
  }

  // ------------------------------------------------------------------
  // Banners & header chrome
  // ------------------------------------------------------------------
  function renderBanners() {
    const items = [];

    if (!LP.factory) {
      items.push(el("div", { className: "banner banner-warn", id: "previewBanner" },
        el("span", { className: "icon", text: "!" }),
        el("div", null,
          el("b", { text: "The launchpad is not live yet" }),
          el("p", { text: "Deploy LaunchpadFactory and configure site/config.js to inspect live Starknet creator analytics." }))));
    }

    if (LP.wallet.account && !LP.wallet.chainOk) {
      const switchBtn = el("button", {
        type: "button",
        className: "btn btn-primary btn-sm",
        id: "switchNetBtn",
        text: `Switch to ${LP.NETWORK_NAMES[LP.network]}`,
        on: { click: () => LP.switchChain() },
      });
      items.push(el("div", { className: "banner banner-warn", id: "wrongNetBanner", role: "alert" },
        el("span", { className: "icon", text: "!" }),
        el("div", null,
          el("b", { text: "Wrong network in wallet" }),
          el("p", { text: `Your connected wallet is not on ${LP.NETWORK_NAMES[LP.network]}. Switch networks so your wallet address matches this launchpad.` }),
          el("div", { className: "row-wrap" }, switchBtn))));
    }

    if (st.data && st.data.isPartial) {
      const d = st.data;
      const detail = d.partialCollections > 0
        ? `${d.partialCollections} of ${d.rows.length} ${d.rows.length === 1 ? "collection" : "collections"} returned partial event history${d.topPartial ? " and the registry scan was partial" : ""}.`
        : "Collection or mint event history could not be scanned completely from Starknet RPC.";
      items.push(el("div", { className: "banner banner-warn", id: "partialBanner", role: "status" },
        el("span", { className: "icon", text: "!" }),
        el("div", null,
          el("b", { text: "Partial data — incomplete event history" }),
          el("p", { text: `${detail} Gross volume, platform fees, net payout, and unique wallet counts below reflect only indexed Minted events and are never estimated from current mint prices.` }))));
    }

    $("banners").replaceChildren(...items);
  }

  function renderCreatorHeader() {
    const valid = !!st.target;
    const creatorHref = valid ? `creator.html?a=${st.target}` : "";
    const isConnectedCreator = Boolean(valid && LP.wallet.account && LP.sameAddr(LP.wallet.account, st.target));

    const heroCreatorLink = $("creatorProfileLink");
    if (valid) {
      heroCreatorLink.href = creatorHref;
      heroCreatorLink.hidden = false;
    } else {
      heroCreatorLink.removeAttribute("href");
      heroCreatorLink.hidden = true;
    }

    const useWalletBtn = $("useWalletBtn");
    if (LP.wallet.account) {
      const alreadyOnWallet = st.mode === "wallet" && LP.sameAddr(LP.wallet.account, st.target);
      useWalletBtn.textContent = `My wallet (${LP.short(LP.wallet.account)})`;
      useWalletBtn.disabled = st.loading || (alreadyOnWallet && LP.wallet.chainOk);
    } else {
      useWalletBtn.textContent = "Connect wallet";
      useWalletBtn.disabled = false;
    }

    const refreshBtn = $("refreshBtn");
    refreshBtn.disabled = !valid || st.loading || !LP.factory;
    refreshBtn.classList.toggle("busy", st.loading);

    const bar = $("activeCreatorBar");
    if (!valid) {
      bar.hidden = true;
      document.title = `Creator analytics — ${LP.platformName}`;
      return;
    }

    bar.hidden = false;
    document.title = `Analytics ${LP.short(st.target)} — ${LP.platformName}`;
    $("activeAddressText").textContent = st.target;
    $("activeCopySlot").replaceChildren(LP.copyButton(st.target, "Copy"));

    const chips = [];
    if (isConnectedCreator) chips.push(LP.chip("Connected wallet", "verified"));
    if (st.data && st.data.isPartial) chips.push(partialChip("Partial data"));
    $("activeCreatorChips").replaceChildren(...chips);

    $("barCreatorLink").href = creatorHref;
    $("barExplorerLink").href = LP.explorerContract(st.target);
    $("barManageLink").hidden = !isConnectedCreator;
  }

  // ------------------------------------------------------------------
  // Empty / Loading / Error / Wrong-Network states
  // ------------------------------------------------------------------
  function showStateCard(nodes) {
    $("analyticsContent").hidden = true;
    const box = $("statePanel");
    box.replaceChildren(...nodes);
    box.hidden = false;
  }

  // ------------------------------------------------------------------
  // Charts (CSP-safe SVG, zero inline style attributes)
  // ------------------------------------------------------------------
  function renderCollectionChart(d) {
    const host = $("collectionChart");
    if (!d.rows.length) {
      host.replaceChildren(el("div", { className: "chart-empty", text: "No collections to chart." }));
      return;
    }

    const sorted = d.rows.slice().sort((a, b) => (
      b.gross > a.gross ? 1 : b.gross < a.gross ? -1 : (b.minted > a.minted ? 1 : b.minted < a.minted ? -1 : 0)
    ));
    const maxGross = sorted.reduce((m, r) => (r.gross > m ? r.gross : m), 0n);

    if (maxGross === 0n) {
      host.replaceChildren(el("div", {
        className: "chart-empty",
        text: d.isPartial
          ? "No indexed mint proceeds in the partial event window."
          : "No paid mint events settled across these collections yet.",
      }));
      return;
    }

    const items = sorted.map((r) => {
      const totalW = r.gross > 0n ? Math.max(8, permille(r.gross, maxGross)) : 0;
      const payoutW = r.gross > 0n ? Math.round((totalW * permille(r.payout, r.gross)) / 1000) : 0;
      const feeW = Math.max(0, totalW - payoutW);

      const barSvg = svgEl("svg", {
        class: "col-bar-svg",
        viewBox: "0 0 1000 10",
        preserveAspectRatio: "none",
        role: "img",
        "aria-label": `${r.name}: net payout ${fmtExactToken(r.payout)}, platform fee ${fmtExactToken(r.fees)}`,
      },
      svgEl("rect", { x: 0, y: 0, width: 1000, height: 10, class: "svg-track" }),
      payoutW > 0 ? svgEl("rect", { x: 0, y: 0, width: payoutW, height: 10, class: "svg-payout" }) : null,
      feeW > 0 ? svgEl("rect", { x: payoutW, y: 0, width: feeW, height: 10, class: "svg-fee" }) : null);

      const titleNode = r.collection
        ? el("a", { href: `collection.html?c=${r.collection}`, text: r.name })
        : el("span", { text: r.name });

      return el("div", { className: "col-bar-item", dataset: r.collection ? { collection: r.collection } : undefined },
        el("div", { className: "col-bar-top" },
          el("span", { className: "col-bar-name" },
            titleNode,
            r.partial ? partialChip("Partial") : null),
          el("span", {
            className: "col-bar-amount",
            text: `${fmtExactToken(r.payout)} (${pctText(r.payout, d.totalPayout || d.totalGross)})`,
          })),
        barSvg,
        el("div", { className: "col-bar-meta" },
          el("span", { text: `Gross ${fmtExactToken(r.gross)} · Fee ${fmtExactToken(r.fees)}` }),
          el("span", { text: `${r.indexedUnits.toLocaleString("en-US")} NFTs · ${r.uniqueWallets.toLocaleString("en-US")} ${r.uniqueWallets === 1 ? "wallet" : "wallets"}` })));
    });

    host.replaceChildren(el("div", { className: "col-bar-list" }, ...items));
  }

  function renderBlockChart(d) {
    const host = $("blockChart");
    const chip = $("blockRangeChip");
    const sub = $("blockChartSub");

    if (!d.allEvents.length) {
      chip.hidden = true;
      sub.textContent = "Gross STRK settled across indexed blocks.";
      host.replaceChildren(el("div", {
        className: "chart-empty",
        text: d.isPartial ? "No mint events available in the partial scan." : "Mint bars appear once the first NFT is minted.",
      }));
      return;
    }

    const blocks = d.allEvents.map((e) => e.block).filter((b) => b > 0);
    const minBlock = blocks.length ? Math.min(...blocks) : 0;
    const maxBlock = blocks.length ? Math.max(...blocks) : 0;

    if (minBlock > 0) {
      chip.textContent = minBlock === maxBlock
        ? `Block #${minBlock.toLocaleString("en-US")}`
        : `#${minBlock.toLocaleString("en-US")} – #${maxBlock.toLocaleString("en-US")}`;
      chip.hidden = false;
    } else {
      chip.hidden = true;
    }

    const bucketCount = minBlock === maxBlock ? 1 : Math.min(BLOCK_BUCKETS, Math.max(4, maxBlock - minBlock + 1, Math.min(BLOCK_BUCKETS, d.allEvents.length)));
    const buckets = Array.from({ length: bucketCount }, () => ({ gross: 0n, units: 0n, count: 0 }));
    const span = Math.max(1, maxBlock - minBlock + 1);

    for (const ev of d.allEvents) {
      let idx = 0;
      if (bucketCount > 1 && ev.block >= minBlock) {
        idx = Math.min(bucketCount - 1, Math.floor(((ev.block - minBlock) * bucketCount) / span));
      }
      buckets[idx].gross += ev.amount;
      buckets[idx].units += ev.quantity;
      buckets[idx].count += 1;
    }

    const peakGross = buckets.reduce((m, b) => (b.gross > m ? b.gross : m), 0n);
    const peakUnits = buckets.reduce((m, b) => (b.units > m ? b.units : m), 0n);

    const W = 480;
    const H = 156;
    const padY = 8;
    const innerH = H - padY * 2;
    const slotW = W / bucketCount;
    const barW = Math.max(6, Math.min(44, slotW * 0.72));

    const gridLines = [0.25, 0.5, 0.75, 1].map((f) => {
      const y = Math.round(padY + innerH * f);
      return svgEl("line", { x1: 0, y1: y, x2: W, y2: y, class: "svg-grid-line" });
    });

    const rects = buckets.map((b, i) => {
      const ratio = peakGross > 0n ? permille(b.gross, peakGross) : permille(b.units, peakUnits);
      if (b.count === 0) return null;
      const h = Math.max(4, Math.round((innerH * ratio) / 1000));
      const x = Math.round(i * slotW + (slotW - barW) / 2);
      const y = padY + innerH - h;
      const label = `${b.count} ${b.count === 1 ? "mint" : "mints"} · ${b.units.toLocaleString("en-US")} NFTs · ${fmtExactToken(b.gross)}`;
      return svgEl("rect", {
        x,
        y,
        width: Math.round(barW),
        height: h,
        rx: 2,
        class: "svg-block-bar",
      }, svgEl("title", null, label));
    });

    sub.textContent = d.isPartial
      ? `Partial window: ${d.totalSales.toLocaleString("en-US")} indexed ${d.totalSales === 1 ? "mint" : "mints"} (${d.totalIndexedUnits.toLocaleString("en-US")} NFTs).`
      : `${d.totalSales.toLocaleString("en-US")} indexed ${d.totalSales === 1 ? "mint" : "mints"} (${d.totalIndexedUnits.toLocaleString("en-US")} NFTs).`;

    const svg = svgEl("svg", {
      class: "block-svg",
      viewBox: `0 0 ${W} ${H}`,
      preserveAspectRatio: "none",
      role: "img",
      "aria-label": "Mint volume by Starknet block",
    }, ...gridLines, ...rects);

    const leftLabel = minBlock > 0 ? `Block #${minBlock.toLocaleString("en-US")}` : "Earliest indexed";
    const rightLabel = maxBlock > 0 ? `Block #${maxBlock.toLocaleString("en-US")}` : "Latest indexed";

    host.replaceChildren(el("div", { className: "block-chart-box" },
      svg,
      el("div", { className: "block-axis" },
        el("span", { text: leftLabel }),
        el("span", { text: `Peak bucket: ${fmtExactToken(peakGross)}` }),
        el("span", { text: rightLabel }))));
  }

  // ------------------------------------------------------------------
  // Tables & KPIs
  // ------------------------------------------------------------------
  function renderDashboard() {
    const d = st.data;
    if (!d) return;

    if (!d.rows.length) {
      showStateCard([
        el("h2", { text: d.isPartial ? "No collections returned (partial scan)" : "No collections found for this creator" }),
        el("p", {
          text: d.isPartial
            ? "The registry scan was incomplete and returned zero collections. Refresh to try again."
            : "This Starknet address has no visible launchpad collections yet.",
        }),
        el("div", { className: "row-wrap" },
          d.isPartial
            ? el("button", { type: "button", className: "btn btn-primary", text: "Retry", on: { click: () => loadAnalytics(st.target) } })
            : el("a", { className: "btn btn-primary", href: "create.html", text: "Launch a collection" }),
          el("a", { className: "btn btn-ghost", href: `creator.html?a=${st.target}`, text: "Creator profile →" })),
      ]);
      return;
    }

    $("statePanel").hidden = true;
    $("analyticsContent").hidden = false;

    // KPI badges for partial states
    for (const id of ["badgePayout", "badgeGross", "badgeFees", "badgeWallets", "badgeMinted"]) {
      const partial = id === "badgeMinted" ? d.topPartial : d.isPartial;
      $(id).replaceChildren(...(partial ? [partialChip()] : []));
    }

    // Exact BigInt KPI values
    $("valPayout").textContent = fmtExactToken(d.totalPayout);
    $("subPayout").textContent = d.totalGross > 0n
      ? `${pctText(d.totalPayout, d.totalGross)} of gross${d.isPartial ? " (indexed partial)" : " settled to payout wallet"}`
      : (d.isPartial ? "Partial event scan" : "Net of platform fee");

    $("valGross").textContent = fmtExactToken(d.totalGross);
    $("subGross").textContent = `${d.totalSales.toLocaleString("en-US")} indexed ${d.totalSales === 1 ? "mint tx" : "mint txs"} · ${d.totalIndexedUnits.toLocaleString("en-US")} NFTs`;

    $("valFees").textContent = fmtExactToken(d.totalFees);
    $("subFees").textContent = d.totalGross > 0n
      ? `Effective ${pctText(d.totalFees, d.totalGross)} protocol share`
      : "Paid per mint transaction";

    const creatorPct = d.totalGross > 0n ? Number((d.totalPayout * 10000n) / d.totalGross) / 100 : 95;
    const feePct = d.totalGross > 0n ? Math.max(0, 100 - creatorPct) : 5;
    $("kpiSplitCreator").style.width = `${creatorPct}%`;
    $("kpiSplitFee").style.width = `${feePct}%`;

    $("valUniqueWallets").textContent = d.uniqueWallets.toLocaleString("en-US");
    $("subUniqueWallets").textContent = d.isPartial
      ? "Distinct minters in partial history"
      : `Across ${d.rows.length.toLocaleString("en-US")} ${d.rows.length === 1 ? "collection" : "collections"}`;

    $("valMinted").textContent = `${d.totalMinted.toLocaleString("en-US")} / ${d.totalSupply.toLocaleString("en-US")}`;
    $("subMinted").textContent = `${d.rows.length.toLocaleString("en-US")} ${d.rows.length === 1 ? "collection" : "collections"}${d.isPartial ? ` · ${d.totalIndexedUnits.toLocaleString("en-US")} NFTs indexed` : ""}`;

    // Charts
    renderCollectionChart(d);
    renderBlockChart(d);

    // Sales by collection table
    const isOwnWallet = Boolean(LP.wallet.account && LP.sameAddr(LP.wallet.account, st.target));
    $("collectionsCount").textContent = `${d.rows.length.toLocaleString("en-US")} ${d.rows.length === 1 ? "collection" : "collections"}${d.isPartial ? " · partial" : ""}`;

    const tbodyRows = d.rows.map((r) => {
      const supplyPermille = r.supply > 0n ? permille(r.minted, r.supply) : 0;
      const miniBar = svgEl("svg", {
        class: "mini-progress-svg",
        viewBox: "0 0 1000 4",
        preserveAspectRatio: "none",
        "aria-hidden": "true",
      },
      svgEl("rect", { x: 0, y: 0, width: 1000, height: 4, class: "svg-track" }),
      supplyPermille > 0 ? svgEl("rect", { x: 0, y: 0, width: supplyPermille, height: 4, class: "svg-supply-fill" }) : null);

      const colTitle = r.collection
        ? el("a", { className: "col-link", href: `collection.html?c=${r.collection}`, text: r.name })
        : el("span", { text: r.name });

      const subLinks = [];
      if (r.collection) {
        subLinks.push(el("span", { text: LP.short(r.collection) }));
        if (isOwnWallet) {
          subLinks.push(el("a", { href: `manage.html?c=${r.collection}`, text: "Manage" }));
        }
      }

      const indexedLabel = r.partial
        ? `${r.indexedUnits.toLocaleString("en-US")} / ${r.minted.toLocaleString("en-US")} NFTs (${r.salesCount.toLocaleString("en-US")} txs)`
        : `${r.indexedUnits.toLocaleString("en-US")} NFTs (${r.salesCount.toLocaleString("en-US")} ${r.salesCount === 1 ? "tx" : "txs"})`;

      return el("tr", { dataset: r.collection ? { collection: r.collection, partial: r.partial ? "true" : "false" } : undefined },
        el("td", null,
          el("div", { className: "col-cell" },
            el("div", { className: "col-cell-head" },
              colTitle,
              r.partial ? partialChip("Partial") : null),
            el("div", { className: "col-cell-sub" }, ...subLinks))),
        el("td", null,
          el("div", { className: "mint-cell" },
            el("span", { className: "mono", text: `${r.minted.toLocaleString("en-US")} / ${r.supply.toLocaleString("en-US")}` }),
            miniBar)),
        el("td", { className: "num-col mono", text: indexedLabel }),
        el("td", { className: "num-col mono", text: r.uniqueWallets.toLocaleString("en-US") }),
        el("td", { className: "num-col mono", text: fmtExactToken(r.gross) }),
        el("td", { className: "num-col mono", text: fmtExactToken(r.fees) }),
        el("td", { className: "num-col mono payout-cell", text: fmtExactToken(r.payout) }));
    });

    $("collectionRows").replaceChildren(...tbodyRows);

    $("collectionFoot").replaceChildren(
      el("tr", null,
        el("td", null,
          el("span", { className: "row-wrap" },
            el("span", { text: "Creator total" }),
            d.isPartial ? partialChip("Partial") : null)),
        el("td", { className: "mono", text: `${d.totalMinted.toLocaleString("en-US")} / ${d.totalSupply.toLocaleString("en-US")}` }),
        el("td", { className: "num-col mono", text: `${d.totalIndexedUnits.toLocaleString("en-US")} NFTs (${d.totalSales.toLocaleString("en-US")} ${d.totalSales === 1 ? "tx" : "txs"})` }),
        el("td", { className: "num-col mono", text: d.uniqueWallets.toLocaleString("en-US") }),
        el("td", { className: "num-col mono", text: fmtExactToken(d.totalGross) }),
        el("td", { className: "num-col mono", text: fmtExactToken(d.totalFees) }),
        el("td", { className: "num-col mono payout-cell", text: fmtExactToken(d.totalPayout) })));

    // Recent indexed mint events
    const recent = d.allEvents.slice(0, RECENT_LIMIT);
    $("recentMintsCount").textContent = d.allEvents.length > RECENT_LIMIT
      ? `Showing ${RECENT_LIMIT} of ${d.allEvents.length.toLocaleString("en-US")}${d.isPartial ? " (partial)" : ""}`
      : `${d.allEvents.length.toLocaleString("en-US")} ${d.allEvents.length === 1 ? "event" : "events"}${d.isPartial ? " (partial)" : ""}`;

    if (!recent.length) {
      $("recentMintsWrap").hidden = true;
      $("noEventsMsg").textContent = d.isPartial
        ? "No mint events were captured in this partial scan."
        : "No indexed mint events recorded for these collections yet.";
      $("noEventsMsg").hidden = false;
      $("recentMintRows").replaceChildren();
    } else {
      $("recentMintsWrap").hidden = false;
      $("noEventsMsg").hidden = true;
      $("recentMintRows").replaceChildren(...recent.map((ev) => {
        const lastId = ev.quantity > 1n ? ev.firstId + ev.quantity - 1n : ev.firstId;
        const tokenLabel = ev.firstId > 0n
          ? (ev.quantity > 1n
            ? `#${ev.firstId.toLocaleString("en-US")}–#${lastId.toLocaleString("en-US")} (×${ev.quantity.toLocaleString("en-US")})`
            : `#${ev.firstId.toLocaleString("en-US")}`)
          : `×${ev.quantity.toLocaleString("en-US")}`;

        const colNode = ev.collection
          ? el("a", { href: `collection.html?c=${ev.collection}`, text: ev.collectionName })
          : el("span", { text: ev.collectionName });

        const buyerNode = ev.buyer
          ? el("a", {
            className: "mono",
            href: LP.explorerContract(ev.buyer),
            target: "_blank",
            rel: "noopener noreferrer",
            text: LP.short(ev.buyer),
          })
          : el("span", { className: "mono muted", text: "—" });

        const blockText = ev.block > 0 ? `#${ev.block.toLocaleString("en-US")}` : "—";
        const txNode = ev.tx
          ? el("a", {
            className: "mono",
            href: LP.explorerTx(ev.tx),
            target: "_blank",
            rel: "noopener noreferrer",
            text: `${blockText} · ${LP.short(ev.tx)} ↗`,
          })
          : el("span", { className: "mono muted", text: blockText });

        return el("tr", null,
          el("td", null, colNode),
          el("td", { className: "mono", text: tokenLabel }),
          el("td", null, buyerNode),
          el("td", { className: "num-col mono", text: fmtExactToken(ev.amount) }),
          el("td", { className: "num-col mono", text: fmtExactToken(ev.fee) }),
          el("td", { className: "num-col mono payout-cell", text: fmtExactToken(ev.net) }),
          el("td", { className: "num-col" }, txNode));
      }));
    }
  }

  // ------------------------------------------------------------------
  // Loading & lifecycle
  // ------------------------------------------------------------------
  async function loadAnalytics(address) {
    if (!address || !LP.isAddress(address)) return;
    const target = LP.addr64(address);
    const reqId = ++st.reqId;

    st.target = target;
    st.loading = true;
    st.error = "";
    st.data = null;

    renderBanners();
    renderCreatorHeader();

    if (!LP.factory) {
      st.loading = false;
      renderCreatorHeader();
      showStateCard([
        el("h2", { text: "Launchpad not deployed yet" }),
        el("p", { text: "Creator analytics becomes available once LaunchpadFactory is configured in site/config.js." }),
      ]);
      return;
    }

    if (!window.SQEvents || typeof window.SQEvents.analytics !== "function") {
      st.loading = false;
      renderCreatorHeader();
      showStateCard([
        el("h2", { text: "Analytics indexer unavailable" }),
        el("p", { text: "window.SQEvents.analytics is not available on this page." }),
      ]);
      return;
    }

    showStateCard([
      el("div", { className: "loading-pulse", "aria-hidden": "true" }),
      el("h2", { text: "Indexing on-chain mint events…" }),
      el("p", { text: `Reading collections and STRK Minted events for ${LP.short(target)}.` }),
    ]);

    try {
      const res = await window.SQEvents.analytics(target);
      if (reqId !== st.reqId) return;
      st.data = normalizeAnalytics(res);
      st.loading = false;
      renderBanners();
      renderCreatorHeader();
      renderDashboard();
    } catch (err) {
      if (reqId !== st.reqId) return;
      console.warn("Creator analytics load failed:", err);
      st.loading = false;
      st.error = (err && err.message) ? String(err.message) : "Starknet RPC could not be reached.";
      renderBanners();
      renderCreatorHeader();
      showStateCard([
        el("h2", { text: "Could not load creator analytics" }),
        el("p", { text: "Starknet RPC could not be reached while reading creator events. Please try again." }),
        el("div", { className: "row-wrap" },
          el("button", {
            type: "button",
            className: "btn btn-primary",
            id: "retryBtn",
            text: "Try again",
            on: { click: () => loadAnalytics(target) },
          })),
      ]);
    }
  }

  function syncWalletMode() {
    renderBanners();
    if (st.mode !== "wallet") {
      renderCreatorHeader();
      return;
    }

    const acct = LP.wallet.account ? LP.addr64(LP.wallet.account) : "";
    const chainOk = Boolean(LP.wallet.chainOk);

    if (!acct) {
      ++st.reqId;
      st.loading = false;
      st.target = "";
      st.data = null;
      st.forceWrongNetWalletLoad = false;
      $("addressInput").value = "";
      $("addressInput").classList.remove("invalid");
      LP.setStatus($("addressStatus"), "");
      renderBanners();
      renderCreatorHeader();
      showStateCard([
        el("h2", { text: "Connect a wallet or enter a creator address" }),
        el("p", { text: "Connect your Starknet wallet to inspect your creator payouts, or paste any creator address above." }),
        el("div", { className: "row-wrap" },
          el("button", {
            type: "button",
            className: "btn btn-primary",
            id: "connectPromptBtn",
            text: "Connect wallet",
            on: { click: () => LP.openWalletDialog() },
          })),
      ]);
      return;
    }

    $("addressInput").value = acct;
    $("addressInput").classList.remove("invalid");
    LP.setStatus($("addressStatus"), "");

    if (!chainOk && !st.forceWrongNetWalletLoad) {
      ++st.reqId;
      st.loading = false;
      st.target = acct;
      st.data = null;
      renderBanners();
      renderCreatorHeader();
      showStateCard([
        el("h2", { text: `Switch your wallet to ${LP.NETWORK_NAMES[LP.network]}` }),
        el("p", { text: `Your wallet (${LP.short(acct)}) is connected to a different network. Switch to ${LP.NETWORK_NAMES[LP.network]} to load your creator analytics, or inspect this address directly.` }),
        el("div", { className: "row-wrap" },
          el("button", {
            type: "button",
            className: "btn btn-primary",
            id: "stateSwitchNetBtn",
            text: `Switch to ${LP.NETWORK_NAMES[LP.network]}`,
            on: { click: () => LP.switchChain() },
          }),
          el("button", {
            type: "button",
            className: "btn btn-ghost",
            id: "loadAnywayBtn",
            text: "Inspect address anyway",
            on: {
              click: () => {
                st.forceWrongNetWalletLoad = true;
                loadAnalytics(acct);
              },
            },
          })),
      ]);
      return;
    }

    if (!LP.sameAddr(st.target, acct) || (!st.data && !st.loading)) {
      loadAnalytics(acct);
    } else {
      renderCreatorHeader();
    }
  }

  function applyQueryOrWallet() {
    const raw = LP.getParam("a").trim();
    if (!raw) {
      st.mode = "wallet";
      st.rawInvalid = "";
      syncWalletMode();
      return;
    }

    if (!LP.isAddress(raw)) {
      ++st.reqId;
      st.mode = "invalid";
      st.rawInvalid = raw;
      st.target = "";
      st.data = null;
      st.loading = false;
      $("addressInput").value = raw;
      $("addressInput").classList.add("invalid");
      LP.setStatus($("addressStatus"), "Enter a valid non-zero Starknet address (0x…).", "err");
      renderBanners();
      renderCreatorHeader();
      showStateCard([
        el("h2", { text: "Invalid Starknet address" }),
        el("p", { text: "The address in the URL or input is not a valid Starknet address. Paste a valid 0x… address above or use your connected wallet." }),
      ]);
      return;
    }

    const addr = LP.addr64(raw);
    st.mode = "custom";
    st.rawInvalid = "";
    $("addressInput").value = addr;
    $("addressInput").classList.remove("invalid");
    LP.setStatus($("addressStatus"), "");
    loadAnalytics(addr);
  }

  function setUrlAddress(addr) {
    try {
      const url = addr ? `analytics.html?a=${addr}` : "analytics.html";
      history.pushState(null, "", url);
    } catch (_) {}
  }

  function bindEvents() {
    $("addressForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const raw = String($("addressInput").value || "").trim();
      if (!raw) {
        if (LP.wallet.account) {
          st.mode = "wallet";
          st.forceWrongNetWalletLoad = false;
          setUrlAddress("");
          syncWalletMode();
        } else {
          $("addressInput").classList.add("invalid");
          LP.setStatus($("addressStatus"), "Enter a Starknet creator address (0x…) or connect a wallet.", "err");
        }
        return;
      }
      if (!LP.isAddress(raw)) {
        $("addressInput").classList.add("invalid");
        LP.setStatus($("addressStatus"), "Not a valid Starknet address (expected non-zero 0x hex below 2^251).", "err");
        return;
      }
      const addr = LP.addr64(raw);
      $("addressInput").value = addr;
      $("addressInput").classList.remove("invalid");
      LP.setStatus($("addressStatus"), "");
      st.mode = "custom";
      setUrlAddress(addr);
      loadAnalytics(addr);
    });

    $("addressInput").addEventListener("input", () => {
      $("addressInput").classList.remove("invalid");
      LP.setStatus($("addressStatus"), "");
    });

    $("useWalletBtn").addEventListener("click", () => {
      if (!LP.wallet.account) {
        st.pendingWalletSwitch = true;
        LP.openWalletDialog();
        return;
      }
      st.mode = "wallet";
      st.forceWrongNetWalletLoad = false;
      setUrlAddress("");
      syncWalletMode();
    });

    $("refreshBtn").addEventListener("click", () => {
      if (st.target && !st.loading) loadAnalytics(st.target);
    });

    window.addEventListener("popstate", () => {
      st.forceWrongNetWalletLoad = false;
      applyQueryOrWallet();
    });

    LP.onWallet(() => {
      const snap = `${LP.wallet.account || ""}:${LP.wallet.chainOk ? "1" : "0"}`;
      const prevAcct = st.lastWalletSnap.split(":")[0] || "";
      st.lastWalletSnap = snap;

      if (prevAcct !== (LP.wallet.account || "")) {
        st.forceWrongNetWalletLoad = false;
      }

      if (st.pendingWalletSwitch && LP.wallet.account) {
        st.pendingWalletSwitch = false;
        st.mode = "wallet";
        st.forceWrongNetWalletLoad = false;
        setUrlAddress("");
      }

      if (st.mode === "wallet") {
        syncWalletMode();
      } else {
        renderBanners();
        renderCreatorHeader();
        if (st.data) renderDashboard();
      }
    });
  }

  function init() {
    LP.initChrome();
    st.lastWalletSnap = `${LP.wallet.account || ""}:${LP.wallet.chainOk ? "1" : "0"}`;
    bindEvents();
    applyQueryOrWallet();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
