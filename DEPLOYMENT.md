# Deployment guide

Going live takes four steps: declare two contract classes, deploy one factory, point the site at it, and turn on GitHub Pages. **Do the whole thing on Sepolia (testnet) first**, then repeat on mainnet.

| # | Step | Tool |
|---|------|------|
| 1 | Install Scarb + Starknet Foundry, build and test | terminal |
| 2 | Create a separate deployer account (gas only, no privileges) | `sncast` |
| 3 | Declare `LaunchCollection`, then `LaunchpadFactory` | `sncast` |
| 4 | Deploy the factory | `sncast` |
| 5 | Put the factory address in `site/config.js`, push | GitHub |
| 6 | Enable GitHub Pages | GitHub settings |
| 7 | Test end to end on Sepolia | site + 2 wallets |
| 8 | Repeat 2–6 on mainnet, verify the source on Voyager | `sncast` |

---

## 0. Who is who

| Role | Address | Notes |
|---|---|---|
| **Platform owner** | Your main wallet (Ready / Braavos) | Owns the factory. Uses `platform.html` to set the fee, the treasury, verify and remove. |
| **Platform treasury** | Any wallet you control (can be the same main wallet) | Receives the platform fee of every mint. Changeable later. |
| **Deployer** | A fresh `sncast` account | Only pays gas for declare and deploy. It gets **no rights** on anything. |

Your main wallet's private key never goes into the terminal, a file or this repository.

## 1. Install and build

Required versions: **Scarb 2.22.0** (Cairo 2.22.0, Sierra 1.10.0) and **Starknet Foundry 0.65.0** (`snforge` + `sncast`). This is the toolchain that declared the live mainnet classes, so it is the one that reproduces their class hashes.
- Install guides: https://docs.swmansion.com/scarb and https://foundry-rs.github.io/starknet-foundry
- If you use asdf, `contracts/.tool-versions` pins both versions.

```bash
scarb --version      # scarb 2.22.0 / sierra: 1.10.0
sncast --version     # sncast 0.65.0
```

```bash
cd contracts
scarb --release build
snforge test         # expect: 147 passed, 0 failed
```

Run every `sncast` command below from the `contracts/` folder.

## 2. Deployer account

```bash
sncast account create --network sepolia --name deployer
```

The command prints an address. Send it a little Sepolia STRK from a faucet, or from your own Sepolia wallet. Then:

```bash
sncast account deploy --network sepolia --name deployer
```

The account's key is stored by `sncast` in your home folder (`~/.starknet_accounts/`), **outside this repository**. Never copy it into the repo. The `.gitignore` also blocks `*accounts*.json`, `.env`, `*.key` and `snfoundry.toml` as a safety net.

## 3. Declare the two classes

Declare the collection class first: the factory needs its class hash.

```bash
sncast --account deployer declare --network sepolia --contract-name LaunchCollection
sncast --account deployer declare --network sepolia --contract-name LaunchpadFactory
```

Write down both `class_hash` values. Built with Scarb 2.22.0 (release profile) they are exactly the verified mainnet classes:

| Contract | Class hash |
|---|---|
| `LaunchCollection` | `0x02ace50032baaf712ad889031861b552b24068ec01dff9e581d3e368abcbbb29` |
| `LaunchpadFactory` | `0x03bea45a3ec95f065a0ff596ae9f35c6d5d0535b7bbd8ed3981aba6827fb15e2` |

A different compiler version gives different hashes (Scarb 2.18.0, for example, gives other values). Always use the hash `sncast` printed.

If `sncast` says the class is already declared, the same code is already on-chain. Just use that hash.

## 4. Deploy the factory

Constructor arguments, in order:

1. `owner`: your main wallet
2. `collection_class_hash`: the `LaunchCollection` class hash from step 3
3. `payment_token`: STRK, `0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d` (same on Sepolia and mainnet)
4. `platform_treasury`: the wallet that receives platform fees
5. `platform_fee_bps`: `500` = 5% (maximum `1000` = 10%)

```bash
sncast --account deployer deploy --network sepolia \
  --contract-name LaunchpadFactory \
  --constructor-calldata \
    0xYOUR_MAIN_WALLET \
    0xLAUNCH_COLLECTION_CLASS_HASH \
    0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d \
    0xYOUR_TREASURY_WALLET \
    500
```

