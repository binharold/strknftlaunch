/* Mint receipt: the card shown right after a successful mint, with one-tap sharing to
 * X and Telegram, a copyable link and a PNG version of the card for stories / chats.
 * Everything is built with el() / textContent and drawn on a canvas: no innerHTML. */
(() => {
  "use strict";
  const LP = window.LP;
  const { el } = LP;

  // ------------------------------------------------------------------
  // Share links
  // ------------------------------------------------------------------
  /** "@handle" from config links.twitter (https://x.com/handle), else "". */
  function xHandle() {
    const u = LP.safeUrl(LP.C.links && LP.C.links.twitter);
    const m = u && /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/.exec(u);
    return m ? "@" + m[1] : "";
  }

  function idsLabel(ids, qty) {
    if (!ids.length) return `${qty} NFT${qty === 1 ? "" : "s"}`;
    const shown = ids.slice(0, 3).map((n) => "#" + n).join(", ");
    return ids.length > 3 ? `${shown} +${ids.length - 3}` : shown;
  }

  function shareText(r) {
    return `Just minted ${LP.clip(r.name, 64)} ${idsLabel(r.ids, r.qty)} on ${xHandle() || LP.platformName} ✦ Starknet`;
  }

  /** The page this receipt points to: the collection, opened on the first minted token. */
  function shareUrl(r) {
    return new URL(`collection.html?c=${r.address}${r.ids.length ? "&t=" + r.ids[0] : ""}`, location.href).href;
  }

  const enc = encodeURIComponent;
  const xIntent = (text, url) => `https://twitter.com/intent/tweet?text=${enc(text)}&url=${enc(url)}`;
  const tgIntent = (text, url) => `https://t.me/share/url?url=${enc(url)}&text=${enc(text)}`;

  // ------------------------------------------------------------------
  // Image: token metadata first (revealed art or the placeholder), then the collection image
  // ------------------------------------------------------------------
  async function tokenImages(r) {
    if (!r.ids.length) return [];
    try {
      const res = await LP.call(r.address, LP.SEL.token_uri, [LP.toHex(r.ids[0]), "0x0"]);
      const uri = LP.decodeByteArray(res) || "";
      const m = uri ? LP.parseTokenMeta(await LP.fetchJson(uri)) : null;
      return m ? m.images : [];
    } catch (_) {
      return [];
    }
  }

  /** Loads the first candidate that allows CORS, so the canvas stays exportable. */
  function corsImage(candidates) {
    const list = (candidates || []).filter((u) => /^https:\/\//.test(u) || /^data:image\//.test(u));
    return new Promise((resolve) => {
      const next = () => {
        const src = list.shift();
        if (!src) return resolve(null);
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.referrerPolicy = "no-referrer";
        const t = setTimeout(() => { img.onload = img.onerror = null; next(); }, 6000);
        img.onload = () => { clearTimeout(t); resolve(img); };
        img.onerror = () => { clearTimeout(t); next(); };
        img.src = src;
      };
      next();
    });
  }

  // ------------------------------------------------------------------
  // PNG card (1080 x 1350, the 4:5 format feeds and chats show uncropped)
  // ------------------------------------------------------------------
  const INK = "#111427", INK2 = "#464b5e", INK3 = "#646a7e", LINE = "#e4e1d9", PAPER = "#f7f6f3", NAVY = "#0c0c4f";

  function fontFamily(varName, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return v || fallback;
  }

  function fitText(ctx, text, maxWidth) {
    let t = String(text);
    if (ctx.measureText(t).width <= maxWidth) return t;
    while (t.length > 1 && ctx.measureText(t + "…").width > maxWidth) t = t.slice(0, -1);
    return t + "…";
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
  }

  function drawCover(ctx, img, x, y, w, h) {
    const iw = img.naturalWidth || w, ih = img.naturalHeight || h;
    const s = Math.max(w / iw, h / ih);
    const sw = w / s, sh = h / s;
    ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
  }

  function dashed(ctx, x1, x2, y) {
    ctx.save();
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 3;
    ctx.setLineDash([12, 10]);
    ctx.beginPath();
    ctx.moveTo(x1, y);
    ctx.lineTo(x2, y);
    ctx.stroke();
    ctx.restore();
  }

  async function drawCard(r, img) {
    const W = 1080, H = 1350;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d");
    const serif = fontFamily("--serif", "Georgia, serif");
    const sans = fontFamily("--sans", "system-ui, sans-serif");
    const mono = fontFamily("--mono", "monospace");
    try { await document.fonts.ready; } catch (_) {}

    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);
    // Card
    ctx.save();
    ctx.shadowColor = "rgba(17,20,39,0.12)";
    ctx.shadowBlur = 40;
    ctx.shadowOffsetY = 12;
    roundRect(ctx, 60, 56, W - 120, H - 112, 36);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.restore();
    roundRect(ctx, 60, 56, W - 120, H - 112, 36);
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Head
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = INK3;
    ctx.font = `600 26px ${sans}`;
    ctx.textAlign = "left";
    ctx.fillText("MINT RECEIPT", 120, 140);
    ctx.textAlign = "right";
    ctx.fillStyle = NAVY;
    ctx.font = `500 34px ${serif}`;
    ctx.fillText(fitText(ctx, LP.platformName, 420), W - 120, 140);

    // Art
    const S = 700, ax = (W - S) / 2, ay = 180;
    ctx.save();
    roundRect(ctx, ax, ay, S, S, 24);
    ctx.clip();
    if (img) {
      drawCover(ctx, img, ax, ay, S, S);
    } else {
      const g = ctx.createLinearGradient(ax, ay, ax + S, ay + S);
      g.addColorStop(0, "#c9cff7");
      g.addColorStop(0.55, "#6f7bd8");
      g.addColorStop(1, "#1b1d6e");
      ctx.fillStyle = g;
      ctx.fillRect(ax, ay, S, S);
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.textAlign = "center";
      ctx.font = `400 160px ${serif}`;
      ctx.fillText((String(r.name).trim().slice(0, 2) || "?").toUpperCase(), W / 2, ay + S / 2 + 56);
    }
    ctx.restore();
    roundRect(ctx, ax, ay, S, S, 24);
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Title + ids
    ctx.textAlign = "left";
    ctx.fillStyle = INK;
    ctx.font = `400 60px ${serif}`;
    ctx.fillText(fitText(ctx, r.name, W - 240), 120, 958);
    ctx.fillStyle = INK2;
    ctx.font = `500 32px ${mono}`;
    ctx.fillText(fitText(ctx, idsLabel(r.ids, r.qty), W - 240), 120, 1008);

    dashed(ctx, 120, W - 120, 1050);

    // Lines
    const line = (label, value, y) => {
      ctx.textAlign = "left";
      ctx.fillStyle = INK3;
      ctx.font = `500 28px ${sans}`;
      ctx.fillText(label, 120, y);
      ctx.textAlign = "right";
      ctx.fillStyle = INK;
      ctx.font = `500 28px ${mono}`;
      ctx.fillText(fitText(ctx, value, 560), W - 120, y);
    };
    line("Paid", LP.fmtToken(r.total) + (r.sponsored ? " · no gas fee" : ""), 1104);
    line("Minted by", LP.short(r.account), 1150);
    line("Date", LP.fmtDate(Math.floor(r.at / 1000)), 1196);

    dashed(ctx, 120, W - 120, 1232);
    ctx.textAlign = "left";
    ctx.fillStyle = INK3;
    ctx.font = `500 24px ${mono}`;
    ctx.fillText("tx " + LP.short(r.hash), 120, 1272);
    ctx.textAlign = "right";
    ctx.font = `600 24px ${sans}`;
    ctx.fillText("STARKNET", W - 120, 1272);

    return new Promise((resolve) => {
      try { c.toBlob((b) => resolve(b), "image/png"); } catch (_) { resolve(null); }
    });
  }

  function fileName(r) {
    const base = String(r.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "mint";
    return `${base}-${r.ids.length ? r.ids[0] : "receipt"}.png`;
  }

  // ------------------------------------------------------------------
  // Dialog
  // ------------------------------------------------------------------
  let current = null;

  /**
   * r: { address, name, ids: string[], qty, total: bigint, fee: bigint, hash, account,
   *      at: ms timestamp, images: fallback image candidates (collection image),
   *      sponsored: true when the platform paid the network fee }
   */
  async function open(r) {
    close();
    const url = shareUrl(r);
    const text = shareText(r);

    const img = el("img", { alt: "", id: "rcptImg" });
    const media = el("div", { className: "media receipt-media" }, img);
    LP.monogram(media, r.name, r.address);

    const tx = el("a", { href: LP.explorerTx(r.hash), target: "_blank", rel: "noopener noreferrer", text: LP.short(r.hash) + " ↗" });
    const rows = [
      ["Paid", LP.fmtToken(r.total)],
      ["To the creator", LP.fmtToken(r.total - r.fee)],
      ["Platform fee", LP.fmtToken(r.fee)],
      ...(r.sponsored ? [["Network fee", "Free · paid by " + LP.platformName, "gas-free"]] : []),
      ["Minted by", LP.short(r.account)],
      ["Date", LP.fmtDate(Math.floor(r.at / 1000))],
      ["Transaction", tx],
    ];
    const lines = el("dl", { className: "receipt-lines" },
      ...rows.flatMap(([k, v, cls]) => [el("dt", { text: k }), v instanceof Node ? el("dd", null, v) : el("dd", { text: v, className: cls || "" })]));

    const closeBtn = el("button", { type: "button", className: "dialog-x", "aria-label": "Close", text: "×", id: "rcptClose" });
    const card = el("div", { className: "receipt" },
      el("div", { className: "receipt-head" },
        el("span", { className: "eyebrow", text: "Mint receipt" }),
        closeBtn),
      media,
      el("h3", { id: "rcptTitle", text: r.name }),
      el("p", { className: "receipt-ids", id: "rcptIds", text: idsLabel(r.ids, r.qty) }),
      lines,
      el("div", { className: "receipt-foot" }, el("span", { text: LP.platformName }), el("span", { text: "Starknet" })));

    const xBtn = el("a", { className: "btn btn-share btn-x", id: "rcptX", href: xIntent(text, url), target: "_blank", rel: "noopener noreferrer", text: "Share on X" });
    const tgBtn = el("a", { className: "btn btn-share btn-tg", id: "rcptTg", href: tgIntent(text, url), target: "_blank", rel: "noopener noreferrer", text: "Share on Telegram" });
    const copyBtn = el("button", { type: "button", className: "btn btn-ghost", id: "rcptCopy", text: "Copy link" });
    const pngBtn = el("button", { type: "button", className: "btn btn-ghost", id: "rcptPng", text: "Save image" });
    const status = el("p", { className: "status small", id: "rcptStatus", role: "status" });
    const share = el("div", { className: "receipt-share" }, xBtn, tgBtn, copyBtn, pngBtn, status);

    const d = el("dialog", { className: "dialog receipt-dialog", id: "receiptDialog", "aria-labelledby": "rcptTitle" }, card, share);
    current = d;
    const done = () => { if (current === d) current = null; d.remove(); };
    closeBtn.addEventListener("click", () => d.close());
    d.addEventListener("close", done);
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });

    copyBtn.addEventListener("click", async () => {
      if (await LP.copyText(url)) LP.setStatus(status, "Link copied.", "ok");
      else LP.setStatus(status, "Could not copy. Long-press the X or Telegram button instead.", "err");
    });

    let blob = null;
    let artImg = null;
    const getBlob = async () => {
      if (!blob) blob = await drawCard(r, artImg);
      return blob;
    };
    pngBtn.addEventListener("click", async () => {
      pngBtn.disabled = true;
      pngBtn.classList.add("busy");
      try {
        const b = await getBlob();
        if (!b) throw new Error("no image");
        const file = typeof File === "function" ? new File([b], fileName(r), { type: "image/png" }) : null;
        // Phones: the system share sheet (Telegram, X, WhatsApp, stories…). Desktop: a download.
        if (file && navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia("(pointer: coarse)").matches) {
          try { await navigator.share({ files: [file], text, url }); } catch (_) {}
        } else {
          const href = URL.createObjectURL(b);
          const a = el("a", { href, download: fileName(r) });
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(href), 10000);
          LP.setStatus(status, "Image saved.", "ok");
        }
      } catch (_) {
        LP.setStatus(status, "The image could not be created in this browser.", "err");
      } finally {
        pngBtn.disabled = false;
        pngBtn.classList.remove("busy");
      }
    });

    document.body.append(d);
    d.showModal();

    const images = (await tokenImages(r)).concat(r.images || []);
    if (current !== d) return;
    if (images.length) LP.setImage(img, images.slice());
    else media.classList.add("broken");
    artImg = await corsImage(images);
  }

  function close() {
    if (current && current.open) current.close();
    if (current) { current.remove(); current = null; }
  }

  window.LPReceipt = Object.freeze({ open, close, shareText, shareUrl, xIntent, tgIntent });
})();
