#!/usr/bin/env node
/**
 * Fast, zero-dependency pre-deploy quality gate for StarkQuanta.
 * Uses only Node.js built-ins so it runs in < 1 second without npm install.
 *
 * Usage: node dev-tests/smoke-check.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE_DIR = path.resolve(__dirname, "..", "site");
const STRK_ADDRESS = 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn;

const REQUIRED_CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' https://static.cloudflareinsights.com;",
  "style-src 'self'",
  "object-src 'none'",
  "frame-src https://x.cartridge.gg",
];

const results = [];
const startedAt = performance.now();

async function check(name, fn) {
  const t0 = performance.now();
  try {
    await fn();
    const ms = (performance.now() - t0).toFixed(1);
    results.push({ name, ok: true, ms });
    console.log(`  PASS  ${name} (${ms} ms)`);
  } catch (err) {
    const ms = (performance.now() - t0).toFixed(1);
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, ok: false, ms, msg });
    console.error(`  FAIL  ${name} (${ms} ms)\n        ${msg}`);
  }
}

function listTopLevel(ext) {
  return fs
    .readdirSync(SITE_DIR, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(ext))
    .map((d) => d.name)
    .sort();
}

function isValidHttpsUrl(raw) {
  if (typeof raw !== "string" || !raw.startsWith("https://")) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function isValid64HexAddress(raw) {
  if (typeof raw !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(raw)) return false;
  const n = BigInt(raw);
  return n > 0n && n < 1n << 251n;
}

function parseHeadersFile(text) {
  const routes = new Map();
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!/^\s/.test(rawLine)) {
      current = trimmed;
      if (!routes.has(current)) routes.set(current, new Map());
    } else if (current) {
      const idx = trimmed.indexOf(":");
      assert.ok(idx > 0, `Malformed header line in site/_headers: ${rawLine}`);
      const key = trimmed.slice(0, idx).trim().toLowerCase();
      const val = trimmed.slice(idx + 1).trim();
      routes.get(current).set(key, val);
    }
  }
  return routes;
}

function loadLP({ fetchImpl, mainnetRpcUrls } = {}) {
  const configCode = fs.readFileSync(path.join(SITE_DIR, "config.js"), "utf8");
  const libCode = fs.readFileSync(path.join(SITE_DIR, "lib.js"), "utf8");

  const noopEl = () => ({
    className: "",
    textContent: "",
    dataset: {},
    style: {},
    hidden: false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    append() {},
    appendChild() {},
    replaceChildren() {},
    closest: () => null,
  });

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    BigInt,
    RegExp,
    Error,
    TypeError,
    Promise,
    Uint8Array,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal,
    atob,
    btoa,
    setTimeout,
    clearTimeout,
    Node: class MockNode {},
    location: {
      href: "https://starkquanta.com/",
      host: "starkquanta.com",
      pathname: "/",
      search: "",
    },
    document: {
      title: "StarkQuanta",
      body: noopEl(),
      getElementById: () => null,
      querySelectorAll: () => [],
      createElement: () => noopEl(),
      createTextNode: (t) => ({ textContent: String(t) }),
    },
    localStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {},
    },
    fetch:
      fetchImpl ||
      (async () => {
        throw new Error("Unexpected network fetch in smoke-check");
      }),
  };

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  new vm.Script(configCode, { filename: "site/config.js" }).runInContext(ctx);
  if (mainnetRpcUrls) {
    ctx.window.LPCONFIG = {
      ...ctx.window.LPCONFIG,
      network: "mainnet",
      rpcUrls: {
        ...ctx.window.LPCONFIG.rpcUrls,
        mainnet: mainnetRpcUrls,
      },
    };
  }
  new vm.Script(libCode, { filename: "site/lib.js" }).runInContext(ctx);
  assert.ok(ctx.window.LP, "window.LP was not initialized by site/lib.js");
  return ctx.window.LP;
}

console.log("StarkQuanta pre-deploy smoke check\n");

// 1. JS Syntax Check (all top-level site/*.js files)
await check("JS syntax check (site/*.js)", () => {
  const jsFiles = listTopLevel(".js");
  assert.ok(jsFiles.length > 0, "Expected at least one top-level JS file in site/");
  for (const file of jsFiles) {
    const code = fs.readFileSync(path.join(SITE_DIR, file), "utf8");
    new vm.Script(code, { filename: path.join("site", file) });
  }
});

// 2. Strict CSP & Inline Script/Style Guard (site/*.html)
await check("Strict CSP & no inline scripts/styles (site/*.html)", () => {
  const htmlFiles = listTopLevel(".html");
  assert.ok(htmlFiles.length > 0, "Expected at least one HTML file in site/");

  for (const file of htmlFiles) {
    const html = fs.readFileSync(path.join(SITE_DIR, file), "utf8");

    // Verify CSP meta tag
    const metaMatch = html.match(
      /<meta\b[^>]*http-equiv\s*=\s*["']Content-Security-Policy["'][^>]*>/i,
    );
    assert.ok(metaMatch, `${file}: missing <meta http-equiv="Content-Security-Policy">`);
    const contentMatch = metaMatch[0].match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const csp = contentMatch ? (contentMatch[1] ?? contentMatch[2] ?? "") : "";
    for (const directive of REQUIRED_CSP_DIRECTIVES) {
      assert.ok(
        csp.includes(directive),
        `${file}: CSP meta tag missing required directive "${directive}"`,
      );
    }

    // Strip HTML comments before checking tags
    const noComments = html.replace(/<!--[\s\S]*?-->/g, "");

    // Verify no inline <script> except type="application/ld+json"
    const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = scriptRe.exec(noComments)) !== null) {
      const attrs = m[1] || "";
      const body = m[2] || "";
      const hasSrc = /\bsrc\s*=\s*["'][^"']+["']/i.test(attrs);
      if (hasSrc) {
        assert.equal(
          body.trim(),
          "",
          `${file}: external <script src=...> must not contain inline code`,
        );
      } else {
        const isJsonLd = /\btype\s*=\s*["']application\/ld\+json["']/i.test(attrs);
        assert.ok(isJsonLd, `${file}: disallowed inline <script> tag found`);
        try {
          JSON.parse(body);
        } catch (err) {
          assert.fail(`${file}: invalid JSON inside application/ld+json script: ${err.message}`);
        }
      }
    }

    // Strip valid JSON-LD script blocks before checking <style> and style= attributes
    const withoutJsonLd = noComments.replace(
      /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi,
      "",
    );

    assert.ok(!/<style\b/i.test(withoutJsonLd), `${file}: disallowed <style> tag found`);
    assert.ok(
      !/<[a-zA-Z][^>]*\sstyle\s*=\s*["']/i.test(withoutJsonLd),
      `${file}: disallowed inline style="..." attribute found`,
    );
  }
});

// 3. DOM Sink Guard (site/*.js)
await check("No dangerous DOM sinks (site/*.js)", () => {
  const jsFiles = listTopLevel(".js");
  const forbidden = [
    { label: ".innerHTML", re: /\.\s*innerHTML\b/ },
    { label: ".outerHTML =", re: /\.\s*outerHTML\s*=/ },
    { label: "insertAdjacentHTML", re: /\binsertAdjacentHTML\b/ },
    { label: "document.write", re: /\bdocument\s*\.\s*write(?:ln)?\s*\(/ },
    { label: 'setAttribute("style"', re: /\bsetAttribute\s*\(\s*["'`]style["'`]/i },
  ];

  for (const file of jsFiles) {
    const lines = fs.readFileSync(path.join(SITE_DIR, file), "utf8").split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const trimmed = lines[idx].trim();
      // Skip comment-only lines
      if (
        trimmed.startsWith("//") ||
        trimmed.startsWith("*") ||
        (trimmed.startsWith("/*") && trimmed.endsWith("*/"))
      ) {
        continue;
      }
      for (const { label, re } of forbidden) {
        assert.ok(
          !re.test(lines[idx]),
          `${file}:${idx + 1}: forbidden DOM sink "${label}" found`,
        );
      }
    }
  }
});

