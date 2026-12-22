<div align="center">

<img src="previews/banner.png" alt="StarkQuanta — Starknet NFT Launchpad" width="100%" />

# StarkQuanta

**A permissionless, zero-custody NFT launchpad on Starknet.**  
Launch ERC-721 collections in minutes with no code and no approval queue — paid strictly in **STRK**, settling straight to creators in the same transaction.

<p>
  <a href="https://starkquanta.com/"><img src="https://img.shields.io/badge/Live%20Site-starkquanta.com-ec796b?style=for-the-badge" alt="Live Site" /></a>
  <a href="https://github.com/binharold/strknftlaunch/actions/workflows/pages.yml"><img src="https://img.shields.io/github/actions/workflow/status/binharold/strknftlaunch/pages.yml?branch=main&label=GitHub%20Pages&style=for-the-badge&logo=github" alt="GitHub Pages Deploy" /></a>
  <img src="https://img.shields.io/badge/Starknet-Cairo%202.22-ec796b?style=for-the-badge" alt="Starknet Cairo 2.22" />
  <img src="https://img.shields.io/badge/OpenZeppelin-4.0.1-38bdf8?style=for-the-badge" alt="OpenZeppelin Cairo 4.0.1" />
  <img src="https://img.shields.io/badge/Foundry%20Tests-105%20Passing-34d399?style=for-the-badge" alt="105 Foundry Tests" />
  <a href="https://github.com/binharold/strknftlaunch/actions/workflows/ci.yml"><img src="https://github.com/binharold/strknftlaunch/actions/workflows/ci.yml/badge.svg" alt="Cairo and browser tests" /></a>
  <img src="https://img.shields.io/badge/Frontend-Zero%20Dependencies-0d1118?style=for-the-badge" alt="Zero Dependencies" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0d1118?style=for-the-badge" alt="MIT License" /></a>
</p>

