/* Public creator profile: lists validated, non-hidden STRK collections originally
 * deployed by ?a=<address> (or the connected wallet when ?a= is omitted) using
 * LaunchpadFactory.creator_collection_count and creator_collection_at.
 *
 * Security & trust rules:
 *   - Never innerHTML or inline styles; all untrusted strings go through textContent.
 *   - Every collection returned by creator_collection_at is cross-checked against
 *     is_collection + collection_entry (creator match, not hidden) and LP.tokenOk.
 *   - Distinguishes original creator (immutable factory entry) from current contract owner.
 *   - Never claims off-chain identity, verified creator status, or collection social contacts
 *     at the wallet level. */
(() => {
  "use strict";
  const LP = window.LP;
  const { $, el } = LP;

  const PAGE_SIZE = 24;
  const BATCH_SIZE = 24;
  const MAX_PER_CLICK = 240;

  const st = {
    routeMode: "wallet", // "query" when ?a= is present in URL, else "wallet"
    creator: "",
    invalidQuery: "",
    rawCount: null,
    nextIndex: -1,
    seenAddrs: new Set(),
    rows: [],            // { entry, address, info, name, symbol, contractUri, meta }
    cards: new Map(),    // collectionAddress -> card ref
    filter: "all",
    search: "",
    sort: "newest",
    shown: PAGE_SIZE,
    loading: false,
    error: false,
    avatarSource: "",
    avatarScore: -1,
    bannerSource: "",
    bannerScore: -1,
    captionSource: "",
  };

  let loadGen = 0;
  let shareResetTimer = 0;

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  function isDeterministicErr(err) {
    const code = err && (typeof err.code === "number" ? err.code : err.rpcCode);
    return code === 40 || code === 21;
  }

  function clearBanners() {
    $("banners").replaceChildren();
  }

  function showBanner(kind, title, text) {
    const icon = kind === "ok" ? "✓" : kind === "info" ? "i" : kind === "danger" ? "✕" : "!";
    $("banners").replaceChildren(
      el("div", { className: "banner banner-" + kind, role: kind === "danger" ? "alert" : null },
        el("span", { className: "icon", text: icon }),
        el("div", null, el("b", { text: title }), el("p", { text }))),
    );
  }

  const hasMore = () => st.nextIndex >= 0;

  function matches(row) {
    const status = LP.statusOf(row.info);
    if (st.filter === "live" && status !== "live") return false;
    if (st.filter === "upcoming" && status !== "upcoming") return false;
    if (st.filter === "paused" && status !== "paused") return false;
    if (st.filter === "ended" && status !== "soldout") return false;
    if (st.search) {
      if (LP.isAddress(st.search)) {
        if (!LP.sameAddr(row.address, st.search)) return false;
      } else {
        const q = st.search.toLowerCase();
        if (
          !row.name.toLowerCase().includes(q) &&
          !row.symbol.toLowerCase().includes(q) &&
          !row.address.toLowerCase().includes(q)
        ) {
          return false;
        }
      }
    }
    return true;
  }

  function sortedMatches() {
    const list = st.rows.filter(matches);
    if (st.sort === "oldest") list.sort((a, b) => a.entry.index - b.entry.index);
    else if (st.sort === "newest") list.sort((a, b) => b.entry.index - a.entry.index);
    else if (st.sort === "minted-desc") list.sort((a, b) => (b.info.minted < a.info.minted ? -1 : b.info.minted > a.info.minted ? 1 : b.entry.index - a.entry.index));
    else if (st.sort === "price-asc") list.sort((a, b) => (a.info.price < b.info.price ? -1 : a.info.price > b.info.price ? 1 : b.entry.index - a.entry.index));
    else if (st.sort === "price-desc") list.sort((a, b) => (b.info.price < a.info.price ? -1 : b.info.price > a.info.price ? 1 : b.entry.index - a.entry.index));
    return list;
  }

  function skeletons(n) {
    return Array.from({ length: n }, () =>
      el("div", { className: "c-card skeleton", "aria-hidden": "true" },
        el("div", { className: "media" }),
        el("div", { className: "c-body" })),
    );
  }

  /** Batch starknet_call with per-slot single-call retry on transient RPC errors. */
  async function callBatchWithRetry(reqs) {
    if (!reqs.length) return [];
    const res = await LP.rpcMany("starknet_call", reqs);
    const retries = [];
    for (let i = 0; i < reqs.length; i++) {
      const slot = res[i];
      if (slot && Array.isArray(slot.result)) continue;
      if (slot && isDeterministicErr(slot.error)) continue;
      retries.push(i);
    }
    if (retries.length) {
      let next = 0;
      const worker = async () => {
        while (next < retries.length) {
          const idx = retries[next++];
          const r = reqs[idx].request;
          try {
            res[idx] = { result: await LP.call(r.contract_address, r.entry_point_selector, r.calldata) };
          } catch (e) {
            res[idx] = { error: e };
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, retries.length) }, worker));
    }
    return res;
  }

  // ------------------------------------------------------------------
  // Representative visual (derived strictly from validated collections)
  // ------------------------------------------------------------------
  function visualPriority(row) {
    let score = 0;
    if (LP.sameAddr(row.entry.creator, row.info.owner)) score += 4;
    if (row.entry.verified) score += 2;
    return score;
  }

  function updateRepresentativeVisual() {
    let bestAvatar = null;
    let bestAvatarScore = -1;
    let bestBanner = null;
    let bestBannerScore = -1;

    for (const row of st.rows) {
      if (!row.meta) continue;
      const score = visualPriority(row);
      if (row.meta.images && row.meta.images.length && score > bestAvatarScore) {
        bestAvatar = row;
        bestAvatarScore = score;
      }
      if (row.meta.banner && row.meta.banner.length && score > bestBannerScore) {
        bestBanner = row;
        bestBannerScore = score;
      }
    }

    if (bestAvatar && (bestAvatar.address !== st.avatarSource || bestAvatarScore > st.avatarScore)) {
      st.avatarSource = bestAvatar.address;
      st.avatarScore = bestAvatarScore;
      const avatarMedia = $("creatorAvatar");
      avatarMedia.classList.remove("loaded", "broken");
      LP.setImage($("creatorAvatarImg"), bestAvatar.meta.images);
    }

    if (bestBanner && (bestBanner.address !== st.bannerSource || bestBannerScore > st.bannerScore)) {
      st.bannerSource = bestBanner.address;
      st.bannerScore = bestBannerScore;
      const bannerMedia = $("creatorBanner");
      bannerMedia.classList.remove("empty", "loaded", "broken");
      LP.setImage($("creatorBannerImg"), bestBanner.meta.banner);
    }

    const creditRow = bestBanner || bestAvatar;
    const cap = $("visualCaption");
    if (creditRow) {
      if (st.captionSource !== creditRow.address) {
        st.captionSource = creditRow.address;
        cap.href = "collection.html?c=" + creditRow.address;
        cap.textContent = "Artwork · " + (creditRow.name || LP.short(creditRow.address));
      }
      cap.hidden = false;
    } else {
      cap.hidden = true;
    }
  }

  function hydrateRowMeta(row, gen) {
    if (!row.contractUri) return;
    LP.fetchJson(row.contractUri).then((j) => {
      if (gen !== loadGen) return;
      const m = LP.parseCollectionMeta(j);
      if (!m) return;
      row.meta = m;
      const ref = st.cards.get(row.address);
      if (ref) paintCardMeta(ref, row);
      updateRepresentativeVisual();
    }).catch(() => {});
  }

  // ------------------------------------------------------------------
  // Batched on-chain loading & validation
  // ------------------------------------------------------------------
  async function loadNextBatch(gen) {
    if (st.nextIndex < 0) return false;
    const creator = st.creator;
    const indices = [];
    while (indices.length < BATCH_SIZE && st.nextIndex >= 0) {
      indices.push(st.nextIndex--);
    }
    if (!indices.length) return false;

    const atReqs = indices.map((idx) =>
      LP.callReq(LP.factory, LP.SEL.creator_collection_at, [creator, LP.toHex(idx)]),
    );
    const atRes = await callBatchWithRetry(atReqs);
    if (gen !== loadGen) return false;

    if (atRes.some(r => !r?.result?.length)) {
      throw new Error("creator_collection_at failed");
    }

    const candidateAddrs = [];
    for (const slot of atRes) {
      if (!slot || !Array.isArray(slot.result) || !slot.result.length) continue;
      const raw = LP.toHex(slot.result[0]);
      if (!LP.isAddress(raw)) continue;
      const addr = LP.addr64(raw);
      if (st.seenAddrs.has(addr)) continue;
      st.seenAddrs.add(addr);
      candidateAddrs.push(addr);
    }
    if (!candidateAddrs.length) return true;

    // 1. Validate factory membership
    const isColRes = await callBatchWithRetry(
      candidateAddrs.map((a) => LP.callReq(LP.factory, LP.SEL.is_collection, [a])),
    );
    if (gen !== loadGen) return false;
    if (isColRes.some(r => !r?.result?.length)) {
      throw new Error("is_collection failed");
    }

    const regAddrs = candidateAddrs.filter((_, k) => {
      const slot = isColRes[k];
      return slot && Array.isArray(slot.result) && slot.result.length > 0 && LP.bool(slot.result[0]);
    });
    if (!regAddrs.length) return true;

    // 2. Read & validate collection_entry (creator match + skip hidden)
    const entryRes = await callBatchWithRetry(
      regAddrs.map((a) => LP.callReq(LP.factory, LP.SEL.collection_entry, [a])),
    );
    if (gen !== loadGen) return false;
    if (entryRes.some(r => !r?.result || r.result.length < 7)) {
      throw new Error("collection_entry failed");
    }

    const validEntries = [];
    for (let k = 0; k < regAddrs.length; k++) {
      const slot = entryRes[k];
      if (!slot || !Array.isArray(slot.result) || slot.result.length < 7) continue;
      let entry;
      try { entry = LP.decodeEntryAt(slot.result, 0); } catch (_) { continue; }
      if (!LP.isAddress(entry.collection) || !LP.sameAddr(entry.collection, regAddrs[k])) continue;
      if (!LP.sameAddr(entry.creator, creator)) continue;
      if (entry.hidden) continue;
      validEntries.push(entry);
    }
    if (!validEntries.length) return true;

    // 3. Batch load collection launch_info + strings & enforce official STRK payment token
    const details = await LP.loadCollections(validEntries.map((e) => e.collection));
    if (gen !== loadGen) return false;
    if (details.some(d => !d)) {
      throw new Error("loadCollections failed");
    }

    for (let k = 0; k < validEntries.length; k++) {
      const d = details[k];
      const entry = validEntries[k];
      if (!d || !d.info || !LP.tokenOk(d.info)) continue;
      const row = {
        entry,
        address: entry.collection,
        info: d.info,
        name: d.name || "",
        symbol: d.symbol || "",
        contractUri: d.contractUri || "",
        meta: null,
      };
      st.rows.push(row);
      hydrateRowMeta(row, gen);
    }
    return true;
  }

  async function ensureLoaded(gen = loadGen) {
    if (st.loading || !st.creator || st.rawCount === null) return;
    st.loading = true;
    renderCollections();
    try {
      let scanned = 0;
      while (
        hasMore() &&
        scanned < MAX_PER_CLICK &&
        (st.sort !== "newest" || sortedMatches().length < st.shown)
      ) {
        const prevIdx = st.nextIndex;
        const ok = await loadNextBatch(gen);
        if (gen !== loadGen) return;
        if (!ok) break;
        scanned += Math.max(1, prevIdx - st.nextIndex);
        paintStats();
        renderCollections();
      }
      st.error = false;
      clearBanners();
    } catch (e) {
      if (gen !== loadGen) return;
      console.warn("creator profile read failed", e);
      st.error = true;
      showBanner("warn", "Network unreachable", "Starknet could not be reached. Please try again in a moment.");
    } finally {
      if (gen === loadGen) {
        st.loading = false;
        paintStats();
        renderCollections();
      }
    }
  }

  async function loadProfile(creator) {
    const gen = ++loadGen;
    clearBanners();
    if (!LP.sameAddr(st.creator, creator)) {
      st.search = $("collectionSearch").value = "";
      st.filter = "all";
      st.sort = $("collectionSort").value = "newest";
    }
    st.creator = creator;
    st.invalidQuery = "";
    st.rawCount = null;
    st.nextIndex = -1;
    st.seenAddrs = new Set();
    st.rows = [];
    st.cards = new Map();
    st.shown = PAGE_SIZE;
    st.loading = true;
    st.error = false;
    st.avatarSource = "";
    st.avatarScore = -1;
    st.bannerSource = "";
    st.bannerScore = -1;
    st.captionSource = "";

    $("emptyState").hidden = true;
    $("profileSection").hidden = false;
    $("collectionsSection").hidden = false;

    paintHeader();
    paintWalletContext();
    paintStats();
    renderCollections();

    if (!LP.factory) {
      st.loading = false;
      showBanner("info", "Launchpad not live yet", "The launchpad is not live yet. Configure factoryAddress in site/config.js to read creator profiles from Starknet.");
      paintStats();
      renderCollections();
      return;
    }

    try {
      const res = await LP.call(LP.factory, LP.SEL.creator_collection_count, [creator]);
      if (gen !== loadGen) return;
      if (!res || !res.length) throw new Error("empty count");
      const nBig = BigInt(res[0]);
      if (nBig < 0n) throw new Error("invalid count");
      const rawCount = nBig > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(nBig);
      st.rawCount = rawCount;
      st.nextIndex = rawCount - 1;
      st.loading = false;

      if (rawCount === 0) {
        paintStats();
        renderCollections();
        return;
      }
      await ensureLoaded(gen);
    } catch (e) {
      if (gen !== loadGen) return;
      console.warn("creator count failed", e);
      st.loading = false;
      st.error = true;
      showBanner("warn", "Network unreachable", "Starknet could not be reached. Please try again in a moment.");
      paintStats();
      renderCollections();
    }
  }

  // ------------------------------------------------------------------
  // Rendering: Profile Header, Stats & Cards
  // ------------------------------------------------------------------
  function paintHeader() {
    const addr = st.creator;
    document.title = `Creator ${LP.short(addr)} — ${LP.platformName}`;

    $("creatorTitle").textContent = LP.short(addr);
    $("creatorAddress").textContent = addr;
    $("creatorCopyWrap").replaceChildren(LP.copyButton(addr, "Copy"));
    $("analyticsLink").href = "analytics.html?a=" + addr;
    $("explorerLink").href = LP.explorerContract(addr);

    // Reset representative visual to deterministic monogram until collection metadata resolves
    const banner = $("creatorBanner");
    const bannerImg = $("creatorBannerImg");
    banner.className = "media banner-img creator-banner empty";
    bannerImg.onload = null;
    bannerImg.onerror = null;
    bannerImg.removeAttribute("src");

    const cap = $("visualCaption");
    cap.hidden = true;
    cap.removeAttribute("href");
    cap.textContent = "";

    const avatar = $("creatorAvatar");
    const avatarImg = $("creatorAvatarImg");
    avatar.className = "media avatar creator-avatar";
    avatarImg.onload = null;
    avatarImg.onerror = null;
    avatarImg.removeAttribute("src");
    LP.monogram(avatar, addr.slice(2, 4), addr);
  }

  function paintWalletContext() {
    const acct = LP.wallet.account;
    const isMe = Boolean(acct && st.creator && LP.sameAddr(acct, st.creator));
    $("youChip").hidden = !isMe;
    $("manageAllLink").hidden = !isMe;
    $("myProfileBtn").hidden = !acct || isMe;

    for (const [colAddr, ref] of st.cards.entries()) {
      const row = st.rows.find((r) => r.address === colAddr);
      if (row && ref.manageLink) {
        ref.manageLink.hidden = !(acct && LP.sameAddr(acct, row.info.owner));
      }
    }
  }

  function paintStats() {
    if (st.rawCount === null) {
      for (const id of ["statDrops", "statMinted", "statLive", "statRetained"]) {
        $(id).textContent = st.loading ? "…" : "—";
      }
      $("statDropsSub").textContent = "Validated STRK collections";
      $("statMintedSub").textContent = "Across public drops";
      $("statLiveSub").textContent = "On-chain sale state";
      $("statRetainedSub").textContent = "Creator vs current owner";
      return;
    }

    const more = hasMore() || st.error;
    const suffix = more ? "+" : "";
    const drops = st.rows.length;
    let minted = 0n;
    let supply = 0n;
    let live = 0;
    let upcoming = 0;
    let paused = 0;
    let soldout = 0;
    let retained = 0;

    for (const r of st.rows) {
      minted += r.info.minted;
      supply += r.info.supply;
      const status = LP.statusOf(r.info);
      if (status === "live") live++;
      else if (status === "upcoming") upcoming++;
      else if (status === "paused") paused++;
      else if (status === "soldout") soldout++;
      if (LP.sameAddr(r.entry.creator, r.info.owner)) retained++;
    }

    $("statDrops").textContent = drops.toLocaleString("en-US") + suffix;
    if (more) {
      const scanned = st.rawCount - 1 - st.nextIndex;
      $("statDropsSub").textContent = `Scanned ${scanned.toLocaleString("en-US")} of ${st.rawCount.toLocaleString("en-US")}`;
    } else {
      $("statDropsSub").textContent = drops === 1 ? "1 validated STRK drop" : "Validated STRK collections";
    }

    $("statMinted").textContent = minted.toLocaleString("en-US") + suffix;
    $("statMintedSub").textContent = drops > 0
      ? `of ${supply.toLocaleString("en-US")}${suffix} total supply`
      : "Across public drops";

    $("statLive").textContent = live.toLocaleString("en-US") + suffix;
    const parts = [];
    if (upcoming) parts.push(`${upcoming} upcoming`);
    if (soldout) parts.push(`${soldout} sold out`);
    if (paused) parts.push(`${paused} paused`);
    $("statLiveSub").textContent = parts.length ? parts.join(" · ") : (drops ? "Current sale status" : "No active drops");

    $("statRetained").textContent = drops > 0 ? `${retained} / ${drops}${suffix}` : "0 / 0";
    const transferred = drops - retained;
    $("statRetainedSub").textContent = drops === 0
      ? "Creator vs current owner"
      : (transferred === 0 ? "Creator still owns all" : `${transferred} ownership transferred`);
  }

  function paintCardMeta(ref, row) {
    if (!row.meta) return;
    if (row.meta.description) {
      ref.descEl.textContent = LP.clip(row.meta.description, 180);
      ref.descEl.hidden = false;
    }
    if (row.meta.images && row.meta.images.length) {
      LP.setImage(ref.img, row.meta.images);
    }
  }

  function paintCardTime(ref, row) {
    const status = LP.statusOf(row.info);
    if (ref.lastStatus !== status) {
      ref.lastStatus = status;
      ref.card.dataset.status = status;
      ref.statusChip.className = "chip chip-" + status;
      ref.statusChip.textContent = LP.STATUS_LABEL[status];
      ref.mintLink.className = "btn btn-sm creator-mint-link " + (status === "live" ? "btn-primary" : "btn-ghost");
    }
    if (status === "upcoming") {
      ref.timeEl.textContent = "Starts in " + LP.fmtCountdown(row.info.mintStart - LP.chainNow(row.info));
      ref.timeEl.hidden = false;
    } else {
      ref.timeEl.hidden = true;
    }
  }

  function buildCard(row) {
    const mintHref = "collection.html?c=" + row.address;
    const media = el("a", { className: "media creator-card-media", href: mintHref, "aria-label": (row.name || "Collection") + " mint page" });
    const img = el("img", { alt: "", loading: "lazy", decoding: "async" });
    media.appendChild(img);
    LP.monogram(media, row.name || row.symbol, row.address);

    const titleLink = el("a", { className: "creator-card-link", href: mintHref });
    const symbolEl = el("span", { className: "creator-card-symbol mono" });
    const chips = el("div", { className: "c-chips" });
    const statusChip = el("span", { className: "chip" });
    const roleChip = el("span", { className: "chip creator-role-chip" });
    const descEl = el("p", { className: "c-desc", hidden: true });
    const priceEl = el("b");
    const mintedEl = el("span");
    const fill = el("span");
    const progressBar = el("div", { className: "progress", role: "progressbar", "aria-label": "Minted", "aria-valuemin": "0", "aria-valuemax": "100" }, fill);
    const timeEl = el("span", { className: "countdown small", hidden: true });
    const ownerRow = el("div", { className: "creator-owner-row mono" });
    const mintLink = el("a", { className: "btn btn-sm creator-mint-link btn-ghost", href: mintHref, text: "Open mint page →" });
    const manageLink = el("a", { className: "btn btn-ghost btn-sm creator-manage-link", href: "manage.html?c=" + row.address, text: "Manage", hidden: true });

    const card = el("article", { className: "c-card creator-card", dataset: { collection: row.address } },
      media,
      el("div", { className: "c-body" },
        el("div", { className: "c-title" }, el("h3", null, titleLink), symbolEl),
        chips,
        descEl,
        el("div", { className: "c-meta" }, el("span", null, "Price ", priceEl), mintedEl),
        progressBar,
        timeEl,
        ownerRow,
        el("div", { className: "creator-card-actions" }, mintLink, manageLink)));

    const ref = {
      card, media, img, titleLink, symbolEl, chips, statusChip, roleChip, descEl,
      priceEl, mintedEl, fill, progressBar, timeEl, ownerRow, mintLink, manageLink,
      lastStatus: "",
    };
    paintCard(ref, row);
    return ref;
  }

  function paintCard(ref, row) {
    const i = row.info;
    const ownerSame = LP.sameAddr(row.entry.creator, i.owner);
    ref.card.dataset.ownerSame = String(ownerSame);
    ref.titleLink.textContent = row.name || "Untitled collection";
    ref.symbolEl.textContent = row.symbol || "";
    ref.symbolEl.hidden = !row.symbol;

    ref.roleChip.className = "chip creator-role-chip " + (ownerSame ? "chip-role-owner" : "chip-role-transferred");
    ref.roleChip.textContent = ownerSame ? "Creator & owner" : "Owner transferred";
    ref.chips.replaceChildren(LP.trustChip(row.entry), ref.statusChip, ref.roleChip);

    ref.priceEl.textContent = LP.fmtToken(i.price);
    ref.mintedEl.textContent = `${i.minted.toLocaleString("en-US")} / ${i.supply.toLocaleString("en-US")}`;
    const pct = i.supply > 0n ? Math.min(100, Number((i.minted * 10000n) / i.supply) / 100) : 0;
    ref.fill.style.width = pct + "%";
    ref.progressBar.setAttribute("aria-valuenow", String(Math.round(pct)));

    if (ownerSame) {
      ref.ownerRow.replaceChildren(
        el("span", { text: "Current owner" }),
        el("span", { text: "Same as creator" }),
      );
    } else {
      ref.ownerRow.replaceChildren(
        el("span", { text: "Current owner" }),
        el("a", {
          className: "creator-owner-link",
          href: LP.explorerContract(i.owner),
          target: "_blank",
          rel: "noopener noreferrer",
          text: LP.short(i.owner) + " ↗",
        }),
      );
    }

    const acct = LP.wallet.account;
    ref.manageLink.hidden = !(acct && LP.sameAddr(acct, i.owner));

    paintCardTime(ref, row);
    if (row.meta) paintCardMeta(ref, row);
  }

  function cardFor(row) {
    let ref = st.cards.get(row.address);
    if (!ref) {
      ref = buildCard(row);
      st.cards.set(row.address, ref);
    } else {
      paintCard(ref, row);
    }
    return ref.card;
  }

  function showCollectionsMsg(text, actionNode) {
    const box = $("collectionsMsg");
    if (!text && !actionNode) {
      box.replaceChildren();
      box.hidden = true;
      return;
    }
    box.replaceChildren();
    if (text) box.append(el("p", { text }));
    if (actionNode) box.append(actionNode);
    box.hidden = false;
  }

  function renderCollections() {
    document.querySelectorAll(".tab[data-filter]").forEach((b) => {
      const on = b.dataset.filter === st.filter;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });

    const grid = $("collectionsGrid");
    const toolbar = $("collectionsToolbar");
    const moreBtn = $("moreBtn");
    moreBtn.hidden = true;

    if (!LP.factory) {
      toolbar.hidden = true;
      grid.replaceChildren();
      showCollectionsMsg("The launchpad is not live yet.");
      return;
    }

    if (st.rawCount === null && st.loading) {
      toolbar.hidden = true;
      grid.replaceChildren(...skeletons(4));
      showCollectionsMsg("");
      return;
    }

    if (st.error && !st.rows.length) {
      toolbar.hidden = true;
      grid.replaceChildren();
      showCollectionsMsg(
        "Could not load collections from Starknet right now.",
        el("button", {
          className: "btn btn-ghost btn-sm",
          id: "retryBtn",
          type: "button",
          text: "Try again",
          on: { click: () => { if (st.creator) loadProfile(st.creator); } },
        }),
      );
      return;
    }

    toolbar.hidden = st.rows.length === 0 && !hasMore();

    const matched = sortedMatches();
    const visible = matched.slice(0, st.shown);
    const nodes = visible.map(cardFor);
    if (st.loading && visible.length < st.shown) {
      nodes.push(...skeletons(Math.min(3, st.shown - visible.length)));
    }
    grid.replaceChildren(...nodes);

    if (st.error) {
      showCollectionsMsg("Some collections could not be loaded. Totals are incomplete.",
        el("button", { className: "btn btn-ghost btn-sm", id: "retryBtn", type: "button",
          text: "Try again", on: { click: () => loadProfile(st.creator) } }));
      return;
    }

    if (!visible.length && !st.loading) {
      const isMe = Boolean(LP.wallet.account && st.creator && LP.sameAddr(LP.wallet.account, st.creator));
      if (st.rawCount === 0) {
        showCollectionsMsg(
          isMe
            ? "You have not launched a collection from this wallet yet. Collections transferred to you can be opened by contract address in My collections."
            : "No collections have been launched from this wallet on this launchpad yet.",
          isMe
            ? el("a", { className: "btn btn-primary btn-sm", id: "emptyLaunchLink", href: "create.html", text: "Launch a collection" })
            : null,
        );
      } else if (st.rows.length === 0 && !hasMore()) {
        showCollectionsMsg("No public STRK collections are available to display for this address.");
      } else if (st.search || st.filter !== "all") {
        showCollectionsMsg(hasMore() ? "No match in the collections scanned so far." : "No collection matches this filter.");
      } else {
        showCollectionsMsg("");
      }
    } else {
      showCollectionsMsg("");
    }

    moreBtn.hidden = st.loading || !(matched.length > visible.length || hasMore());
  }

  // ------------------------------------------------------------------
  // Empty / Invalid URL State & Routing
  // ------------------------------------------------------------------
  function showEmptyState(kind, rawInvalid = "") {
    loadGen++;
    st.creator = "";
    st.rawCount = null;
    st.nextIndex = -1;
    st.rows = [];
    st.cards = new Map();
    st.loading = false;
    st.error = false;
    st.invalidQuery = rawInvalid;

    document.title = `Creator profile — ${LP.platformName}`;
    $("profileSection").hidden = true;
    $("collectionsSection").hidden = true;
    $("emptyState").hidden = false;

    const acct = LP.wallet.account;
    $("myProfileBtn").hidden = !acct;
    $("emptyConnectBtn").hidden = Boolean(acct);

    if (kind === "invalid") {
      showBanner("danger", "Invalid wallet address", "The ?a= parameter is not a valid Starknet address. Paste a non-zero 0x… wallet address above.");
      $("emptyTitle").textContent = "Invalid Starknet address";
      $("emptyText").textContent = acct
        ? "Check the address for typos and search again, or open your connected wallet profile."
        : "Check the address for typos and search again, or connect your wallet to view your own creator profile.";
    } else {
      clearBanners();
      if (!LP.factory) {
        showBanner("info", "Launchpad not live yet", "The launchpad is not live yet. Configure factoryAddress in site/config.js to read creator profiles from Starknet.");
      }
      $("emptyTitle").textContent = "Inspect any Starknet creator";
      $("emptyText").textContent = "Enter a Starknet wallet address above to view collections originally deployed from that wallet through the launchpad factory, or connect your wallet to open your own profile.";
    }
  }

  function syncRoute() {
    const raw = LP.getParam("a").trim();
    LP.setStatus($("lookupStatus"), "");
    $("lookupInput").classList.remove("invalid");

    if (raw) {
      st.routeMode = "query";
      if (!LP.isAddress(raw)) {
        $("lookupInput").value = raw;
        showEmptyState("invalid", raw);
        return;
      }
      const normalized = LP.addr64(raw);
      $("lookupInput").value = normalized;
      if (!LP.sameAddr(normalized, st.creator) || $("profileSection").hidden) {
        loadProfile(normalized);
      } else {
        paintWalletContext();
      }
      return;
    }

    st.routeMode = "wallet";
    $("lookupInput").value = "";
    if (LP.wallet.account) {
      if (!LP.sameAddr(LP.wallet.account, st.creator) || $("profileSection").hidden) {
        loadProfile(LP.wallet.account);
      } else {
        paintWalletContext();
      }
    } else {
      showEmptyState("connect");
    }
  }

  function navigateToCreator(addr) {
    const normalized = LP.addr64(addr);
    const nextUrl = "creator.html?a=" + normalized;
    try {
      history.pushState(null, "", nextUrl);
    } catch (_) {
      location.href = nextUrl;
      return;
    }
    syncRoute();
  }

  function tick() {
    let statusFlipped = false;
    for (const row of st.rows) {
      const ref = st.cards.get(row.address);
      if (!ref) continue;
      const before = ref.lastStatus;
      paintCardTime(ref, row);
      if (before && before !== ref.lastStatus) statusFlipped = true;
    }
    if (statusFlipped) {
      paintStats();
      if (st.filter !== "all") renderCollections();
    }
  }

  // ------------------------------------------------------------------
  // Events & Init
  // ------------------------------------------------------------------
  function bindEvents() {
    $("lookupForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const raw = String($("lookupInput").value || "").trim();
      if (!raw) {
        if (LP.wallet.account) {
          $("lookupInput").classList.remove("invalid");
          LP.setStatus($("lookupStatus"), "");
          try { history.pushState(null, "", "creator.html"); } catch (_) {}
          syncRoute();
          return;
        }
        $("lookupInput").classList.add("invalid");
        LP.setStatus($("lookupStatus"), "Enter a Starknet wallet address (0x…) or connect your wallet.", "err");
        return;
      }
      if (!LP.isAddress(raw)) {
        $("lookupInput").classList.add("invalid");
        LP.setStatus($("lookupStatus"), "Not a valid non-zero Starknet wallet address.", "err");
        return;
      }
      $("lookupInput").classList.remove("invalid");
      LP.setStatus($("lookupStatus"), "");
      navigateToCreator(raw);
    });

    $("lookupInput").addEventListener("input", () => {
      $("lookupInput").classList.remove("invalid");
      LP.setStatus($("lookupStatus"), "");
    });

    $("myProfileBtn").addEventListener("click", () => {
      if (!LP.wallet.account) {
        LP.openWalletDialog();
        return;
      }
      try {
        history.pushState(null, "", "creator.html");
      } catch (_) {
        location.href = "creator.html";
        return;
      }
      syncRoute();
    });

    $("emptyConnectBtn").addEventListener("click", () => {
      LP.openWalletDialog();
    });

    $("shareProfileBtn").addEventListener("click", async () => {
      if (!st.creator) return;
      const shareUrl = new URL("creator.html?a=" + st.creator, location.href).href;
      const btn = $("shareProfileBtn");
      if (await LP.copyText(shareUrl)) {
        btn.textContent = "Copied link";
        btn.classList.add("is-copied");
        clearTimeout(shareResetTimer);
        shareResetTimer = setTimeout(() => {
          btn.textContent = "Copy profile link";
          btn.classList.remove("is-copied");
        }, 1600);
        LP.toast("Creator profile link copied.", "ok");
      } else {
        LP.toast("Could not copy to clipboard.", "err");
      }
    });

    document.querySelectorAll(".tab[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        st.filter = btn.dataset.filter;
        st.shown = PAGE_SIZE;
        renderCollections();
        ensureLoaded();
      });
    });

    $("collectionSort").addEventListener("change", (e) => {
      st.sort = e.target.value;
      st.shown = PAGE_SIZE;
      renderCollections();
      ensureLoaded();
    });

    let searchTimer = 0;
    $("collectionSearch").addEventListener("input", (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        st.search = String(e.target.value || "").trim().slice(0, 80);
        st.shown = PAGE_SIZE;
        renderCollections();
        ensureLoaded();
      }, 200);
    });

    $("moreBtn").addEventListener("click", () => {
      st.shown += PAGE_SIZE;
      renderCollections();
      ensureLoaded();
    });

    window.addEventListener("popstate", () => {
      syncRoute();
    });

    LP.onWallet((w) => {
      if (st.routeMode === "wallet") {
        if (w.account) {
          if (!LP.sameAddr(w.account, st.creator) || $("profileSection").hidden) {
            loadProfile(w.account);
          } else {
            paintWalletContext();
          }
        } else {
          showEmptyState("connect");
        }
      } else {
        if (st.creator) {
          paintWalletContext();
          renderCollections();
        } else {
          showEmptyState("invalid", st.invalidQuery);
        }
      }
    });
  }

  function init() {
    LP.initChrome();
    if (!$("lookupForm")) return;
    bindEvents();
    syncRoute();
    setInterval(tick, 1000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