// 4. Headers & Production Config Guard
await check("Headers (site/_headers) & production config (site/config.js)", () => {
  const headersPath = path.join(SITE_DIR, "_headers");
  assert.ok(fs.existsSync(headersPath), "site/_headers is missing");
  const routes = parseHeadersFile(fs.readFileSync(headersPath, "utf8"));

  const rootHeaders = routes.get("/*");
  assert.ok(rootHeaders, "site/_headers missing /* block");
  const headerCsp = rootHeaders.get("content-security-policy") || "";
  for (const directive of [...REQUIRED_CSP_DIRECTIVES, "frame-ancestors 'none'"]) {
    assert.ok(
      headerCsp.includes(directive),
      `site/_headers /* CSP missing required directive "${directive}"`,
    );
  }

  for (const glob of ["/*.js", "/*.css"]) {
    const block = routes.get(glob);
    assert.ok(block, `site/_headers missing ${glob} block`);
    assert.equal(
      block.get("cache-control"),
      "public, max-age=0, must-revalidate",
      `site/_headers ${glob} must set Cache-Control: public, max-age=0, must-revalidate`,
    );
  }

  const vendorBlock = routes.get("/vendor/*");
  assert.ok(vendorBlock, "site/_headers missing /vendor/* block");
  const vendorCc = vendorBlock.get("cache-control") || "";
  assert.ok(
    vendorCc.includes("immutable") && vendorCc.includes("public"),
    `site/_headers /vendor/* must set immutable public cache (got "${vendorCc}")`,
  );

  // Validate site/config.js
  const cfgCtx = vm.createContext({ window: {} });
  const cfgCode = fs.readFileSync(path.join(SITE_DIR, "config.js"), "utf8");
  new vm.Script(cfgCode, { filename: "site/config.js" }).runInContext(cfgCtx);
  const cfg = cfgCtx.window.LPCONFIG;
  assert.ok(cfg && typeof cfg === "object", "site/config.js must define window.LPCONFIG");
  assert.equal(cfg.network, "mainnet", `site/config.js network must be "mainnet" (got "${cfg.network}")`);
  assert.ok(
    isValid64HexAddress(cfg.factoryAddress),
    `site/config.js factoryAddress must be a valid 64-hex Starknet address (got "${cfg.factoryAddress}")`,
  );
  assert.ok(
    isValid64HexAddress(cfg.paymentToken) && BigInt(cfg.paymentToken) === STRK_ADDRESS,
    `site/config.js paymentToken must be the official 64-hex STRK address (got "${cfg.paymentToken}")`,
  );
  assert.equal(cfg.tokenSymbol, "STRK", "site/config.js tokenSymbol must be STRK");
  assert.equal(cfg.tokenDecimals, 18, "site/config.js tokenDecimals must be 18");

  const mainnetRpcs = cfg.rpcUrls?.mainnet;
  assert.ok(
    Array.isArray(mainnetRpcs) && mainnetRpcs.length >= 2,
    "site/config.js rpcUrls.mainnet must have at least 2 HTTPS endpoints",
  );
  for (const rpcUrl of mainnetRpcs) {
    assert.ok(isValidHttpsUrl(rpcUrl), `site/config.js invalid mainnet RPC URL: "${rpcUrl}"`);
  }

  const gateways = cfg.ipfsGateways;
  assert.ok(
    Array.isArray(gateways) && gateways.length >= 2,
    "site/config.js ipfsGateways must have at least 2 HTTPS gateways",
  );
  for (const gw of gateways) {
    assert.ok(
      isValidHttpsUrl(gw) && gw.endsWith("/"),
      `site/config.js invalid IPFS gateway (must be https://.../): "${gw}"`,
    );
  }
});