The printed `contract_address` is your **factory address**.

> The collection class and the payment token are fixed forever in this factory. The fee and the treasury can be changed later from `platform.html`. A fee change only applies to collections launched after it.

## 5. Point the site at the factory

Edit `site/config.js`:

```js
network: "sepolia",              // "mainnet" when you go live
factoryAddress: "0x…",           // from step 4
featured: [],                    // optional: collection addresses to pin on the home page
links: { twitter: "https://x.com/…", discord: "https://discord.gg/…", source: "https://github.com/binharold/strknftlaunch" },
```

Optional but recommended:
- Put a free RPC endpoint from Alchemy, Infura or Chainstack **first** in `rpcUrls`.
- Put a dedicated IPFS gateway (Pinata, Filebase…) **first** in `ipfsGateways`.

Public endpoints work, but they are slower and rate limited.

Commit and push to `main`.

## 6. Enable GitHub Pages

1. Go to **github.com/binharold/strknftlaunch → Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. The workflow `.github/workflows/pages.yml` publishes `./site` on every push to `main`. If the first run failed because Pages was still off, open the **Actions** tab and click **Re-run**.

The site is then at **https://binharold.github.io/strknftlaunch/**.

Netlify and Vercel also work: deploy the `site/` folder as is. Security headers are in `site/_headers` and `site/vercel.json`.

### Custom domain (starkquanta.com on Cloudflare Pages)

Cloudflare Pages reads `site/_headers`, so the full security headers (including `frame-ancestors 'none'`) apply there, which GitHub Pages cannot do.

1. Buy the domain in **Cloudflare → Domain Registration → Register Domains** and turn on auto-renew.
2. The Pages project `starkquanta` uses **Direct Upload**: `.github/workflows/cloudflare-pages.yml` publishes `./site` with a pinned Wrangler (`wrangler@4.171.1`) on every push to `main` that touches `site/`. Add two repository secrets under **Settings → Secrets and variables → Actions**: `CLOUDFLARE_API_TOKEN` (a token limited to *Cloudflare Pages: Edit*) and `CLOUDFLARE_ACCOUNT_ID`. Without them the workflow only prints a notice.
3. No build step: the folder `site/` is uploaded as is.
4. In the project: **Custom domains → Set up a custom domain** → `starkquanta.com`, then add `www.starkquanta.com` too. Cloudflare creates the DNS records itself because the domain is in the same account.
5. **Caching → Configuration → Browser Cache TTL → Respect Existing Headers.** `site/_headers` serves every `.js` and `.css` file (including `config.js`) with `max-age=0, must-revalidate`, but a zone-level Browser Cache TTL overrides lower values. Left at 4 hours, a new `config.js` (featured collection, RPC list) would reach returning visitors up to 4 hours late.
6. The site already uses `https://starkquanta.com` for canonical links, social previews (`og:` / `twitter:` tags), `site/sitemap.xml`, `site/robots.txt` and `siteUrl` in `site/config.js`. If you ever move to another domain, change it in those places.
7. If you put a domain-restricted RPC key in `site/config.js`, allow `starkquanta.com` in the provider's dashboard.

GitHub Pages keeps serving a mirror at the old address. Its canonical tags point to starkquanta.com, so search engines index only the main domain. `site/_headers` also marks the `*.pages.dev` copies `noindex`.

### Search engines

1. **Google Search Console** (search.google.com/search-console): add a **Domain** property for `starkquanta.com`, copy the TXT record it shows, add it in **Cloudflare → DNS → Records** (type TXT, name `@`), then click Verify. Under **Sitemaps**, submit `https://starkquanta.com/sitemap.xml`.
2. **Bing Webmaster Tools** (bing.com/webmasters): sign in and choose **Import from Google Search Console**. Bing also feeds several AI search tools.
3. After launching a featured collection, add its page (`https://starkquanta.com/collection?c=0x…`) to `site/sitemap.xml`.

## 7. Test on Sepolia

Use two wallets on Sepolia: **A** = your main wallet, **B** = a second test wallet.

