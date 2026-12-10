/* Platform admin: fee for new collections, treasury, pause new launches, verify / remove.
 * Deliberately NOT offered: factory ownership transfer / renounce. */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const PAGE = 50;
  // f: the registry being administered (v2 and the legacy v1 factory can both be live).
  const st = { f: LP.factory, platform: null, next: -1, rows: [], loading: false, gen: 0 };
  const val = (id) => String($(id).value || "").trim();

  function banner(kind, title, text) {
    $("banners").replaceChildren(el("div", { className: "banner banner-" + kind },
      el("span", { className: "icon", text: kind === "info" ? "i" : "!" }), el("div", null, el("b", { text: title }), el("p", { text }))));
  }

  const isOwner = () => !!(LP.wallet.account && st.platform && LP.sameAddr(LP.wallet.account, st.platform.owner));
  const fail = (id, text) => LP.setStatus($(id), text, "err");

  async function act(statusId, title, rows, entry_point, calldata, opts, target = st.f) {
    if (!isOwner()) return fail(statusId, "Only the platform owner can do this.");
    if (!(await LP.confirmDialog(title, [["Factory", `${LP.factoryVersion(target) === 2 ? "v2" : "v1"} · ${LP.short(target)}`], ...rows], opts))) return false;
    const r = await LP.runTx([{ contract_address: target, entry_point, calldata }], $(statusId));
    if (r) await loadPlatform();
    return !!r;
  }

  // ------------------------------------------------------------------
  // Overview + settings
  // ------------------------------------------------------------------
  async function loadPlatform() {
    try {
      st.platform = await LP.loadPlatform(st.f);
    } catch (_) {
      banner("warn", "Network unreachable", "Starknet could not be reached. Please reload in a moment.");
      return;
    }
    const p = st.platform;
    const rows = [
      ["Factory", el("span", { className: "addr-cell" }, el("span", { text: st.f }), LP.copyButton(st.f))],
      ["Owner", el("span", { className: "addr-cell" }, el("span", { text: p.owner }), LP.copyButton(p.owner))],
      ["Treasury", el("span", { className: "addr-cell" }, el("span", { text: p.treasury }), LP.copyButton(p.treasury))],
      ["Fee (new collections)", LP.fmtBps(p.feeBps)],
      ["Maximum fee", LP.fmtBps(p.maxFeeBps)],
      ["Payment token", el("span", { className: "mono", text: p.token + (LP.sameAddr(p.token, LP.paymentToken) ? " (STRK ✓)" : " (does not match config!)") })],
      ["Collection class", el("span", { className: "mono", text: p.classHash })],
      ["Collections", String(p.count)],
      ["New launches", p.paused ? "Paused" : "Allowed"],
    ];
    $("overview").replaceChildren(...rows.flatMap(([k, v]) => [el("dt", { text: k }), v instanceof Node ? el("dd", null, v) : el("dd", { text: v })]));
    $("feeInput").value = String(p.feeBps / 100);
    $("treasuryInput").value = p.treasury;
    $("pausedState").textContent = p.paused ? "Paused" : "Allowed";
    $("pauseBtn").hidden = p.paused;
    $("resumeBtn").hidden = !p.paused;
    renderAccess();
  }

  function renderAccess() {
    const owner = isOwner();
    document.querySelectorAll("main .panel button, main .panel input").forEach((n) => {
      if (n.id === "lookupBtn" || n.id === "lookupInput" || n.id === "moreBtn") return;
      n.disabled = !owner;
    });
    if (!st.platform) return;
    if (!LP.wallet.account) banner("info", "Read-only", "Connect the platform owner wallet to make changes.");
    else if (!owner) banner("warn", "Read-only", `This wallet is not the platform owner (${LP.short(st.platform.owner)}).`);
    else $("banners").replaceChildren();
  }

  function bindSettings() {
    $("feeBtn").addEventListener("click", () => {
      const v = val("feeInput");
      if (!/^\d{1,2}(\.\d{1,2})?$/.test(v)) return fail("feeStatus", "Enter a percentage from 0 to 10.");
      const bps = Math.round(Number(v) * 100);
      if (bps > LP.LIMITS.maxPlatformFeeBps) return fail("feeStatus", "The fee can never exceed 10%.");
      act("feeStatus", "Change the platform fee?", [["Current", LP.fmtBps(st.platform.feeBps)], ["New (for new collections)", LP.fmtBps(bps)]],
        "set_platform_fee_bps", [LP.toHex(bps)], { note: "Existing collections are not affected." });
    });
    $("treasuryBtn").addEventListener("click", () => {
      const a = val("treasuryInput");
      if (!LP.isAddress(a)) return fail("treasuryStatus", "Not a valid Starknet address.");
      if (LP.sameAddr(a, LP.paymentToken) || LP.factories.some((f) => LP.sameAddr(a, f))) return fail("treasuryStatus", "This address cannot receive fees.");
      act("treasuryStatus", "Change the platform treasury?", [["New treasury", LP.addr64(a)]], "set_platform_treasury", [LP.addr64(a)],
        { note: "All future platform fees go to this address. Double-check it." });
    });
    $("pauseBtn").addEventListener("click", () => act("pauseStatus", "Pause new launches?", [["Effect", "Nobody can launch a new collection until you allow it again"]], "set_creation_paused", ["0x1"], { danger: true, okText: "Pause" }));
    $("resumeBtn").addEventListener("click", () => act("pauseStatus", "Allow new launches?", [["Effect", "Anyone can launch again"]], "set_creation_paused", ["0x0"]));
    $("lookupBtn").addEventListener("click", lookup);
  }

  // ------------------------------------------------------------------
  // Verify / remove
  // ------------------------------------------------------------------
  function flagButtons(entry, name, statusId, after) {
    const verify = el("button", { type: "button", className: "btn btn-sm " + (entry.verified ? "btn-ghost" : "btn-primary"), text: entry.verified ? "Unverify" : "Verify" });
    const hide = el("button", { type: "button", className: "btn btn-sm " + (entry.hidden ? "btn-ghost" : "btn-danger"), text: entry.hidden ? "Restore" : "Remove" });
    verify.addEventListener("click", async () => {
      const next = !entry.verified;
      const ok = await act(statusId, next ? "Verify this collection?" : "Remove the verified badge?", [["Collection", name], ["Address", entry.collection]],
        "set_verified", [entry.collection, next ? "0x1" : "0x0"],
        next ? { note: "Only verify after confirming the creator's identity on their official channels." } : {}, entry.factory || st.f);
      if (ok) { entry.verified = next; after(); }
    });
    hide.addEventListener("click", async () => {
      const next = !entry.hidden;
      const ok = await act(statusId, next ? "Remove from the site?" : "Restore on the site?", [["Collection", name], ["Address", entry.collection]],
        "set_hidden", [entry.collection, next ? "0x1" : "0x0"],
        next ? { danger: true, note: "The collection disappears from lists and minting through this site is disabled.", okText: "Remove" } : {}, entry.factory || st.f);
      if (ok) { entry.hidden = next; after(); }
    });
    const owner = isOwner();
    verify.disabled = !owner;
    hide.disabled = !owner;
    return el("div", { className: "row-wrap" }, verify, hide);
  }

  async function lookup() {
    const a = val("lookupInput");
    const box = $("lookupResult");
    if (!LP.isAddress(a)) { box.replaceChildren(); return fail("lookupStatus", "Not a valid address."); }
    LP.setStatus($("lookupStatus"), "Looking up…");
    try {
      const v = await LP.verifyCollection(LP.addr64(a));
      if (!v.ok) { box.replaceChildren(); return fail("lookupStatus", "Not a collection of this launchpad."); }
      const [d] = await LP.loadCollections([v.entry.collection]);
      const name = d ? d.name : "Collection";
      const draw = () => box.replaceChildren(el("div", { className: "list-item" },
        el("div", { className: "grow" }, el("b", { text: name }), el("a", { className: "mono small", href: "collection.html?c=" + v.entry.collection, text: LP.short(v.entry.collection) })),
        LP.trustChip(v.entry), flagButtons(v.entry, name, "lookupStatus", () => { draw(); renderRows(); })));
      draw();
      LP.setStatus($("lookupStatus"), "");
    } catch (_) {
      fail("lookupStatus", "Starknet could not be reached.");
    }
  }

  // ------------------------------------------------------------------
  // Table
  // ------------------------------------------------------------------
  function renderRows() {
    $("rows").replaceChildren(...st.rows.map((r) => {
      const status = r.info ? LP.statusOf(r.info) : "unknown";
      return el("tr", null,
        el("td", { className: "num", text: String(r.entry.index) }),
        el("td", null, el("a", { href: "collection.html?c=" + r.entry.collection, text: r.name || LP.short(r.entry.collection) })),
        el("td", null, el("a", { className: "mono", href: LP.explorerContract(r.entry.creator), target: "_blank", rel: "noopener noreferrer", text: LP.short(r.entry.creator) })),
        el("td", { className: "num", text: r.info ? `${r.info.minted} / ${r.info.supply}` : "—" }),
        el("td", null, LP.chip(LP.STATUS_LABEL[status], status)),
        el("td", null, LP.trustChip(r.entry)),
        el("td", null, flagButtons(r.entry, r.name, "rowStatus", renderRows)));
    }));
    $("tableMsg").textContent = st.rows.length ? "" : (st.platform && st.platform.count === 0 ? "No collections yet." : "Loading…");
    $("tableMsg").hidden = !!st.rows.length;
    $("moreBtn").hidden = st.next < 0 || st.loading;
  }

  async function loadMore() {
    if (st.loading || st.next < 0) return;
    st.loading = true;
    const gen = st.gen;
    renderRows();
    try {
      const end = st.next;
      const start = Math.max(0, end - PAGE + 1);
      const entries = (await LP.loadEntries(start, end - start + 1, st.f)).reverse();
      const details = await LP.loadCollections(entries.map((e) => e.collection));
      if (gen !== st.gen) return;
      entries.forEach((entry, k) => st.rows.push({ entry, info: details[k] ? details[k].info : null, name: details[k] ? details[k].name : "" }));
      st.next = start - 1;
    } catch (_) {
      fail("rowStatus", "Starknet could not be reached.");
    } finally {
      if (gen === st.gen) st.loading = false;
    }
    renderRows();
  }

  async function init() {
    LP.initChrome();
    if (!LP.factory) { banner("warn", "Not configured", "Set factoryAddress in config.js first (see DEPLOYMENT.md)."); return; }
    bindSettings();
    LP.onWallet(() => { renderAccess(); renderRows(); });
    $("moreBtn").addEventListener("click", loadMore);
    const sel = $("factorySelect");
    if (sel && LP.factories.length > 1) {
      sel.replaceChildren(...LP.factories.map((f) => el("option", { value: f, text: `${LP.factoryVersion(f) === 2 ? "v2 (new launches)" : "v1 (legacy)"} · ${LP.short(f)}` })));
      sel.value = st.f;
      $("factoryPick").hidden = false;
      sel.addEventListener("change", async () => {
        st.f = LP.factories.find((f) => f === sel.value) || LP.factory;
        st.gen++;
        st.rows = [];
        st.next = -1;
        st.loading = false;
        renderRows();
        await openRegistry();
      });
    }
    await openRegistry();
  }

  async function openRegistry() {
    await loadPlatform();
    if (st.platform) { st.next = st.platform.count - 1; await loadMore(); }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