[Live Site](https://starkquanta.com/) · [Creator Guide](https://starkquanta.com/guide) · [Interface Previews](#interface-previews) · [On-Chain Guarantees](#on-chain-guarantees) · [Architecture](#protocol-architecture) · [Deployment Guide](DEPLOYMENT.md) · [Security Notes](SECURITY.md)

</div>

---

## Live Site

- **Production URL:** **https://starkquanta.com/** (Cloudflare Pages; a mirror stays at https://binharold.github.io/strknftlaunch/ and points search engines to the main domain with canonical tags)
- **Zero-Build Static App:** Pure semantic HTML, vanilla CSS, self-hosted fonts, and zero-dependency ES modules (`site/`), protected by a strict `Content-Security-Policy` with zero `innerHTML` usage. The only third-party script is the Cloudflare Web Analytics beacon, which Cloudflare adds on starkquanta.com.
- **Collection Share Cards:** On Cloudflare Pages, [`functions/collection.js`](functions/collection.js) gives link-preview bots (X, Telegram, Discord…) the name, price and artwork of the shared collection. Visitors always get the static page.
- **Preview Mode vs. Live Mode:** Controlled solely via [`site/config.js`](site/config.js).
  - When `factoryAddress` is empty (`""`), the site automatically runs in **Preview Mode** so visitors can inspect the UI, walk through the 5-step collection launch wizard, and review the on-chain rules before contracts are deployed.
  - Once you deploy [`LaunchpadFactory`](contracts/src/launchpad_factory.cairo) and paste its address into `site/config.js`, pushing to `main` deploys the GitHub Pages mirror, and Cloudflare Pages through [`cloudflare-pages.yml`](.github/workflows/cloudflare-pages.yml) (Direct Upload with a pinned Wrangler; needs the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets).

### Starknet Mainnet deployment

| Item | Value |
| :--- | :--- |
| `LaunchpadFactory` (live) | [`0x058e6dde28cae9d047125a3878001afeaf93d8cb72100afd6edd4433e2131f58`](https://voyager.online/contract/0x058e6dde28cae9d047125a3878001afeaf93d8cb72100afd6edd4433e2131f58) |
| `LaunchCollection` class hash | [`0x02ace50032baaf712ad889031861b552b24068ec01dff9e581d3e368abcbbb29`](https://voyager.online/class/0x02ace50032baaf712ad889031861b552b24068ec01dff9e581d3e368abcbbb29) |
| `LaunchpadFactory` class hash | [`0x03bea45a3ec95f065a0ff596ae9f35c6d5d0535b7bbd8ed3981aba6827fb15e2`](https://voyager.online/class/0x03bea45a3ec95f065a0ff596ae9f35c6d5d0535b7bbd8ed3981aba6827fb15e2) |
| Payment token | STRK `0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d` |
| Platform fee | 5% (`500` bps, hard cap 10%) |
| Toolchain | Scarb `2.22.0` (Sierra `1.10.0`), Starknet Foundry `0.65.0`, OpenZeppelin Cairo `4.0.1` |

Both class hashes are reproducible: `scarb --release build` with Scarb 2.22.0 on this repository gives exactly these values, and the source is verified on Voyager.

---

## Interface Previews

| Explore & Discovery | Collection Mint Page |
| :---: | :---: |
| ![Home](previews/home-desktop.jpg) | ![Collection](previews/collection-desktop.jpg) |
| **5-Step Launch Wizard** | **Creator Studio (IPFS & Metadata)** |
| ![Launch](previews/create-desktop.jpg) | ![Creator Studio](previews/tools-desktop.jpg) |
| **Creator Management Panel** | **Platform Admin Dashboard** |
| ![Creator panel](previews/manage-desktop.jpg) | ![Platform admin](previews/platform-desktop.jpg) |
| **Mobile Explore** | **Mobile Collection** |
| <img src="previews/home-mobile.jpg" width="190" alt="Home on mobile" /> | <img src="previews/collection-mobile.jpg" width="190" alt="Collection on mobile" /> |

---

## Key Features

### For Creators
- **Permissionless Deployment:** Anyone can deploy an independent [`LaunchCollection`](contracts/src/launch_collection.cairo) owned solely by their wallet — no whitelist or manual review needed to go live.
- **Built-in Creator Studio ([`tools.html`](site/tools.html) + [`ipfs-tools.js`](site/ipfs-tools.js)):** Client-side Pinata IPFS uploader (`sessionStorage`-scoped JWT), zero-API-key offline `metadata/1..N` PKZIP builder (no `.json` suffix), live reveal/URI verifier with `.json` extension trap detection, and STRK launch economics calculator.
- **Generative Layer Builder ([`generative.js`](site/generative.js), `tools.html#gen`):** Choose a folder of trait layers (one subfolder per layer, HashLips-style `Trait#weight.png` names, `None` for an empty slot) and the browser builds the whole collection: seeded weighted picks with no two NFTs alike, canvas compositing in PNG or WebP, a live preview and rarity table, content-hashed image names (safe to upload before a hidden reveal), `metadata/1..N` with attributes, and one-click Pinata upload or ZIP download. Same layers + seed = same collection.
- **Provably Fair Genesis Reveal:** The StarkQuanta Genesis mode shuffles the 3,333 post-quantum rarity tiers with a deterministic SHA-256 counter-mode generator seeded by the hash of Starknet block B + 100, where B is the sell-out block or the block where the supply is cut to the minted count, a rule announced before the public mint (rejection sampling, no modulo bias), keeps `unrevealed.json` as a separate download so it never sits next to `metadata/`, and lets anyone recompute any token's tier with **Verify Token ID**.
- **Smart Launch Wizard ([`create.html`](site/create.html)):** Auto-saved `sessionStorage` draft, inline Pinata image uploaders, live URI verification before deployment, and one-click deep links pre-filled straight from Creator Studio.
- **Instant Revenue Settlement:** Every mint routes the creator share straight to the payout wallet in the same transaction; the contract never holds funds.
- **On-Chain Collection Profile:** Store collection description, avatar, banner, website, X, and Discord metadata directly on-chain (`data:` URI JSON) without relying on a backend.
- **Pre-Reveal & Irreversible Freeze:** Launch with shared placeholder metadata to prevent rarity sniping, verify & reveal with `ipfs://<CID>/` from [`manage.html`](site/manage.html) (plus one-click mint link copy), and permanently lock metadata via `freeze_metadata`.
- **Live Controls:** Pause/resume sales, schedule a launch timestamp, adjust mint price (`> 0` on-chain; the site asks for at least `0.1 STRK`), update wallet limits, change payout address/royalty (`<= 10%`, read back via ERC-2981 `royalty_info`, unusable receivers refused), or reduce max supply.
- **Owner First Mint (#1):** One atomic multicall that unlocks the sale if needed, buys token #1 at the full price with an exact approval, and restores the previous pause/start lock, so nobody can mint in between.

### For Collectors
- **Discovery, Search & Sorting:** Filter drops by status (`All` / `Live` / `Upcoming` / `Sold out`), toggle *Verified only*, search by name or `0x` address, and sort by newest, price (`Low → High` / `High → Low`), or most minted.
- **One-Transaction Minting:** Bundles an **exact-amount** STRK `approve` (`price * quantity`, never unlimited allowances) and `mint(quantity)` into a single Starknet wallet multicall, with a one-tap **Max** quantity button and Sepolia STRK faucet link on low balance.
- **Chain-Synced Countdowns:** Countdown timers derive directly from the Starknet block timestamp returned by `launch_info()`, preventing local clock skew.
- **On-Chain Gallery & Inspector:** Browse all minted tokens or filter by **Mine**, step across tokens using **Prev / Next** controls or arrow keys (`←` / `→`), inspect attributes & ownership, share collection links, or jump straight to Voyager.
- **Explicit Trust Signals:** Clear `Verified`, `Unverified`, and `Removed` badges protect buyers against copycats while keeping underlying Starknet contracts unstoppable.

---

## On-Chain Guarantees

These constraints are enforced inside Cairo smart contracts — neither creators nor the platform owner can override them.

| Guarantee | Enforcement Rule |
| :--- | :--- |
| **Paid STRK Mints Only** | `mint_price` must always be `> 0` and settled exclusively in the factory-locked STRK token. |
| **No Free Mint / No Airdrop** | There is no `owner_mint` or airdrop entry point. Creators pay the exact same mint price as collectors. |
| **Locked Fee (`<= 10%`)** | Each collection snapshots `platform_fee_bps` (`500` = 5% default, max `1000` = 10%) at creation. Later platform fee updates only affect *new* collections. |
| **Fee-Inclusive Pricing** | Collectors pay `price * quantity`. The platform fee is deducted from that total, not added on top. |
| **Supply Can Only Decrease** | Creators can lower `max_supply` (down to `total_minted`) via `reduce_max_supply`, but can never raise it. |
| **Royalty Capped at 10%** | ERC-2981 default royalty cannot exceed `1000` bps (`10%`), enforced in both constructor and `set_royalty`. |
| **Zero Contract Custody** | Payments transfer atomically from buyer to platform treasury and creator treasury during `mint`. Contracts hold `0` STRK. |
| **Non-Upgradeable Contracts** | Neither `LaunchpadFactory` nor `LaunchCollection` contains proxy/upgrade hooks; two-step ownership protects admin transfers. |

---

## Protocol Architecture

```mermaid
flowchart LR
    Creator["Creator Wallet"] -->|"create_collection(params)"| Factory["LaunchpadFactory (On-Chain Registry)"]
    Factory -->|"deploy_syscall + snapshot fee_bps"| Collection["LaunchCollection (ERC-721 + ERC-2981)"]
    Buyer["Collector Wallet"] -->|"approve(exact STRK) + mint(qty)"| Collection
    Collection -->|"platform_fee (<= 10%)"| PlatformTreasury["Platform Treasury"]
    Collection -->|"creator_share (90%+)"| CreatorTreasury["Creator Payout Wallet"]
    Collection -->|"mint tokens #1..#N"| Buyer
```

### `LaunchpadFactory` ([`launchpad_factory.cairo`](contracts/src/launchpad_factory.cairo))
- **`create_collection(params)`** — Validates parameters, deploys a deterministic `LaunchCollection` owned by `caller`, and indexes it immediately.
- **Paginated Registry Views** — `collection_count`, `collection_at`, `collections_page`, `creator_collection_count`, `creator_collection_at`, `is_collection`, `collection_entry`, `platform_info`.
- **Platform Admin (Scoped)** — `set_platform_fee_bps` (new collections only), `set_platform_treasury`, `set_verified`, `set_hidden`, `set_creation_paused`. **Zero power over existing collections**: cannot mint, move funds, change prices, or edit metadata.

### `LaunchCollection` ([`launch_collection.cairo`](contracts/src/launch_collection.cairo))
- **Standards:** OpenZeppelin Cairo `4.0.1` ERC-721, ERC-2981, SRC5, and `OwnableTwoStep`.
- **Batch Minting:** `mint(quantity)` checks `sale_active`, `mint_start`, per-tx cap (`20`), `max_per_wallet`, and `max_supply` before sequential minting (`#1..max_supply`) and atomic STRK payout splitting.
- **Single-Call State Read:** `launch_info()` returns supply, price, token, sale flags, chain `now`, fee, royalty, owner, treasury, and factory in one RPC call.
- **Metadata Lifecycle:** Returns `unrevealed_uri` prior to reveal; after `reveal(base_uri)` (requiring a trailing `/`), token `N` resolves to `base_uri + N` (e.g., `ipfs://<CID>/7`, files named `1`, `2`, `3`… with no `.json` extension). Calling `freeze_metadata()` locks URIs permanently.

---

## Pages & Trust Model

The community pages read public Starknet data directly. Creator identity is the wallet recorded at launch. A transfer of collection ownership does not change that attribution. Analytics sums the actual STRK amounts and platform fees recorded in each `Minted` event. Unique minters count distinct purchasing wallets, which can differ from current owners. Missing event pages produce a partial report. The activity feed displays the latest 50 events and refreshes every 30 seconds while visible.

| Page | Purpose |
| :--- | :--- |
| [My NFTs](site/portfolio.html) | Current holdings across visible collections, with a cancellable full scan for older tokens and direct links to individual NFTs |
| [Creator profile](site/creator.html) | Public collection showcase by original creator wallet (`?a=0x…`) |
| [Analytics](site/analytics.html) | Primary sales, platform fees, net payouts and unique minters by creator (`?a=0x…`) |
| [Activity](site/activity.html) | Recent launches from the registry and confirmed mint events, filterable by type |
| [Custom Rarity](site/tools.html#rarity) | Build a reproducible distribution from tier counts, image URIs and a creator-selected seed. Export numbered metadata files for reveal. |
| [`index.html`](site/index.html) | Explore collections (`All` / `Live` / `Upcoming` / `Sold out`, *Verified only* toggle, search by name or `0x` address, sort by newest/price/mints), featured spotlight, protocol telemetry, rules, and FAQ |
| [`collection.html`](site/collection.html) | Collection profile, Share & Voyager quick actions, live chain countdown, `Max` quantity picker, Sepolia faucet helper, live split bar, `approve + mint` multicall, and NFT gallery (`All` / `Mine` + Prev/Next modal) |
| [`create.html`](site/create.html) | 5-step launch wizard with auto-saved draft, inline Pinata IPFS uploaders, live URI verification, query-param pre-fill, live card & payout preview, and on-chain profile encoding |
| [`tools.html`](site/tools.html) | Creator Studio ([`ipfs-tools.js`](site/ipfs-tools.js), [`generative.js`](site/generative.js)): client-side Pinata IPFS uploader, Generative Layer Builder (trait layers → unique images + metadata with attributes), offline extensionless `metadata/1..N` PKZIP builder, seeded provably fair Genesis shuffle with **Verify Token ID**, live reveal URI verifier (catches `.json` traps), and STRK economics calculator |
| [`manage.html`](site/manage.html) | Creator control panel: copy mint link, pause/resume, schedule start, atomic owner first mint (#1), update price/wallet limits, reduce max supply, update payout/royalty, live-verify reveal URIs & freeze metadata, edit profile |
| [`platform.html`](site/platform.html) | Platform owner dashboard: adjust fee for future collections, set platform treasury, toggle launch pause, verify or hide collections |
| [`404.html`](site/404.html) + SEO/PWA | Custom 404 fallback page paired with [`robots.txt`](site/robots.txt), [`sitemap.xml`](site/sitemap.xml), and [`manifest.webmanifest`](site/manifest.webmanifest) |

**Trust Enforcement on the Frontend:**
- **Verified:** Platform owner confirmed creator identity on official channels.
- **Unverified:** Displayed with an explicit warning banner — permissionless deployment means anyone can copy names or artwork.
- **Removed:** Hidden from discovery lists and blocked from minting on this UI (on-chain contract remains immutable).
- The site refuses to interact with any address not registered in `LaunchpadFactory` (`is_collection`) or using any payment token other than STRK.
- Admin panels deliberately omit ownership transfer and renounce actions.

---

## Quick Start & Testing

### 1. Local Static Preview
No build step or bundler is required:

```bash
python3 -m http.server -d site 8080
```

Then open `http://localhost:8080`.

### 2. Smart Contracts (Scarb + Starknet Foundry)
Requires [Scarb](https://docs.swmansion.com/scarb) `2.22.0` (Sierra `1.10.0`) and [Starknet Foundry](https://foundry-rs.github.io/starknet-foundry) `0.65.0`, pinned in [`contracts/.tool-versions`](contracts/.tool-versions):

```bash
cd contracts
scarb --release build     # Compiles Sierra + CASM to target/release/
snforge test              # Runs 105 Starknet Foundry unit & integration tests
```

### 3. End-to-End Site Tests (Playwright + starknet.js)
Playwright exercises every page against a mocked Starknet RPC node, wallet provider, and IPFS gateway while validating selectors and calldata encoding:

```bash
cd contracts && scarb --release build && cd ..
cd dev-tests && npm install && npx playwright install chromium && node site-test.mjs
```

---

## Deployment & Security

- **Deploying to Sepolia / Mainnet:** Follow **[DEPLOYMENT.md](DEPLOYMENT.md)** to declare both contract classes with `sncast`, deploy `LaunchpadFactory`, update `factoryAddress` in [`site/config.js`](site/config.js), and publish live via GitHub Pages.
- **Security Posture:** Review **[SECURITY.md](SECURITY.md)** for contract safety invariants, CSP architecture, known limitations, and operational checklists. *Note: contracts are thoroughly tested but have not undergone a formal third-party audit.*

---

## Repository Structure

```text
contracts/                  Cairo 2.22 contracts (Scarb package "strknftlaunch")
  src/launchpad_factory.cairo
  src/launch_collection.cairo
  src/mocks.cairo           MockSTRK for Foundry tests only
  tests/test_launchpad.cairo
site/                       Static frontend published directly to GitHub Pages
  config.js                 Network, factoryAddress, RPCs, IPFS gateways & links
  ipfs-tools.js             PKZIP builder, Pinata uploader & reveal verifier
  tools.html / tools.js     Creator Studio page (generative.js: Generative Layer Builder)
  404.html, robots.txt,     Custom fallback, search indexing & PWA manifest
  sitemap.xml, *.webmanifest
  assets/                   Self-hosted WOFF2 fonts, favicon, grain & OG cover
functions/                  Cloudflare Pages Function: share cards for collection links
dev-tests/                  Playwright + starknet.js end-to-end test suite
previews/                   Hero banner and UI screenshots
.github/workflows/          pages.yml (GitHub Pages mirror) and cloudflare-pages.yml (starkquanta.com)
LICENSE                     MIT
```

---

## Credits

- **License:** [MIT](LICENSE)
- **Smart Contracts:** OpenZeppelin Contracts for Cairo `4.0.1`
- **Typography:** Space Grotesk, Plus Jakarta Sans, and JetBrains Mono (SIL Open Font License 1.1, self-hosted in `site/assets/fonts`)
