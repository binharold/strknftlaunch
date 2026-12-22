// Cloudflare Pages Function for /collection.
//
// Link-preview bots (X, Telegram, Discord, ...) do not run JavaScript, so without this
// every shared collection link shows the same generic card. For those bots only, the
// Open Graph / Twitter tags of collection.html are filled in from Starknet.
// Everyone else gets the static page untouched, and so do bots when anything fails.
import "./_lib/config.js";
import "../site/config.js";

const C = globalThis.window.LPCONFIG;
const PREVIEW_BOTS = /twitterbot|facebookexternalhit|facebot|telegrambot|discordbot|slackbot|slack-imgproxy|linkedinbot|whatsapp|redditbot|skypeuripreview|pinterest|mastodon|bluesky|cardyb|iframely|embedly/i;

// starknet_keccak(entry point name); same values as SEL in site/lib.js (checked by the E2E tests).
export const SEL = {
  is_collection: "0x30d78f64340b6eb1f57dac034fb4fba910e3935537120e94082ed6d59be4671",
  collection_entry: "0x2a94beeb74a7feb5db545e9e77d70e3f18f13291840c1947d0b25a20db4d122",
  launch_info: "0x1e6b0c9ff639a97fe0ca65851f4be8d36692aa8590cccaf23cfa12d0651dca3",
  name: "0x361458367e696363fbcc70777d07ebbd2394e89fd0adcaf147faccd1d294d60",
  contract_uri: "0x3c4bf0eca7feb04d15ce5df48f53a222054e5a04aff6d9e7b5c7e90debe1944",
};

const RPC_MS = 2500;
const META_MS = 2500;
const IMAGE_MS = 3000;
const MAX_JSON = 200000;
const MAX_IMAGE = 5 * 1024 * 1024; // X refuses card images above 5 MB
const CARD_IMAGE = /^image\/(png|jpe?g|webp|gif)\b/i; // no SVG: preview bots do not render it

const same = (a, b) => { try { return BigInt(a) === BigInt(b); } catch { return false; } };

function decodeByteArray(felts) {
  const n = Number(felts[0]);
  if (!Number.isInteger(n) || n < 0 || n > 80 || felts.length < n + 3) return "";
  const pending = Number(felts[n + 2]);
  if (!(pending >= 0 && pending <= 30)) return "";
  const word = (felt, len) => (len ? BigInt(felt).toString(16).padStart(len * 2, "0") : "");
  const hex = felts.slice(1, n + 1).map((f) => word(f, 31)).join("") + word(felts[n + 1], pending);
  return new TextDecoder().decode(Uint8Array.from(hex.match(/../g) || [], (b) => parseInt(b, 16)));
}

/** One line of plain text: no control, zero-width or text-direction characters. */
function clean(value, max) {
  const s = String(value ?? "").replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : s;
}

function formatUnits(raw, decimals) {
  const s = raw.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, -decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = s.slice(-decimals).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

async function readChain(address, fetcher) {
  const calls = [
    [C.factoryAddress, SEL.is_collection, [address]],
    [C.factoryAddress, SEL.collection_entry, [address]],
    [address, SEL.launch_info, []],
    [address, SEL.name, []],
    [address, SEL.contract_uri, []],
  ];
  for (const url of C.rpcUrls[C.network]) {
    try {
      return await Promise.all(calls.map(async ([to, selector, calldata], id) => {
        const res = await fetcher(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0", id, method: "starknet_call",
            params: { request: { contract_address: to, entry_point_selector: selector, calldata }, block_id: "latest" },
          }),
          signal: AbortSignal.timeout(RPC_MS),
        });
        const json = await res.json();
        if (Array.isArray(json.result)) return json.result;
        // A contract error is final (e.g. an address the factory does not know): no retry elsewhere.
        if (json.error && (json.error.code === 21 || json.error.code === 40)) return null;
        throw new Error("rpc");
      }));
    } catch { /* next endpoint */ }
  }
  return null;
}

/** ipfs:// or https:// -> https URLs to try. Everything else is rejected. */
function httpUrls(uri) {
  const u = typeof uri === "string" ? uri.trim() : "";
  const ipfs = /^ipfs:\/\/(?:ipfs\/)?([A-Za-z0-9]{20,100}(?:\/[A-Za-z0-9._~%\-/]*)?)$/.exec(u);
  if (ipfs) return C.ipfsGateways.map((g) => g + ipfs[1]);
  try {
    const parsed = new URL(u);
    return parsed.protocol === "https:" && !parsed.username ? [parsed.href] : [];
  } catch {
    return [];
  }
}

