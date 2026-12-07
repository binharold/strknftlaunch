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

Required versions: **Scarb 2.18.0** and **Starknet Foundry 0.64.0** (`snforge` + `sncast`).
- Install guides: https://docs.swmansion.com/scarb and https://foundry-rs.github.io/starknet-foundry
- If you use asdf, `contracts/.tool-versions` pins both versions.

```bash
scarb --version      # scarb 2.18.0
sncast --version     # sncast 0.64.0
```

```bash
cd contracts
scarb --release build
snforge test         # expect: 105 passed, 0 failed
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

Write down both `class_hash` values. Built with Scarb 2.18.0 (release profile) they should be:

| Contract | Class hash |
|---|---|
| `LaunchCollection` | `0xf1ef0eabfd873912442fffb0b961fbc47996a71b555890cd78d6c477b622d2` |
| `LaunchpadFactory` | `0x3bba9367fbbe7baf924b8391e291a6445913cfb3c17ed2cf6a085782b5dc7a4` |

A different compiler version gives different hashes. That is fine; always use the hash `sncast` printed.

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
2. **Workers & Pages → Create → Pages → Connect to Git**, pick this repository.
3. Build settings: framework preset **None**, build command **empty**, build output directory **`site`**. Deploy.
4. In the new project: **Custom domains → Set up a custom domain** → `starkquanta.com`, then add `www.starkquanta.com` too. Cloudflare creates the DNS records itself because the domain is in the same account.
5. The site already uses `https://starkquanta.com` for canonical links, social previews (`og:` / `twitter:` tags), `site/sitemap.xml`, `site/robots.txt` and `siteUrl` in `site/config.js`. If you ever move to another domain, change it in those places.
6. If you put a domain-restricted RPC key in `site/config.js`, allow `starkquanta.com` in the provider's dashboard.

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

## Upgrades

The contracts are **not upgradeable**, by design. To ship a new collection version:
1. Declare the new class.
2. Deploy a new factory.
3. Point `config.js` at it.

Collections launched from the old factory keep working forever.
