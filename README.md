# STRK NFT Launch

A permissionless NFT launchpad for **Starknet**. Anyone can launch an ERC-721 collection in a few minutes, with no code and no approval queue. Every mint is **paid in STRK** and settles straight to the creator's wallet in the same transaction, with a small platform fee taken on the way.

- **Site:** https://binharold.github.io/strknftlaunch/ (after GitHub Pages is enabled; see [DEPLOYMENT.md](DEPLOYMENT.md))
- **Contracts:** Cairo 2.18 · OpenZeppelin Cairo 4.0.1 · 105 Starknet Foundry tests
- **Site:** static HTML/CSS/JS, no build step, no dependencies, strict Content-Security-Policy

| Home | Collection page |
|---|---|
| ![Home](previews/home-desktop.jpg) | ![Collection](previews/collection-desktop.jpg) |
| **Launch a collection** | **Creator panel** |
| ![Launch](previews/create-desktop.jpg) | ![Creator panel](previews/manage-desktop.jpg) |
| **Platform admin** | **Mobile** |
| ![Platform admin](previews/platform-desktop.jpg) | <img src="previews/home-mobile.jpg" width="200" alt="Home on mobile"> <img src="previews/collection-mobile.jpg" width="200" alt="Collection on mobile"> |

---

## Rules (enforced on-chain)

These are not site settings; the contracts refuse anything else.

1. **Paid mints only, in STRK.** The mint price must be greater than 0. There is no free mint, no airdrop and no allowlist: the creator pays to mint like everyone else.
2. **Platform fee is fixed at launch.** Each collection stores the fee that applied when it was created (5% by default). Changing the platform fee later only affects *new* collections. The fee can never exceed **10%**.
3. **The fee is part of the price, not on top.** A buyer pays exactly `price × quantity`; the creator receives that minus the fee.
4. **Supply can only go down.** A creator can reduce the max supply (never below what is already minted) but never increase it.
5. **Royalty is capped at 10%** (ERC-2981, for marketplaces that honor it).
6. **Metadata can be frozen forever.** After `freeze_metadata`, nobody (not the creator, not the platform) can change the token URIs again.

## How it works

```
                 create_collection(params)
   Creator ───────────────────────────────────► LaunchpadFactory
                                                  │  validates params, deploys
                                                  ▼
                                            LaunchCollection  (creator = owner)
                                                  │
   Buyer ── approve(STRK, exact amount) + mint(qty) ──┘
                                                  │ transfer_from(buyer → platform treasury, fee)
                                                  │ transfer_from(buyer → creator treasury, rest)
                                                  ▼
                                               NFTs #1, #2, … to the buyer
```

### `LaunchpadFactory` (one per platform)
- `create_collection(params)` - anyone can call it. It deploys a new `LaunchCollection` owned by the caller and lists it in the on-chain registry immediately.
- Registry views: `collection_count`, `collection_at`, `collections_page`, `creator_collection_at`, `is_collection`, `collection_entry`, `platform_info`.
- Platform owner only: `set_platform_fee_bps` (≤ 10%, new collections only), `set_platform_treasury`, `set_verified` (badge), `set_hidden` (removes scams from the site), `set_creation_paused` (emergency switch against spam).
- The platform has **no power over collections**: it cannot mint, move funds, change prices or edit metadata.

### `LaunchCollection` (one per launched collection)
- ERC-721 + ERC-2981 + SRC5, two-step ownership.
- `mint(quantity)`: checks that the sale is active, that the start time has passed, and the per-transaction limit (20), the wallet limit and the supply. Then it mints and collects payment.
- Creator only:
  - Sale: `set_sale_active`, `set_mint_start`.
  - Price and limits: `set_mint_price` (> 0), `set_max_per_wallet`, `reduce_max_supply`.
  - Payouts: `set_treasury`, `set_royalty`.
  - Metadata: `set_contract_uri`, `set_unrevealed_uri`, `reveal`, `freeze_metadata`.
- `launch_info()` returns everything the site needs in one call, including the chain's current timestamp (so countdowns do not depend on the visitor's clock).
- Token metadata:
  - Before reveal, every token returns the same placeholder JSON.
  - After `reveal(base_uri)`, token `N` returns `base_uri + N`. For example, `ipfs://<CID>/` + `7`. Files are named `1`, `2`, `3`, … with no `.json` extension.

## Site pages

| Page | What it does |
|---|---|
| `index.html` | Explore collections (all / live / upcoming / ended, *Verified only* filter, search by name or address), featured strip, rules, FAQ |
| `collection.html?c=0x…` | Mint page: profile, live countdown, quantity picker, fee breakdown, exact-amount approve + mint in one transaction, on-chain gallery (All / Mine) |
| `create.html` | 5-step launch form with live preview and per-mint breakdown; the profile (description, images, links) is stored on-chain as a `data:` JSON |
| `manage.html` | Creator panel: pause/resume, start time, price, wallet limit, reduce supply, payout wallet, royalty, placeholder, reveal, freeze, profile |
| `platform.html` | Platform admin: fee for new collections, treasury, pause new launches, verify / remove collections |

Trust model on the site:
- **Unverified** collections show a warning. Anyone can launch, so anyone can copy a name or artwork.
- **Verified** means the platform owner checked the creator's identity on their official channels.
- **Removed** collections disappear from lists, and minting through the site is disabled.

The site only works with collections that the factory registry knows, that are not hidden, and whose payment token is STRK.

Admin panels deliberately do **not** offer ownership transfer or renounce.

## Repository layout

```
contracts/              Cairo contracts (Scarb package "strknftlaunch")
  src/launchpad_factory.cairo
  src/launch_collection.cairo
  src/mocks.cairo       MockSTRK, used by tests only (never deployed)
  tests/test_launchpad.cairo
site/                   The website (deployed as-is)
  config.js             The only file to edit before going live
dev-tests/              End-to-end tests of the site (fake chain, wallet and IPFS)
previews/               Screenshots used in this README
.github/workflows/      GitHub Pages deployment of ./site
```

## Development

### Contracts

Requires [Scarb](https://docs.swmansion.com/scarb) 2.18.0 and [Starknet Foundry](https://foundry-rs.github.io/starknet-foundry) 0.64.0.

```bash
cd contracts
scarb --release build     # Sierra + CASM in target/release
snforge test              # 105 tests
```

### Site

No build step: open `site/index.html` through any static server, for example `python3 -m http.server -d site 8080`.

End-to-end tests (114 checks): Playwright drives every page against a fake Starknet node, a fake wallet and a fake IPFS gateway. The calldata the site sends is cross-checked against starknet.js encoding with the real compiled ABIs.

```bash
cd contracts && scarb --release build && cd ..
cd dev-tests && npm install && npx playwright install chromium && node site-test.mjs
```

## Deploying

See **[DEPLOYMENT.md](DEPLOYMENT.md)**: declare the two classes, deploy the factory, put its address in `site/config.js`, and enable GitHub Pages. Test everything on Sepolia first.

## Credits

Fonts: Space Grotesk, Plus Jakarta Sans and JetBrains Mono, all under the SIL Open Font License 1.1, self-hosted in `site/assets/fonts`.

## Security

See **[SECURITY.md](SECURITY.md)**. The contracts have an extensive test suite but have **not been audited**.