async function readProfile(uri, fetcher) {
  const inline = /^data:application\/json(?:;charset=utf-8)?(;base64)?,/i.exec(uri);
  try {
    if (inline) {
      const body = uri.slice(inline[0].length);
      const text = inline[1]
        ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)))
        : decodeURIComponent(body);
      return JSON.parse(text) || {};
    }
    const urls = httpUrls(uri);
    if (!urls.length) return {};
    return await Promise.any(urls.map(async (url) => {
      const res = await fetcher(url, { signal: AbortSignal.timeout(META_MS) });
      if (!res.ok || Number(res.headers.get("content-length")) > MAX_JSON) throw new Error("metadata");
      const json = await res.json();
      if (!json || typeof json !== "object") throw new Error("metadata");
      return json;
    }));
  } catch {
    return {};
  }
}

/** First gateway that answers with an image format and size the preview bots accept, or "". */
async function usableImage(uri, fetcher) {
  try {
    return await Promise.any(httpUrls(uri).map(async (url) => {
      const res = await fetcher(url, { method: "HEAD", signal: AbortSignal.timeout(IMAGE_MS) });
      if (!res.ok || !CARD_IMAGE.test(res.headers.get("content-type") || "")
        || Number(res.headers.get("content-length")) > MAX_IMAGE) throw new Error("image");
      return url;
    }));
  } catch {
    return "";
  }
}

/** Card for a collection the site itself would show, or null to keep the generic one. */
export async function buildCard(param, fetcher = fetch) {
  if (!/^0x[0-9a-f]{1,64}$/i.test(param || "") || !C.factoryAddress) return null;
  const address = "0x" + BigInt(param).toString(16);
  const chain = await readChain(address, fetcher);
  if (!chain || chain.some((r) => !r)) return null;
  const [listed, entry, info, nameFelts, uriFelts] = chain;
  // Same gate as the site: registered, not removed, paid in STRK, launched by this factory.
  if (!same(listed[0], 1) || !same(entry[6], 0)) return null;
  if (!same(info[6], C.paymentToken) || !same(info[17], C.factoryAddress)) return null;

  const name = clean(decodeByteArray(nameFelts), 64);
  if (!name) return null;
  const verified = same(entry[5], 1);
  const price = `${formatUnits(BigInt(info[4]) + (BigInt(info[5]) << 128n), C.tokenDecimals)} ${C.tokenSymbol}`;
  const profile = await readProfile(decodeByteArray(uriFelts), fetcher);

  // A banner that is just the site's own share image says nothing about the collection.
  const generic = `${C.siteUrl}/assets/og-image.jpg`;
  const bannerUri = profile.banner_image || profile.banner;
  const [banner, avatar] = await Promise.all([
    bannerUri === generic ? "" : usableImage(bannerUri, fetcher),
    usableImage(profile.image, fetcher),
  ]);

  const about = clean(profile.description, 200)
    || `Mint ${name} NFTs on Starknet with ${C.tokenSymbol}. Settled straight to the creator in one transaction.`;
  return {
    // Anyone can launch under any name, so a shared card must not hide a missing verification.
    title: `${name}${verified ? "" : " (unverified)"} · ${price} · ${C.platformName}`,
    description: verified ? about : `Unverified collection: check the creator's official links first. ${about}`,
    url: `${C.siteUrl}/collection?c=0x${address.slice(2).padStart(64, "0")}`,
    image: banner || avatar,
    imageAlt: `${name} on ${C.platformName}`,
    card: banner || !avatar ? "summary_large_image" : "summary",
  };
}

const escapeAttr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function applyCard(html, card) {
  const tags = {
    description: card.description,
    "og:title": card.title,
    "og:description": card.description,
    "twitter:title": card.title,
    "twitter:description": card.description,
    "twitter:card": card.card,
  };
  if (card.image) {
    Object.assign(tags, {
      "og:image": card.image, "og:image:alt": card.imageAlt,
      "twitter:image": card.image, "twitter:image:alt": card.imageAlt,
    });
    // These describe the generic 1200x630 image.
    html = html.replace(/\s*<meta property="og:image:(?:width|height)"[^>]*>/g, "");
  }
  html = html.replace(/<meta (property|name)="([^"]+)" content="[^"]*">/g, (tag, attr, key) =>
    (Object.hasOwn(tags, key) ? `<meta ${attr}="${key}" content="${escapeAttr(tags[key])}">` : tag));
  return html.replace("</head>", () => `  <meta property="og:url" content="${escapeAttr(card.url)}">\n</head>`);
}

export async function onRequestGet({ request, next }) {
  const page = await next();
  if (page.status !== 200 || !PREVIEW_BOTS.test(request.headers.get("user-agent") || "")) return page;
  try {
    const card = await buildCard(new URL(request.url).searchParams.get("c"));
    if (!card) return page;
    const headers = new Headers(page.headers);
    headers.delete("etag");
    headers.delete("content-length");
    headers.set("cache-control", "no-store");
    return new Response(applyCard(await page.clone().text(), card), { status: 200, headers });
  } catch {
    return page;
  }
}
