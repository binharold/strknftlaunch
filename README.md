<div align="center">

<img src="previews/banner.png" alt="STRK NFT Launch — Starknet NFT Launchpad" width="100%" />

# STRK NFT Launch

**A permissionless, zero-custody NFT launchpad on Starknet.**  
Launch ERC-721 collections in minutes with no code and no approval queue — paid strictly in **STRK**, settling straight to creators in the same transaction.

<p>
  <a href="https://binharold.github.io/strknftlaunch/"><img src="https://img.shields.io/badge/Live%20Site-binharold.github.io-d9a756?style=for-the-badge&logo=githubpages&logoColor=161005" alt="Live Site" /></a>
  <a href="https://github.com/binharold/strknftlaunch/actions/workflows/pages.yml"><img src="https://img.shields.io/github/actions/workflow/status/binharold/strknftlaunch/pages.yml?branch=main&label=GitHub%20Pages&style=for-the-badge&logo=github" alt="GitHub Pages Deploy" /></a>
  <img src="https://img.shields.io/badge/Starknet-Cairo%202.18-ec796b?style=for-the-badge" alt="Starknet Cairo 2.18" />
  <img src="https://img.shields.io/badge/OpenZeppelin-4.0.1-38bdf8?style=for-the-badge" alt="OpenZeppelin Cairo 4.0.1" />
  <img src="https://img.shields.io/badge/Foundry%20Tests-105%20Passing-34d399?style=for-the-badge" alt="105 Foundry Tests" />
  <img src="https://img.shields.io/badge/E2E%20Checks-114%2B%20Passing-34d399?style=for-the-badge" alt="114+ E2E Checks" />
  <img src="https://img.shields.io/badge/Frontend-Zero%20Dependencies-0d1118?style=for-the-badge" alt="Zero Dependencies" />
</p>

[Live Site](https://binharold.github.io/strknftlaunch/) · [Interface Previews](#interface-previews) · [On-Chain Guarantees](#on-chain-guarantees) · [Architecture](#protocol-architecture) · [Deployment Guide](DEPLOYMENT.md) · [Security Notes](SECURITY.md)

</div>

---

## Live Site

- **Production URL:** **https://binharold.github.io/strknftlaunch/**
- **Zero-Build Static App:** Pure semantic HTML, vanilla CSS, self-hosted fonts, and zero-dependency ES modules (`site/`), protected by a strict `Content-Security-Policy` with zero `innerHTML` usage and zero third-party scripts.
- **Preview Mode vs. Live Mode:** Controlled solely via [`site/config.js`](site/config.js).
  - When `factoryAddress` is empty (`""`), the site automatically runs in **Preview Mode** so visitors can inspect the UI, walk through the 5-step collection launch wizard, and review the on-chain rules before contracts are deployed.
  - Once you deploy [`LaunchpadFactory`](contracts/src/launchpad_factory.cairo) and paste its address into `site/config.js`, pushing to `main` automatically deploys the live dApp via GitHub Pages.

---

## Interface Previews

| Explore & Discovery | Collection Mint Page |
| :---: | :---: |
| ![Home](previews/home-desktop.jpg) | ![Collection](previews/collection-desktop.jpg) |
| **5-Step Launch Wizard** | **Creator Management Panel** |
| ![Launch](previews/create-desktop.jpg) | ![Creator panel](previews/manage-desktop.jpg) |
| **Platform Admin Dashboard** | **Responsive Mobile Views** |
| ![Platform admin](previews/platform-desktop.jpg) | <img src="previews/home-mobile.jpg" width="190" alt="Home on mobile" /> <img src="previews/collection-mobile.jpg" width="190" alt="Collection on mobile" /> |

---

## Key Features

### For Creators
- **Permissionless Deployment:** Anyone can deploy an independent [`LaunchCollection`](contracts/src/launch_collection.cairo) owned solely by their wallet — no whitelist or manual review needed to go live.
- **Instant Revenue Settlement:** Every mint routes the creator share straight to the payout wallet in the same transaction; the contract never holds funds.
- **On-Chain Collection Profile:** Store collection description, avatar, banner, website, X, and Discord metadata directly on-chain (`data:` URI JSON) without relying on a backend.
- **Pre-Reveal & Irreversible Freeze:** Launch with shared placeholder metadata to prevent rarity sniping, reveal with `ipfs://<CID>/` when ready, and permanently lock metadata via `freeze_metadata`.
- **Live Controls:** Pause/resume sales, schedule a launch timestamp, adjust mint price (`> 0`), update wallet limits, change payout address/royalty (`<= 10%`), or reduce max supply.

### For Collectors
- **One-Transaction Minting:** Bundles an **exact-amount** STRK `approve` (`price * quantity`, never unlimited allowances) and `mint(quantity)` into a single Starknet wallet multicall.
- **Chain-Synced Countdowns:** Countdown timers derive directly from the Starknet block timestamp returned by `launch_info()`, preventing local clock skew.
- **On-Chain Gallery & Inspector:** Browse all minted tokens or filter by **Mine**, inspect token attributes and on-chain ownership, and verify contract addresses with one-click copy.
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

| Page | Purpose |
| :--- | :--- |
| [`index.html`](site/index.html) | Explore collections (`All` / `Live` / `Upcoming` / `Sold out`, *Verified only* toggle, search by name or `0x` address), featured spotlight, protocol telemetry, rules, and FAQ |
| [`collection.html`](site/collection.html) | Collection profile, live chain countdown, quantity picker, live creator/fee split bar, exact-amount `approve + mint` multicall, and on-chain NFT gallery (`All` / `Mine`) |
| [`create.html`](site/create.html) | 5-step launch wizard with live card & payout preview, strict field validation matching Cairo checks, and on-chain profile encoding |
| [`manage.html`](site/manage.html) | Creator control panel: pause/resume, schedule start, update price/wallet limits, reduce max supply, update payout/royalty, reveal & freeze metadata, edit profile |
| [`platform.html`](site/platform.html) | Platform owner dashboard: adjust fee for future collections, set platform treasury, toggle launch pause, verify or hide collections |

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
Requires [Scarb](https://docs.swmansion.com/scarb) `2.18.0` and [Starknet Foundry](https://foundry-rs.github.io/starknet-foundry) `0.64.0`:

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
contracts/                  Cairo 2.18 contracts (Scarb package "strknftlaunch")
  src/launchpad_factory.cairo
  src/launch_collection.cairo
  src/mocks.cairo           MockSTRK for Foundry tests only
  tests/test_launchpad.cairo
site/                       Static frontend published directly to GitHub Pages
  config.js                 Network, factoryAddress, RPCs, IPFS gateways & links
  assets/                   Self-hosted WOFF2 fonts, favicon, grain & OG cover
dev-tests/                  Playwright + starknet.js end-to-end test suite
previews/                   Hero banner and UI screenshots
.github/workflows/pages.yml Automated GitHub Pages deployment workflow
```

---

## Credits

- **Smart Contracts:** OpenZeppelin Contracts for Cairo `4.0.1`
- **Typography:** Space Grotesk, Plus Jakarta Sans, and JetBrains Mono (SIL Open Font License 1.1, self-hosted in `site/assets/fonts`)