1. **Launch.** Open `create.html` with A and launch a test collection: price 1 STRK, supply 10, wallet limit 3, hidden until reveal. You land on the success panel.
2. **List.** The collection appears on the home page with the *Unverified* warning.
3. **Mint.** Mint 2 with B. The wallet shows one transaction with an exact-amount approval plus the mint.
4. **Fee split.** The treasury received 5% (0.1 STRK) and the creator payout wallet 95% (1.9 STRK).
5. **Limit.** With B, the quantity picker now stops at 1 (wallet limit 3). Mint 1 more and the button changes to *Wallet limit reached*.
6. **Creator panel.** In `manage.html` with A: pause, resume, change the price, set a start time, reveal with a `…/` base URI.
7. **Platform admin.** In `platform.html` with A:
   - Verify the collection: the badge appears.
   - Remove it: it disappears from lists, and minting is disabled on its page.
   - Restore it.
8. **Fee change.** Change the platform fee to 6%, launch a second collection, and check it shows 6% while the first one still shows 5%. Set the fee back to 5%.

## 8. Mainnet

**Live deployment** (Starknet Mainnet, declared with Scarb 2.22.0, source verified on Voyager):

| Item | Value |
|---|---|
| `LaunchpadFactory` address | `0x058e6dde28cae9d047125a3878001afeaf93d8cb72100afd6edd4433e2131f58` |
| `LaunchCollection` class hash | `0x02ace50032baaf712ad889031861b552b24068ec01dff9e581d3e368abcbbb29` |
| `LaunchpadFactory` class hash | `0x03bea45a3ec95f065a0ff596ae9f35c6d5d0535b7bbd8ed3981aba6827fb15e2` |
| Payment token | STRK `0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d` |
| Platform fee | `500` bps (5%) |

The steps below are how it was done, kept for a future redeploy.

1. Create a **new** deployer account for mainnet (`--network mainnet --name deployer-main`), fund it with a few STRK for gas, and deploy it.
2. Repeat steps 3 and 4 with `--network mainnet` and `--account deployer-main`.
3. Verify the source code on Voyager, so anyone can read it:

   ```bash
   sncast verify --network mainnet --verifier voyager --contract-name LaunchpadFactory --contract-address 0xFACTORY
   sncast verify --network mainnet --verifier voyager --contract-name LaunchCollection --class-hash 0xLAUNCH_COLLECTION_CLASS_HASH
   ```

4. In `site/config.js`, set `network: "mainnet"` and the new `factoryAddress`, then push.

### Launching SUPERPOSED on the launchpad

1. Open `create.html` with the creator wallet and fill in:

   | Field | Value |
   |---|---|
   | Name | `Superposed` |
   | Symbol | `QBIT` |
   | Price | `44` STRK |
   | Supply | `512` |
   | Wallet limit | `5` |
   | Metadata | *Hidden until reveal*, with your own `hidden.json` or the collection image as the placeholder |
   | Royalty | `5%` |
   | Payout wallet | your main wallet |

2. Verify it in `platform.html`.
3. Add its address to `featured` in `site/config.js`.
4. To reveal later, upload the metadata folder to IPFS. Files are named `1`, `2`, … `512` with no extension. Then use **Reveal** in `manage.html` with `ipfs://<folder CID>/`.

Keep the reveal images and metadata **out of this public repository** until reveal, or the rare pieces can be sniped.

### Launching StarkQuanta Genesis (provably fair)

Genesis has 3,333 tokens in five tiers (1,333 ML-DSA-44, 900 Falcon-512, 600 SLH-DSA-128s, 367 ML-DSA-87, 133 Falcon-1024) at 33 STRK. Token IDs are minted in order, so anyone who saw the tier list while tokens could still be minted could pick the rare ones. The rule is simple: **no reveal metadata exists until nobody can mint any more**, and the shuffle is seeded by something nobody controls.

**Live collection:** `0x0760206fcfac39ddfb4095c1206deb573a651ea8ebf6d0c23311a6f6a5c2ee9b` (`SQPQ`, 33 STRK, 3,333, wallet limit 5, 5% royalty). Launched on 7 December 2026, verified, token #1 minted by the owner with **Mint #1 (Owner first mint)**. It is set as `genesisCollection` and `featured` in `site/config.js`.

#### The seed rule

