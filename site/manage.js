/* Creator panel. Without ?c= it lists the connected wallet's collections; with ?c= it
 * manages one collection. Every action shows exactly what will be signed first.
 * Deliberately NOT offered: ownership transfer / renounce (do that only from a wallet,
 * with care). */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const address = LP.isAddress(LP.getParam("c")) ? LP.addr64(LP.getParam("c")) : "";
  const st = { entry: null, info: null, name: "", contractUri: "", hiddenUri: "", baseUri: "", royalty: null, profile: null, trust: null, loadedFor: "" };

  const val = (id) => String($(id).value || "").trim();

  function banner(kind, title, text) {
    $("banners").replaceChildren(el("div", { className: "banner banner-" + kind },
      el("span", { className: "icon", text: kind === "ok" ? "✓" : kind === "info" ? "i" : "!" }),
      el("div", null, el("b", { text: title }), el("p", { text }))));
  }

  // ------------------------------------------------------------------
  // List view
  // ------------------------------------------------------------------
  async function renderList() {
    $("listView").hidden = false;
    const msg = (t) => { $("listMsg").textContent = t || ""; $("listMsg").hidden = !t; };
    if (!LP.factory) { $("myList").replaceChildren(); msg("The launchpad is not live yet."); return; }
    if (!LP.wallet.account) {
      $("myList").replaceChildren(el("button", { className: "btn btn-primary", type: "button", text: "Connect wallet", on: { click: () => LP.openWalletDialog() } }));
      msg("");
      return;
    }
    msg("Loading your collections…");
    try {
      const account = LP.wallet.account;
      // Every registry (v2 first, then the legacy v1 factory), newest first in each.
      const counts = await LP.rpcMany("starknet_call", LP.factories.map((f) => LP.callReq(f, LP.SEL.creator_collection_count, [account])));
      if (counts.some((r) => !r || !r.result)) throw new Error("read failed");
      const reqs = [];
      LP.factories.forEach((f, j) => {
        const n = LP.num(counts[j].result[0]);
        for (let k = n - 1; k >= 0 && reqs.length < 200; k--) reqs.push(LP.callReq(f, LP.SEL.creator_collection_at, [account, LP.toHex(k)]));
      });
      const res = await LP.rpcMany("starknet_call", reqs);
      const addrs = res.filter((r) => r && r.result).map((r) => LP.addr64(r.result[0]));
      const details = await LP.loadCollections(addrs);
      if (account !== LP.wallet.account) return;
      if (!addrs.length) { $("myList").replaceChildren(); msg("You have not launched a collection from this wallet yet."); return; }
      msg("");
      $("myList").replaceChildren(...addrs.map((a, k) => {
        const d = details[k];
        const media = el("div", { className: "media" }, el("img", { alt: "" }));
        LP.monogram(media, d ? d.name : "?", a);
        if (d) LP.fetchJson(d.contractUri).then((j) => { const m = LP.parseCollectionMeta(j); if (m && m.images.length) LP.setImage(media.querySelector("img"), m.images); });
        const status = d ? LP.statusOf(d.info) : "unknown";
        return el("a", { className: "list-item", href: "manage.html?c=" + a },
          media,
          el("div", { className: "grow" }, el("b", { text: d ? d.name : "Collection" }), el("span", { className: "mono small muted", text: LP.short(a) })),
          d ? el("span", { className: "mono small", text: `${d.info.minted} / ${d.info.supply}` }) : null,
          LP.chip(LP.STATUS_LABEL[status], status));
      }));
    } catch (e) {
      console.warn(e);
      msg("Starknet could not be reached. Please try again.");
    }
  }

  // ------------------------------------------------------------------
  // One collection
  // ------------------------------------------------------------------
  async function load() {
    const [d] = await LP.loadCollections([address]);
    if (!d) throw new Error("read failed");
    const res = await LP.rpcMany("starknet_call", [
      LP.callReq(address, LP.SEL.unrevealed_uri),
      LP.callReq(address, LP.SEL.base_uri),
      // ERC-2981: royalty for a 10,000 sale price is exactly the rate in basis points.
      LP.callReq(address, LP.SEL.royalty_info, ["0x1", "0x0", "0x2710", "0x0"]),
    ]);
    Object.assign(st, { info: d.info, name: d.name, contractUri: d.contractUri });
    st.trust = LP.isV2(d.info) ? await LP.loadTrust(address) : null;
    st.hiddenUri = res[0] && res[0].result ? LP.decodeByteArray(res[0].result) || "" : "";
    st.baseUri = res[1] && res[1].result ? LP.decodeByteArray(res[1].result) || "" : "";
    st.royalty = res[2] && res[2].result && res[2].result.length >= 2
      ? { receiver: LP.addr64(res[2].result[0]), bps: LP.num(res[2].result[1]) }
      : null;
    st.profile = LP.parseCollectionMeta(await LP.fetchJson(st.contractUri));
  }

  const isOwner = () => !!(LP.wallet.account && st.info && LP.sameAddr(LP.wallet.account, st.info.owner));

  function fillInputs() {
    const i = st.info;
    $("priceInput").value = LP.formatUnits(i.price, LP.decimals, 18).replace(/,/g, "");
    $("limitInput").value = String(i.maxPerWallet);
    $("supplyInput").value = "";
    $("supplyInput").placeholder = `${i.minted} – ${i.supply - 1n}`;
    $("treasuryInput").value = i.treasury;
    // Never prefill a guess: if the current receiver could not be read, the owner types it.
    $("royaltyAddr").value = st.royalty ? st.royalty.receiver : "";
    $("royaltyAddr").placeholder = st.royalty ? "" : "0x… current receiver could not be read, enter it";
    $("royaltyPct").value = String((st.royalty ? st.royalty.bps : i.royaltyBps) / 100);
    $("hiddenInput").value = st.hiddenUri;
    $("revealInput").value = st.baseUri;
    if (!st.baseUri && st.trust && st.trust.commitment) {
      // The folder locked at launch, if it was created on this device.
      try { $("revealInput").value = localStorage.getItem("lp_lock_" + address) || ""; } catch (_) {}
    }
    if (!$("reserveTo").value) $("reserveTo").value = LP.wallet.account || i.owner;
    if (i.mintStart) {
      const dt = new Date(i.mintStart * 1000);
      const pad = (x) => String(x).padStart(2, "0");
      $("startInput").value = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    }
    const raw = st.profile ? st.profile.raw : {};
    const str = (v) => (typeof v === "string" ? v : "");
    $("pDesc").value = str(raw.description);
    $("pImage").value = str(raw.image);
    $("pBanner").value = str(raw.banner_image || raw.banner);
    $("pWebsite").value = str(raw.external_link || raw.website);
    $("pX").value = str(raw.x || raw.twitter);
    $("pDiscord").value = str(raw.discord);
  }

  function renderOverview() {
    const i = st.info;
    $("mName").textContent = st.name || "Collection";
    document.title = `Manage ${st.name || "collection"} — ${LP.platformName}`;
    const status = LP.statusOf(i);
    $("mChips").replaceChildren(LP.trustChip(st.entry), LP.chip(LP.STATUS_LABEL[status], status));
    $("pageLink").href = "collection.html?c=" + address;
    const rows = [
      ["Contract", el("span", { className: "addr-cell" }, el("span", { text: address }), LP.copyButton(address))],
      ["Owner", el("span", { className: "addr-cell" }, el("span", { text: i.owner }), LP.copyButton(i.owner))],
      ["Minted", `${i.minted} / ${i.supply}`],
      ["Price", LP.fmtToken(i.price)],
      ["Platform fee", LP.fmtBps(i.feeBps) + " (fixed at launch)"],
      ["Royalty", LP.fmtBps(st.royalty ? st.royalty.bps : i.royaltyBps)],
      ["Mint start", i.mintStart ? LP.fmtDate(i.mintStart) : "At launch"],
      ...LP.trustRows(st.trust, i),
    ];
    $("overview").replaceChildren(...rows.flatMap(([k, v]) => [el("dt", { text: k }), v instanceof Node ? el("dd", null, v) : el("dd", { text: v })]));
    $("saleState").textContent = LP.STATUS_LABEL[status] + (i.saleActive ? "" : " (paused by you)");
    $("pauseBtn").hidden = !i.saleActive;
    $("resumeBtn").hidden = i.saleActive;
    $("supplyHint").textContent = `Minted so far: ${i.minted}. The new max supply must be at least that and below ${i.supply}.`;
    const t = st.trust;
    $("metaState").textContent = i.frozen
      ? "Revealed and frozen forever. Token metadata can no longer change."
      : i.revealed
        ? (t && t.autoFreezeAt ? `Revealed. It freezes automatically on ${LP.fmtDate(t.autoFreezeAt)}; until then you can fix the folder or freeze now.` : "Revealed. You can still fix the folder, then freeze.")
        : t && t.commitment ? "Hidden. The reveal is locked to the metadata folder you committed at launch." : "Hidden: every NFT shows the placeholder until you reveal.";

    const owner = isOwner();
    const frozen = i.frozen;
    document.querySelectorAll("#manageView .panel button, #manageView .panel input, #manageView .panel textarea").forEach((n) => {
      if (n.id === "testHiddenManageBtn" || n.id === "testRevealManageBtn") return;
      n.disabled = !owner;
    });
    // v2: the owner's own mints come from the declared reserve, so the paid first mint is replaced by it.
    $("firstMintBox").hidden = !owner || !!t;
    $("reserveBox").hidden = !owner || !t || !t.reserve;
    if (t && t.reserve) {
      const left = t.reserve - t.reserveMinted;
      $("reserveLeft").textContent = `· ${left} of ${t.reserve} left`;
      $("reserveBtn").disabled = !owner || left <= 0 || i.minted >= i.supply;
    }
    if (owner) {
      const first = firstMintBlocker();
      $("firstMintBtn").disabled = !!first;
      $("firstMintHint").textContent = first || "One transaction: opens the sale if it is locked, buys token #1 at the full price, then locks it again. Nobody can mint in between.";
      for (const id of ["hiddenInput", "hiddenBtn", "revealInput", "revealBtn"]) $(id).disabled = frozen;
      for (const id of ["freezeInput", "freezeBtn"]) $(id).disabled = frozen || !i.revealed;
      $("supplyBtn").disabled = i.supply <= i.minted;
    }
    if (!LP.wallet.account) banner("info", "Read-only", "Connect the owner wallet to make changes.");
    else if (!owner) banner("warn", "Read-only", `Only the owner (${LP.short(i.owner)}) can change this collection.`);
    else if (st.entry.hidden) banner("warn", "Removed by the platform", "This collection was hidden from the launchpad site. Contact the platform team if you think this is a mistake.");
    else $("banners").replaceChildren();
  }

  async function reload() {
    try {
      await load();
      fillInputs();
      renderOverview();
    } catch (e) {
      console.warn(e);
      banner("warn", "Network unreachable", "Starknet could not be reached. Please reload in a moment.");
    }
  }

  /** Confirm → sign → wait → reload. */
  async function act(statusId, title, rows, calls, opts) {
    if (!isOwner()) { LP.setStatus($(statusId), "Only the owner can do this.", "err"); return; }
    if (!(await LP.confirmDialog(title, rows, opts))) return;
    const r = await LP.runTx(calls, $(statusId));
    if (r) await reload();
  }
  const fail = (statusId, text) => LP.setStatus($(statusId), text, "err");
  const callOf = (entry_point, calldata = []) => [{ contract_address: address, entry_point, calldata }];

  function uriOk(u, folder) {
    if (!u || /\s/.test(u)) return false;
    if (!(/^ipfs:\/\//.test(u) || /^ar:\/\//.test(u) || LP.safeUrl(u) || LP.parseDataJson(u))) return false;
    if (folder && !u.endsWith("/")) return false;
    return LP.utf8Len(u) <= LP.LIMITS.maxUri;
  }

  /** Royalty sent to these addresses could never be spent: refuse them. */
  function royaltyReceiverProblem(a) {
    if (/^0x0*$/i.test(a)) return "Royalty receiver cannot be 0x0.";
    if (!LP.isAddress(a)) return "Royalty receiver: not a valid address.";
    if (LP.sameAddr(a, address)) return "Royalty receiver cannot be the collection contract itself.";
    if (LP.sameAddr(a, LP.paymentToken)) return `Royalty receiver cannot be the ${LP.symbol} token contract.`;
    if (LP.factories.some((f) => LP.sameAddr(a, f))) return "Royalty receiver cannot be the launchpad factory.";
    return "";
  }

  // ------------------------------------------------------------------
  // Owner first mint: one atomic multicall that takes token #1 at the full price.
  // ------------------------------------------------------------------
  /** Why the first mint is not possible right now ("" = possible). */
  function firstMintBlocker() {
    const i = st.info;
    if (!i) return "Loading…";
    if (i.minted > 0n) return "Token #1 is already minted, so this is no longer available.";
    if (i.supply < 1n) return "Max supply is 0.";
    if (!LP.tokenOk(i)) return `This collection does not use the official ${LP.symbol} token.`;
    if (st.entry && st.entry.hidden) return "This collection was removed by the platform.";
    return "";
  }

  /** The calls, in order. Locks that are open already are left alone. */
  function firstMintPlan() {
    const i = st.info;
    const steps = [];
    const calls = [];
    const wasPaused = !i.saleActive;
    // A start time in the future, or within the last few minutes (the chain clock may lag), is reopened then restored.
    const reopenStart = i.mintStart > 0 && i.mintStart > LP.chainNow(i) - 300;
    if (wasPaused) { calls.push(...callOf("set_sale_active", ["0x1"])); steps.push("resume sale"); }
    if (reopenStart) { calls.push(...callOf("set_mint_start", ["0x0"])); steps.push("open mint start"); }
    calls.push({ contract_address: LP.paymentToken, entry_point: "approve", calldata: [address, ...LP.u256Calldata(i.price)] });
    steps.push(`approve exactly ${LP.fmtToken(i.price)}`);
    calls.push(...callOf("mint", ["0x1"]));
    steps.push("mint(1) → token #1");
    if (reopenStart) { calls.push(...callOf("set_mint_start", [LP.toHex(i.mintStart)])); steps.push(`restore start (${LP.fmtDate(i.mintStart)})`); }
    if (wasPaused) { calls.push(...callOf("set_sale_active", ["0x0"])); steps.push("pause sale again"); }
    return { calls, steps, locked: wasPaused || reopenStart };
  }

  function bindActions() {
    if ($("copyMintLink")) {
      $("copyMintLink").addEventListener("click", async () => {
        const mintUrl = new URL("collection.html?c=" + address, location.href).href;
        if (await LP.copyText(mintUrl)) LP.toast("Mint link copied.", "ok");
      });
    }
    const LPT = window.LPTools;
    if (LPT) {
      const wireVerify = (btnId, inputId, folder) => {
        const b = $(btnId);
        if (!b) return;
        b.addEventListener("click", async () => {
          b.disabled = true;
          b.classList.add("busy");
          const res = await LPT.inspectUri(val(inputId), { folder, tokenId: 1 });
          b.disabled = false;
          b.classList.remove("busy");
          LPT.renderInspectBox($("metaVerifyResult"), res);
        });
      };
      wireVerify("testHiddenManageBtn", "hiddenInput", false);
      wireVerify("testRevealManageBtn", "revealInput", true);
    }

    $("pauseBtn").addEventListener("click", () => act("saleStatus", "Pause the sale?", [["Collection", st.name], ["Effect", "Nobody can mint until you resume"]], callOf("set_sale_active", ["0x0"])));
    $("resumeBtn").addEventListener("click", () => act("saleStatus", "Resume the sale?", [["Collection", st.name], ["Effect", "Minting is possible again (from the mint start time)"]], callOf("set_sale_active", ["0x1"])));
    $("startBtn").addEventListener("click", () => {
      const t = Date.parse(val("startInput"));
      if (!Number.isFinite(t)) return fail("saleStatus", "Pick a date and time.");
      const ts = Math.floor(t / 1000);
      act("saleStatus", "Change the mint start?", [["New start", LP.fmtDate(ts)]], callOf("set_mint_start", [LP.toHex(ts)]));
    });
    $("startNowBtn").addEventListener("click", () => act("saleStatus", "Open minting now?", [["Mint start", "Immediately"]], callOf("set_mint_start", ["0x0"])));
    $("firstMintBtn").addEventListener("click", () => {
      const blocker = firstMintBlocker();
      if (blocker) return fail("saleStatus", blocker);
      const i = st.info;
      const plan = firstMintPlan();
      const fee = (i.price * BigInt(i.feeBps)) / 10000n;
      act("saleStatus", "Mint #1 as the owner?", [
        ["Collection", st.name],
        ["You pay", `${LP.fmtToken(i.price)} (normal paid mint, exact approval for 1 NFT)`],
        ["Split", `${LP.fmtToken(fee)} platform fee · ${LP.fmtToken(i.price - fee)} to the payout wallet`],
        ["You receive", "Token #1"],
        ["Steps in one transaction", plan.steps.join(" → ")],
      ], plan.calls, {
        note: plan.locked
          ? "One atomic transaction: it unlocks the sale, mints token #1 to your wallet at the full price and locks the sale again. Nobody can mint in between, and if any step fails nothing happens."
          : "The sale is already open, so this is a normal paid mint of token #1 to your wallet, in one transaction.",
        okText: "Mint #1",
      });
    });

    $("priceBtn").addEventListener("click", () => {
      let p;
      try { p = LP.parseUnits(val("priceInput")); } catch (e) { return fail("priceStatus", e.message); }
      if (p <= 0n) return fail("priceStatus", "The price cannot be 0: free mints are not possible.");
      if (p < LP.MIN_PRICE) return fail("priceStatus", `The price cannot be below ${LP.MIN_PRICE_TEXT} ${LP.symbol}.`);
      if (st.trust && st.trust.priceLocked && p > st.info.price) return fail("priceStatus", "Price lock: public minting has started, so the price can only go down.");
      const fee = (p * BigInt(st.info.feeBps)) / 10000n;
      act("priceStatus", "Change the price?", [["Old price", LP.fmtToken(st.info.price)], ["New price", LP.fmtToken(p)], ["You receive per mint", LP.fmtToken(p - fee)]], callOf("set_mint_price", LP.u256Calldata(p)));
    });
    $("limitBtn").addEventListener("click", () => {
      const v = val("limitInput");
      if (!/^\d{1,9}$/.test(v) || Number(v) > LP.MAX_U32) return fail("priceStatus", "Whole number, 0 = unlimited.");
      act("priceStatus", "Change the wallet limit?", [["Max per wallet", Number(v) ? v : "Unlimited"]], callOf("set_max_per_wallet", [LP.toHex(Number(v))]));
    });
    $("supplyBtn").addEventListener("click", () => {
      const v = val("supplyInput");
      if (!/^\d{1,9}$/.test(v)) return fail("priceStatus", "Enter a whole number.");
      const n = BigInt(v);
      if (n >= st.info.supply) return fail("priceStatus", "Max supply can only go down.");
      if (n < st.info.minted) return fail("priceStatus", `Cannot go below the ${st.info.minted} already minted.`);
      act("priceStatus", "Reduce max supply?", [["Current max", String(st.info.supply)], ["New max", String(n)]], callOf("reduce_max_supply", LP.u256Calldata(n)),
        { danger: true, note: "This cannot be undone: supply can never be raised again.", okText: "Reduce supply" });
    });

    $("treasuryBtn").addEventListener("click", () => {
      const a = val("treasuryInput");
      if (!LP.isAddress(a)) return fail("payoutStatus", "Not a valid Starknet address.");
      if (LP.sameAddr(a, LP.paymentToken) || LP.factories.some((f) => LP.sameAddr(a, f)) || LP.sameAddr(a, address)) return fail("payoutStatus", "This address cannot receive payouts.");
      act("payoutStatus", "Change the payout wallet?", [["New payout wallet", LP.addr64(a)]], callOf("set_treasury", [LP.addr64(a)]),
        { note: "Double-check the address: future mint income goes there." });
    });
    $("royaltyBtn").addEventListener("click", () => {
      const a = val("royaltyAddr");
      const r = val("royaltyPct");
      const bad = royaltyReceiverProblem(a);
      if (bad) return fail("payoutStatus", bad);
      if (!/^\d{1,2}(\.\d{1,2})?$/.test(r) || Math.round(Number(r) * 100) > LP.LIMITS.maxRoyaltyBps) return fail("payoutStatus", "Royalty: 0 to 10.");
      const bps = Math.round(Number(r) * 100);
      act("payoutStatus", "Change the royalty?", [["Receiver", LP.addr64(a)], ["Rate", LP.fmtBps(bps)]], callOf("set_royalty", [LP.addr64(a), LP.toHex(bps)]));
    });

    $("hiddenBtn").addEventListener("click", () => {
      const u = val("hiddenInput");
      if (!uriOk(u, false)) return fail("metaStatus", "Use an ipfs://, ar:// or https:// link to a JSON file.");
      act("metaStatus", "Change the placeholder metadata?", [["New URI", u.length > 80 ? u.slice(0, 77) + "…" : u]], callOf("set_unrevealed_uri", LP.encodeByteArray(u)));
    });
    $("revealBtn").addEventListener("click", async () => {
      const u = val("revealInput");
      if (!uriOk(u, true)) return fail("metaStatus", "Use an ipfs://, ar:// or https:// folder link ending with “/”.");
      const rows = [["Metadata folder", u], ["Token 1 will read", u + "1"]];
      if (st.trust && st.trust.commitment) {
        // The contract refuses any other folder: check before asking for a signature.
        if ((await LP.sha256Uint(u)) !== st.trust.commitment) {
          return fail("metaStatus", "This folder does not match the reveal locked at launch. Only the committed folder can be revealed: check for a typo or a missing “/”.");
        }
        rows.push(["Locked reveal", "Matches the folder committed at launch ✓"]);
      }
      act("metaStatus", "Reveal the collection?", rows, callOf("reveal", LP.encodeByteArray(u)),
        { note: "Check that " + u + "1 opens the right JSON before you sign." });
    });
    $("reserveBtn").addEventListener("click", () => {
      const t = st.trust;
      if (!t || !t.reserve) return fail("saleStatus", "This collection has no creator reserve.");
      const to = val("reserveTo");
      const q = val("reserveQty");
      if (!LP.isAddress(to)) return fail("saleStatus", "Recipient: not a valid Starknet address.");
      if (!/^\d{1,2}$/.test(q) || Number(q) < 1 || Number(q) > LP.LIMITS.maxPerTx) return fail("saleStatus", `Quantity: 1 to ${LP.LIMITS.maxPerTx} per transaction.`);
      const n = Number(q);
      const left = t.reserve - t.reserveMinted;
      if (n > left) return fail("saleStatus", `Only ${left} left in the reserve.`);
      if (st.info.minted + BigInt(n) > st.info.supply) return fail("saleStatus", "Not enough supply left.");
      act("saleStatus", "Mint from the creator reserve?", [
        ["Collection", st.name],
        ["Quantity", String(n)],
        ["Send to", LP.addr64(to)],
        ["Reserve after", `${t.reserveMinted + n} of ${t.reserve} used`],
        ["Cost", "Free (network fee only)"],
      ], callOf("reserve_mint", [LP.addr64(to), LP.toHex(n)]), {
        note: "Public: the collection page shows how much of the reserve is used.",
        okText: "Mint from reserve",
      });
    });
    $("freezeBtn").addEventListener("click", () => {
      if (val("freezeInput") !== "FREEZE") return fail("metaStatus", "Type FREEZE to confirm.");
      act("metaStatus", "Freeze metadata forever?", [["Metadata folder", st.baseUri]], callOf("freeze_metadata"),
        { danger: true, note: "Irreversible. Nobody, including you, can change token metadata afterwards.", okText: "Freeze forever" });
    });

    $("profileBtn").addEventListener("click", () => {
      const profile = { name: st.name };
      const add = (k, v) => { if (v) profile[k] = v; };
      const image = val("pImage");
      const bannerUrl = val("pBanner");
      const website = val("pWebsite");
      const x = val("pX");
      const discord = val("pDiscord");
      if (image && !LP.httpCandidates(image, true).length) return fail("profileStatus", "Image: use an ipfs:// or https:// link.");
      if (bannerUrl && !LP.httpCandidates(bannerUrl, true).length) return fail("profileStatus", "Banner: use an ipfs:// or https:// link.");
      if (website && !LP.safeUrl(website)) return fail("profileStatus", "Website: use a full https:// link.");
      if (x && !/^@?[A-Za-z0-9_]{1,30}$/.test(x) && !LP.safeUrl(x)) return fail("profileStatus", "X: use @handle or an https:// link.");
      if (discord && !LP.safeUrl(discord)) return fail("profileStatus", "Discord: use a full https:// link.");
      add("description", val("pDesc"));
      add("image", image);
      add("banner_image", bannerUrl);
      add("external_link", website);
      add("x", x);
      add("discord", discord);
      const uri = LP.jsonDataUri(profile);
      if (LP.utf8Len(uri) > LP.LIMITS.maxContractUri) return fail("profileStatus", "Too long to store on-chain. Shorten the description.");
      act("profileStatus", "Save the collection profile?", [["Description", (profile.description || "—").slice(0, 80)], ["Image", image || "—"]], callOf("set_contract_uri", LP.encodeByteArray(uri)));
    });
  }

  async function initManage() {
    $("manageView").hidden = false;
    let v;
    try { v = await LP.verifyCollection(address); } catch (_) { banner("warn", "Network unreachable", "Please reload in a moment."); return; }
    if (!v.ok) {
      $("manageView").hidden = true;
      banner("danger", "Not a collection of this launchpad", "This address was not created by the launchpad factory.");
      return;
    }
    st.entry = v.entry;
    bindActions();
    LP.onWallet(() => { if (st.info) renderOverview(); });
    await reload();
  }

  function init() {
    LP.initChrome();
    if (address) { initManage(); return; }
    $("openBtn").addEventListener("click", () => {
      const a = val("openAddr");
      if (LP.isAddress(a)) location.href = "manage.html?c=" + LP.addr64(a);
      else LP.toast("Not a valid address.", "err");
    });
    LP.onWallet(() => { if (st.loadedFor !== LP.wallet.account) { st.loadedFor = LP.wallet.account; renderList(); } });
    renderList();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
