/* Mint receipt: the dialog shown right after a successful mint, with one-tap sharing to
 * X and Telegram, a copyable link and a PNG version of the card for stories and chats.
 * Everything is built with el() / textContent and drawn on a canvas: no innerHTML. */
(() => {
  "use strict";
  const LP = window.LP;
  const { el } = LP;

  /** "@handle" from config links.twitter (https://x.com/handle), else the platform name. */
  function brandHandle() {
    const u = LP.safeUrl(LP.C.links && LP.C.links.twitter);
    const m = u && /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/.exec(u);
    return m ? "@" + m[1] : LP.platformName;
  }

  function idsLabel(ids, qty) {
    if (!ids.length) return `${qty} NFT${qty === 1 ? "" : "s"}`;
    const shown = ids.slice(0, 3).map((n) => "#" + n).join(", ");
    return ids.length > 3 ? `${shown} +${ids.length - 3}` : shown;
  }

  const shareText = (r) => `Just minted ${LP.clip(r.name, 64)} ${idsLabel(r.ids, r.qty)} on ${brandHandle()}, live on Starknet`;

  /** The collection page, opened on the first minted token. */
  function shareUrl(r) {
    const u = new URL(location.href);
    u.hash = "";
    u.search = "";
    u.searchParams.set("c", r.address);
    if (r.ids.length) u.searchParams.set("token", r.ids[0]);
    return u.href;
  }

  /** Token artwork first (revealed art or the placeholder), then the collection image. */
  async function artCandidates(r) {
    let own = [];
    if (r.ids.length) {
      try {
        const uri = LP.decodeByteArray(await LP.call(r.address, LP.SEL.token_uri, [LP.toHex(r.ids[0]), "0x0"])) || "";
        const m = uri ? LP.parseTokenMeta(await LP.fetchJson(uri)) : null;
        if (m) own = m.images;
      } catch (_) {}
    }
    return own.concat(r.images || []);
  }

  // ------------------------------------------------------------------
  // PNG card (1080 x 1350, the 4:5 format feeds and chats show uncropped)
  // ------------------------------------------------------------------
  const DISPLAY = '"Space Grotesk", ui-sans-serif, system-ui, sans-serif';
  const MONO = '"JetBrains Mono", ui-monospace, monospace';
  const INK = "#f2f3f8", INK2 = "#a2a7ba", LINE = "rgba(222, 228, 255, 0.16)", STARK = "#ec796b", OK = "#4ade9a";

  function fitText(ctx, text, maxWidth) {
    const chars = Array.from(String(text));
    if (ctx.measureText(chars.join("")).width <= maxWidth) return chars.join("");
    while (chars.length > 1 && ctx.measureText(chars.join("") + "…").width > maxWidth) chars.pop();
    return chars.join("") + "…";
  }

  async function drawCard(r, img) {
    const W = 1080, H = 1350, L = 110, R = W - 110;
    const c = el("canvas", { width: W, height: H });
    const ctx = c.getContext("2d");
    try {
      await Promise.all([document.fonts.load(`600 58px ${DISPLAY}`), document.fonts.load(`500 28px ${MONO}`)]);
    } catch (_) {}
    const put = (text, x, y, font, color, align = "left", max = R - L) => {
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(fitText(ctx, text, max), x, y);
    };
    const dashed = (y) => {
      ctx.save();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 9]);
      ctx.beginPath();
      ctx.moveTo(L, y);
      ctx.lineTo(R, y);
      ctx.stroke();
      ctx.restore();
    };

    ctx.fillStyle = "#05060b";
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W / 2, 480, 60, W / 2, 480, 760);
    glow.addColorStop(0, "rgba(143, 213, 255, 0.14)");
    glow.addColorStop(1, "rgba(143, 213, 255, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "rgba(10, 12, 20, 0.9)";
    ctx.fillRect(50, 50, W - 100, H - 100);
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 2;
    ctx.strokeRect(50, 50, W - 100, H - 100);
    r.draw.brackets(ctx, 50, 50, W - 100, H - 100, 44, STARK, 4);

    r.draw.emblem(ctx, L, 88, 56);
    put(LP.platformName, L + 72, 127, `600 32px ${DISPLAY}`, INK, "left", 420);
    put("MINT RECEIPT", R, 126, `500 24px ${MONO}`, OK, "right", 300);

    const S = 700, ax = (W - S) / 2, ay = 176;
    if (img) {
      const s = Math.max(S / img.naturalWidth, S / img.naturalHeight);
      const sw = S / s, sh = S / s;
      ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, ax, ay, S, S);
    } else {
      r.draw.monogram(ctx, ax, ay, S, r.name, r.address);
    }
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 2;
    ctx.strokeRect(ax, ay, S, S);

    put(r.name, L, 956, `600 58px ${DISPLAY}`, INK);
    put(idsLabel(r.ids, r.qty), L, 1006, `500 32px ${MONO}`, STARK);
    dashed(1040);
    const line = (label, value, y) => {
      put(label, L, y, `500 26px ${MONO}`, INK2, "left", 300);
      put(value, R, y, `500 28px ${MONO}`, INK, "right", 540);
    };
    line("Paid", LP.fmtToken(r.total), 1092);
    line("Minted by", LP.short(r.account), 1138);
    line("Date", LP.fmtDate(Math.floor(r.at / 1000)), 1184);
    dashed(1214);
    put("tx " + LP.short(r.hash), L, 1262, `500 24px ${MONO}`, INK2, "left", 420);
    put("STARKNET", R, 1262, `500 24px ${MONO}`, INK2, "right", 300);

    return new Promise((resolve) => {
      try { c.toBlob(resolve, "image/png"); } catch (_) { resolve(null); }
    });
  }

  function fileName(r) {
    const base = String(r.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "mint";
    return `${base}-${r.ids.length ? r.ids[0] : "receipt"}.png`;
  }

  function download(blob, name) {
    const href = URL.createObjectURL(blob);
    const a = el("a", { href, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  }

  // ------------------------------------------------------------------
  // Dialog
  // ------------------------------------------------------------------
  let current = null;

  /**
   * r: { address, name, ids: string[], qty, total: bigint, fee: bigint, hash, account, at: ms,
   *      images: fallback candidates, loadImage(candidates), draw: { emblem, brackets, monogram } }
   */
  function open(r) {
    if (current) current.close();
    const url = shareUrl(r);
    const text = shareText(r);
    const q = encodeURIComponent;

    const img = el("img", { alt: "", id: "rcptImg" });
    const media = el("div", { className: "media receipt-media" }, img);
    LP.monogram(media, r.name, r.address);
    const tx = el("a", { href: LP.explorerTx(r.hash), target: "_blank", rel: "noopener noreferrer", text: LP.short(r.hash) + " ↗" });
    const rows = [
      ["Paid", LP.fmtToken(r.total)],
      ["To the creator", LP.fmtToken(r.total - r.fee)],
      ["Platform fee", LP.fmtToken(r.fee)],
      ["Minted by", LP.short(r.account)],
      ["Date", LP.fmtDate(Math.floor(r.at / 1000))],
      ["Transaction", tx],
    ];

    const closeBtn = el("button", { type: "button", className: "dialog-x", "aria-label": "Close", text: "×", id: "rcptClose" });
    const link = (id, cls, label, href) => el("a", { className: "btn " + cls, id, href, target: "_blank", rel: "noopener noreferrer", text: label });
    const copyBtn = el("button", { type: "button", className: "btn btn-ghost", id: "rcptCopy", text: "Copy link" });
    const pngBtn = el("button", { type: "button", className: "btn btn-ghost", id: "rcptPng", text: "Save image" });
    const status = el("p", { className: "status small", id: "rcptStatus", role: "status" });

    const d = el("dialog", { className: "dialog receipt-dialog", id: "receiptDialog", "aria-labelledby": "rcptTitle" },
      el("div", { className: "receipt" },
        el("div", { className: "receipt-head" }, el("span", { className: "receipt-label", text: "Mint receipt" }), closeBtn),
        media,
        el("h3", { id: "rcptTitle", text: r.name }),
        el("p", { className: "receipt-ids", id: "rcptIds", text: idsLabel(r.ids, r.qty) }),
        el("dl", { className: "receipt-lines" },
          ...rows.flatMap(([k, v]) => [el("dt", { text: k }), v instanceof Node ? el("dd", null, v) : el("dd", { text: v })]))),
      el("div", { className: "receipt-share" },
        link("rcptX", "btn-primary", "Share on X", `https://x.com/intent/tweet?text=${q(text)}&url=${q(url)}`),
        link("rcptTg", "btn-ghost", "Telegram", `https://t.me/share/url?url=${q(url)}&text=${q(text)}`),
        copyBtn, pngBtn, status));
    current = d;
    closeBtn.addEventListener("click", () => d.close());
    d.addEventListener("close", () => { if (current === d) current = null; d.remove(); });
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });

    copyBtn.addEventListener("click", async () => {
      const ok = await LP.copyText(url);
      LP.setStatus(status, ok ? "Link copied." : "Could not copy the link.", ok ? "ok" : "err");
    });

    // The PNG is drawn as soon as the art is ready, so a tap can share it at once.
    const png = artCandidates(r).then(async (images) => {
      LP.setImage(img, images.slice());
      return drawCard(r, await r.loadImage(images));
    });
    png.catch(() => {});

    pngBtn.addEventListener("click", async () => {
      pngBtn.disabled = true;
      LP.setStatus(status, "Preparing the image…");
      try {
        // A slow gateway must not block the button: fall back to the card without the art.
        const blob = await Promise.race([png, LP.sleep(8000).then(() => null)]) || await drawCard(r, null);
        if (!blob) throw new Error("no image");
        const file = new File([blob], fileName(r), { type: "image/png" });
        let shared = false;
        if (matchMedia("(pointer: coarse)").matches && navigator.canShare && navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({ files: [file], text, url });
            shared = true;
          } catch (e) {
            shared = Boolean(e) && e.name === "AbortError"; // closed by the user; anything else: download
          }
        }
        if (!shared) download(blob, fileName(r));
        LP.setStatus(status, shared ? "" : "Image saved.", shared ? "" : "ok");
      } catch (_) {
        LP.setStatus(status, "The image could not be created in this browser.", "err");
      } finally {
        pngBtn.disabled = false;
      }
    });

    document.body.append(d);
    d.showModal();
  }

  window.LPReceipt = Object.freeze({ open });
})();