> **Seed = the hash of Starknet block B + 100**, where **B** is the block of the transaction that mints the last token (#3,333), or, if the sale is closed early, the block of the `reduce_max_supply` transaction that cuts the supply to the minted count.

Announce this rule word for word, pinned, before the public mint. The collection description says the same in short form (*"seeded by hash(final_block + 100)"*): it means the hash **of block number** B + 100, not a hash with 100 added.

Why it is fair:

- When B happens, block B + 100 does not exist yet (about 3 minutes later at ~1.7 s per block), so nobody, the creator included, can know or choose the seed.
- From block B on, nobody can mint: either the supply is full, or `reduce_max_supply` set it to the minted count, and it can never be raised again. The seed cannot be used to pick rare tokens.
- It needs no end date and does not depend on how fast blocks are produced.

Two things the contract does **not** do for you:

- There is no mint end time, and `reveal` does not stop minting. If the sale does not sell out, it must be closed with **Reduce max supply**.
- **Pause sale** alone is not enough: `set_sale_active` can be switched back on. Pausing as well is fine, but B is always the block of the `reduce_max_supply` transaction.

#### Before the mint (done for the live collection)

1. Upload **one folder** to IPFS with exactly `ml-dsa-44.png`, `falcon-512.png`, `slh-dsa-128s.png`, `ml-dsa-87.png`, `falcon-1024.png` and `unrevealed.png` (use the same extension everywhere and pick it in the tool). The tier art may be public: which token gets which tier is still unknown. Nothing else goes in this folder.
2. In **Creator Studio → Metadata ZIP**, choose *StarkQuanta Genesis*, paste `ipfs://<images folder CID>/` and click **Download unrevealed.json only**. Upload that file **on its own** and keep its `ipfs://` link. Do not build the metadata ZIP yet.
3. Launch in `create.html`: name `StarkQuanta Genesis`, symbol `SQPQ`, price `33`, supply `3333`, metadata **Hidden until reveal → My own pre-reveal metadata** with the `unrevealed.json` link, payout and royalty to your own wallet.
4. In `platform.html`, verify the collection. Put its address in `genesisCollection` (home page button) and `featured` in `site/config.js`, then deploy.
5. In `manage.html`, use **Mint #1 (Owner first mint)**. If the sale is locked, one transaction opens it, buys token #1 at 33 STRK and locks it again. Then set the public start time, or leave the sale open.
6. Announce the seed rule (above) before people start minting.

#### Closing early (only if it does not sell out)

1. In `manage.html`, **Reduce max supply** to the current minted count. This is irreversible and ends the mint for good.
2. Open that transaction on Voyager and note its block number: this is **B**.

If the supply was cut to M, tokens #1 to #M get the first M entries of the shuffled deck. The tier counts then differ from 1,333 / 900 / 600 / 367 / 133, but every token was still drawn from the same fair shuffle. The ZIP still holds files 1 to 3,333; the ones above M are never used, because those tokens can never exist.

#### After the sale

1. Find **B**: on Voyager, open the transaction that minted the last token (in its `Minted` event, `first_token_id + quantity − 1 = 3333`) or the `reduce_max_supply` transaction, and read its block number.
2. Wait until block **B + 100** exists and copy its **block hash** from Voyager.
3. In **Metadata ZIP**, paste that hash as the seed and download `starkquanta-genesis-metadata.zip`. Note the seed and the fingerprint shown.
4. Upload the extracted `metadata` folder, test it with the Reveal Verifier, then **Reveal** in `manage.html` with `ipfs://<folder CID>/`.
5. Publish B, B + 100, the seed and the fingerprint. Anyone can check any token in **Verify a Genesis token**.
6. Once everything is right, **Freeze** the metadata.

#### The shuffle, exactly

Implemented in `site/ipfs-tools.js`, reproducible in any language:

- A seed of the form `0x…` is normalized to lowercase `0x` + 64 hex digits; any other seed text is used as typed (trimmed).
- `key = SHA-256(UTF-8("starkquanta-genesis-v1:" + seed))`; `block[n] = SHA-256(key || uint32_be(n))` for n = 0, 1, 2, …; each block gives eight big-endian uint32 draws, used in order.
- `randomInt(m)`: take the next draw x until `x < floor(2^32 / m) * m`, return `x mod m`.
- Deck in tier order (1,333 ML-DSA-44, 900 Falcon-512, 600 SLH-DSA-128s, 367 ML-DSA-87, 133 Falcon-1024). Fisher–Yates: for i = 3332 down to 1, `j = randomInt(i + 1)`, swap `deck[i]` and `deck[j]`. Token #t gets `deck[t − 1]`.
- Fingerprint: `SHA-256` of the 3,333 tier slugs (`ml-dsa-44`, …) joined with `\n`, in token order.

## Upgrades

The contracts are **not upgradeable**, by design. To ship a new collection version:
1. Declare the new class.
2. Deploy a new factory.
3. Point `config.js` at it.

Collections launched from the old factory keep working forever.

## Upgrade to v2 (trust pack)

v2 is a new factory + collection pair, in new files (`launchpad_factory_v2.cairo`, `launch_collection_v2.cairo`). The v1 sources are untouched and still build to the verified class hashes above. Every v2 collection adds four guarantees, enforced by the contract:

| Guarantee | What the contract does |
|---|---|
| Locked reveal | At launch the creator can commit to the final metadata folder: `reveal_commitment = sha256(base URI)`. `reveal()` then only accepts that exact folder. A collection revealed from the start is committed to its folder automatically by the site. |
| Creator reserve | Declared at launch, at most 10% of supply, never changes. `reserve_mint(to, qty)` is the only free mint, and the owner / payout wallets can only mint from the reserve (paid or not). |
| Price lock | After the first public mint, `set_mint_price` only accepts a lower price. |
| Auto-freeze | Metadata freezes 7 days after the reveal, even if the creator never calls `freeze_metadata`. |

`trust_info()` returns all of it in one call; the site shows it on every v2 collection page.

Built with Scarb 2.22.0 (release profile):

| Contract | Class hash |
|---|---|
| `LaunchCollectionV2` | `0x037c61af46d22ce0a7babe53cc2ac7e4fd41cd882acbb638b2e33f7a5ac92eaa` |
| `LaunchpadFactoryV2` | `0x01b4f00ecf7f9f95ba97d9eaa93b4deb910e96dc1c8f03cf999935a8ef2e0f3b` |

As in step 3, always use the hash `sncast` prints.

### 1. Declare

```bash
sncast --account deployer declare --network sepolia --contract-name LaunchCollectionV2
sncast --account deployer declare --network sepolia --contract-name LaunchpadFactoryV2
```

### 2. Deploy the v2 factory

Constructor arguments, in order: the five of step 4 (with the **`LaunchCollectionV2`** class hash), then the v1 factory, so v2 refuses v1 collections and the v1 factory as payout addresses:

1. `owner`
2. `collection_class_hash`: the `LaunchCollectionV2` class hash
3. `payment_token`: STRK `0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d`
4. `platform_treasury`
5. `platform_fee_bps`
6. `legacy_factory`: the v1 factory (mainnet `0x058e6dde28cae9d047125a3878001afeaf93d8cb72100afd6edd4433e2131f58`)

```bash
sncast --account deployer deploy --network sepolia \
  --contract-name LaunchpadFactoryV2 \
  --constructor-calldata \
    0xYOUR_MAIN_WALLET \
    0xLAUNCH_COLLECTION_V2_CLASS_HASH \
    0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d \
    0xYOUR_TREASURY_WALLET \
    500 \
    0xV1_FACTORY_ADDRESS
```

### 3. Point the site at both factories

Keep `factoryAddress` (v1) and add the new one:

```js
factoryAddress: "0x058e6dde…",   // v1: its collections stay listed and mintable
factoryV2Address: "0x…",         // v2: every NEW collection launches here
```

With `factoryV2Address` set, the site lists both registries (v2 first), accepts collections of either factory, launches new collections on v2, shows a factory picker on `platform.html`, and adds to the creator panel the reserve mint and a local check that a reveal matches the commitment before anything is signed.

Test the whole flow on Sepolia first (launch with a locked reveal and a reserve, reserve-mint, public mint, try a higher price, reveal), then repeat on mainnet.

## Gas-free mints (optional)

The platform can pay the network fee of mints so that buyers only pay the price. Buyers who sign in with Cartridge Controller (Face ID or a fingerprint passkey) then mint with one signature and no gas to think about.

How it works:

- **Paymaster:** a [SNIP-29](https://github.com/starknet-io/SNIPs/blob/main/SNIPS/snip-29.md) paymaster pays the fee, [AVNU](https://docs.avnu.fi/docs/paymaster) by default.
- **Server function:** `functions/api/sponsor.js` is a Cloudflare Pages Function. It holds the paymaster API key and forwards only one kind of transaction: `approve` + `mint` on a launchpad collection. It reads the chain first and checks that the collection is:
  - registered by one of your factories,
  - verified and not removed,
  - paid in STRK, with an approval of exactly `price × quantity`,
  - live, with enough supply left and within its wallet limit.

  It also checks that the buyer can pay and is not the collection's owner or payout wallet.
- **Wallet:** the buyer's wallet signs an *outside execution* (SNIP-9) of exactly those two calls, and the paymaster sends it.
- **Fallback:** if anything is off (a wallet that cannot sign it, a daily limit reached, credits used up), the site falls back to a normal transaction.

The function deploys with the site but stays off until it has a key. The site only uses it once `sponsorUrl` is set in `config.js`.

### 1. Get a paymaster key

1. Open [portal.avnu.fi](https://portal.avnu.fi) and connect the wallet that will own the key. A multisig is best, because anyone who can sign for it can manage the key.
2. Create an API key. The same key works on Sepolia (free, unlimited) and on mainnet (prepaid STRK credits).
3. On mainnet, **Add Credits**. Credits are the hard cap on what this can ever spend, so only add what you are ready to give away. The portal shows the burn rate and when the credits will run out.

### 2. Configure the Pages project

In the Cloudflare dashboard, open the Pages project (`starkquanta`) and go to **Settings**:

1. **Bindings:** create a KV namespace (for example `sponsor-limits`) and bind it as `SPONSOR_KV`. It keeps the daily limits. Without it, the function stays off.
2. **Variables and Secrets:** add the variables below for the **Production** environment. Add `AVNU_API_KEY` as a **Secret**, and never put it in the repository or in `config.js`.

| Variable | Value |
| --- | --- |
| `AVNU_API_KEY` (secret) | the key from the portal |
| `SPONSOR_FACTORIES` | the factory addresses, comma-separated: `0x058e6dde…` (v1), plus the v2 factory once it is live |
| `SPONSOR_NETWORK` | `mainnet` (default) or `sepolia`; it must match `network` in `config.js` |
| `SPONSOR_VERIFIED_ONLY` | `1` (default): only verified collections. `0`: every listed one |
| `SPONSOR_MIN_PRICE_STRK` | the smallest order (price × quantity) to sponsor, default `1` |
| `SPONSOR_PER_WALLET_DAY` | gas-free mints per wallet per UTC day, default `3` |
| `SPONSOR_TOTAL_DAY` | gas-free mints per UTC day for everyone, default `300` |
| `SPONSOR_MAX_FEE_STRK` | the largest network fee to pay for one mint, default `0.5` |
| `RPC_URL`, `PAYMASTER_URL` | optional overrides; the defaults are PublicNode and AVNU for the network |

Keep `SPONSOR_MIN_PRICE_STRK` high enough that faking demand costs more than it saves. Each mint pays the platform fee on at least that amount, so compare that fee with the per-mint network fee the portal shows. You can also add a Cloudflare rate-limiting rule for `/api/sponsor`.

### 3. Deploy and switch it on

1. Push to `main`. The Cloudflare workflow deploys `site/` and `functions/` together. Then open `https://starkquanta.com/api/sponsor`: it should answer `{"enabled":true,"network":"mainnet",…}`.
2. In `site/config.js`, set:

   ```js
   sponsorUrl: "/api/sponsor",
   ```

3. Push again. Verified collections now show **Network fee: Free · paid by StarkQuanta** in the mint panel and on the receipt.

To switch it off at once, clear `sponsorUrl` (the site stops using it), or delete `AVNU_API_KEY` (the function refuses everything).

### Test it on Sepolia first

Use a Cloudflare **Preview** environment with `SPONSOR_NETWORK=sepolia`, the Sepolia factory in `SPONSOR_FACTORIES`, and a `config.js` with `network: "sepolia"`. Sepolia credits are free. Mint once each with Ready, Braavos and Cartridge Controller.

The paymaster only works with accounts that support outside execution. A wallet that refuses the signature falls back to a normal transaction on the next click, so check which of your buyers' wallets actually get the gas-free path.