// 5. Broken Local Asset / Script Link Check
await check("Local asset & script links resolve on disk (site/*.html)", () => {
  const htmlFiles = listTopLevel(".html");
  const missing = [];

  for (const file of htmlFiles) {
    const html = fs
      .readFileSync(path.join(SITE_DIR, file), "utf8")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi, "");

    const tagRe = /<[a-zA-Z][^>]*>/g;
    let tagMatch;
    while ((tagMatch = tagRe.exec(html)) !== null) {
      const attrRe = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
      let attrMatch;
      while ((attrMatch = attrRe.exec(tagMatch[0])) !== null) {
        const raw = (attrMatch[1] ?? attrMatch[2] ?? "").trim();
        if (
          !raw ||
          raw.startsWith("#") ||
          raw.startsWith("//") ||
          /^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(raw)
        ) {
          continue;
        }
        const clean = raw.split(/[?#]/, 1)[0];
        if (!clean) continue;
        const decoded = decodeURIComponent(clean).replace(/^\/+/, "");
        const resolved = path.resolve(SITE_DIR, decoded);
        const insideSite =
          resolved === SITE_DIR || resolved.startsWith(SITE_DIR + path.sep);
        if (!insideSite || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          missing.push(`${file} -> "${raw}"`);
        }
      }
    }
  }

  assert.equal(missing.length, 0, `Broken local links found:\n        ${missing.join("\n        ")}`);
});

// 6. Unit test: window.LP ByteArray UTF-8 round-trip
await check("window.LP encodeByteArray / decodeByteArray UTF-8 round-trip", () => {
  const LP = loadLP();
  const samples = [
    "",
    "StarkQuanta",
    "a".repeat(31),
    "b".repeat(32),
    "c".repeat(62),
    "d".repeat(63),
    "|ψ⟩ StarkQuanta — Café 🚀 量子",
    "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/metadata/1000.json",
  ];
  for (const s of samples) {
    const encoded = LP.encodeByteArray(s);
    assert.ok(Array.isArray(encoded) && encoded.length >= 3, `encodeByteArray failed for "${s}"`);
    const decoded = LP.decodeByteArray(encoded);
    assert.equal(decoded, s, `ByteArray round-trip mismatch for "${s}"`);
  }
});

// 7. Unit test: window.LP parseUnits / formatUnits (STRK 18 decimals)
await check("window.LP parseUnits / formatUnits (STRK decimals)", () => {
  const LP = loadLP();
  assert.equal(LP.parseUnits("0"), 0n);
  assert.equal(LP.parseUnits("1"), 10n ** 18n);
  assert.equal(LP.parseUnits("44.5"), 445n * 10n ** 17n);
  assert.equal(LP.parseUnits("0.000000000000000001"), 1n);
  assert.equal(LP.parseUnits("1234.5678"), 12345678n * 10n ** 14n);

  assert.equal(LP.formatUnits(0n), "0");
  assert.equal(LP.formatUnits(10n ** 18n), "1");
  assert.equal(LP.formatUnits(445n * 10n ** 17n), "44.5");
  assert.equal(LP.formatUnits(12345678n * 10n ** 14n), "1,234.5678");
  assert.equal(LP.formatUnits(1n, 18, 18), "0.000000000000000001");

  assert.throws(() => LP.parseUnits("-1"), "negative value must throw");
  assert.throws(() => LP.parseUnits("abc"), "non-numeric value must throw");
  assert.throws(() => LP.parseUnits("1." + "0".repeat(19)), ">18 decimals must throw");
});

// 8. Unit test: window.LP RPC batch completeness & failover
await check("window.LP rpcMany rejects incomplete/sparse batches and fails over", async () => {
  const primary = "https://rpc-primary.starkquanta.test";
  const secondary = "https://rpc-secondary.starkquanta.test";

  async function runScenario(label, primaryResponseBuilder) {
    let primaryHits = 0;
    let secondaryHits = 0;

    const LP = loadLP({
      mainnetRpcUrls: [primary, secondary],
      fetchImpl: async (url, opts) => {
        const body = JSON.parse(opts.body);
        if (url === primary) {
          primaryHits++;
          return {
            ok: true,
            status: 200,
            json: async () => primaryResponseBuilder(body),
          };
        }
        if (url === secondary) {
          secondaryHits++;
          const payload = Array.isArray(body)
            ? body.map((req) => ({
                jsonrpc: "2.0",
                id: req.id,
                result: ["0x" + Number(req.id).toString(16)],
              }))
            : { jsonrpc: "2.0", id: body.id, result: ["0xff"] };
          return {
            ok: true,
            status: 200,
            json: async () => payload,
          };
        }
        throw new Error(`Unexpected RPC URL: ${url}`);
      },
    });

    const eightCalls = Array.from({ length: 8 }, (_, i) =>
      LP.callReq("0x01", LP.SEL.name, [LP.toHex(i)]),
    );
    const out = await LP.rpcMany("starknet_call", eightCalls);

    assert.equal(primaryHits, 1, `${label}: expected primary RPC to be tried first`);
    assert.ok(
      secondaryHits >= 1,
      `${label}: expected failover to secondary RPC when primary returned an incomplete batch`,
    );
    assert.equal(out.length, 8, `${label}: expected 8 results`);
    for (let i = 0; i < 8; i++) {
      assert.ok(
        i in out && out[i] && Array.isArray(out[i].result),
        `${label}: slot ${i} missing/sparse in rpcMany output`,
      );
      assert.deepEqual(
        out[i].result,
        ["0x" + i.toString(16)],
        `${label}: unexpected result at slot ${i}`,
      );
    }
  }

  await runScenario("empty batch []", () => []);
  await runScenario("partial batch 4/8", (body) =>
    body.slice(0, 4).map((req) => ({
      jsonrpc: "2.0",
      id: req.id,
      result: ["0x" + Number(req.id).toString(16)],
    })),
  );
});

const failed = results.filter((r) => !r.ok);
const totalMs = (performance.now() - startedAt).toFixed(1);
console.log(
  `\nSummary: ${results.length - failed.length}/${results.length} checks passed in ${totalMs} ms.`,
);

if (failed.length > 0) {
  process.exit(1);
}
