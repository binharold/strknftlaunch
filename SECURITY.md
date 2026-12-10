# Security notes

> **The contracts have not been audited.** They are covered by 147 Starknet Foundry tests and the site by 261 end-to-end checks, but tests are not an audit. Launch with that in mind.

## Reporting a problem

Please do **not** open a public issue for a vulnerability. Use GitHub's private reporting instead: **Security → Report a vulnerability** on this repository.

## Who can do what

| Actor | Can | Cannot |
|---|---|---|
| **Anyone** | Launch a collection, mint (paid in STRK) | Mint for free, mint above the supply, wallet or per-transaction limits, or before the start time |
| **Creator** (collection owner) | Pause or resume, set start time, change price (> 0), wallet limit, payout wallet, royalty (≤ 10%), reduce supply, edit profile and placeholder, reveal, freeze metadata | Mint for free, airdrop, raise the supply, change the platform fee, edit metadata after freezing |
| **Platform owner** (factory owner) | Set the fee for **new** collections (≤ 10%), change the platform treasury, verify or remove collections on the site, pause new launches | Touch existing collections: no minting, no moving funds, no price or metadata changes, no changing their fee |

"Remove" is a flag in the factory registry that the site respects: the collection disappears from lists, and minting through this site is disabled. The contract itself keeps existing on-chain.

## Contract design choices

- **Payment token is fixed.** STRK is set once in the factory and copied into each collection; nobody can change it.
- **Fee is frozen per collection.** It is stored in the collection at creation, so the platform can never raise the fee on a collection that is already live.
- **Checks, effects, then payments.** `mint` validates everything and updates counters before calling the token. Tokens are minted with `mint`, not `safe_mint`, so no code of the buyer runs during the mint. If either `transfer_from` fails, the whole transaction reverts, NFTs included.
- **Payout addresses are validated.** A treasury cannot be zero, the token, the factory, the collection itself or another launchpad collection.
- **Parameters are validated twice.** The factory checks them before deploying (clear errors), and the collection constructor checks them again.
- **Two-step ownership.** Ownership moves only when the new owner accepts. The site's panels do not offer transfer or renounce at all.
- **No upgradeability.** The code you read on Voyager is the code that runs.

### v2 collections (`LaunchCollectionV2`)

The rows above describe v1. A v2 creator additionally:

- **can** mint for free, but only the reserve declared at launch (at most 10% of supply, public through `trust_info()`), with `reserve_mint`; their owner and payout wallets can only mint from that reserve, paid or not;
- **cannot** reveal any folder other than the one committed at launch (when a commitment was set), raise the price once a public mint has happened, or change metadata more than 7 days after the reveal.

The reveal commitment is `sha256` of the folder URI's UTF-8 bytes (`core::sha256`). It hides the folder until the reveal, but a guessable URI could be brute-forced; IPFS CIDs are not guessable. The v2 factory knows the v1 registry (`legacy_factory`), so neither factory's collections nor the v1 factory can be used as a payout address.

## Site design choices

- Static files, plus one optional server function for gas-free mints (`functions/api/sponsor.js`, off unless configured; see below). No cookies, no analytics and no third-party scripts.
- Strict Content-Security-Policy:
  - Scripts and styles only from the site itself, no inline scripts.
  - `form-action 'none'`, `frame-ancestors 'none'` (in `_headers` / `vercel.json`).
- No `innerHTML`: all on-chain and IPFS text is inserted as plain text. Links from metadata are only shown if they are `https://`.
- The site only lets you mint on a collection that:
  - the factory registry knows,
  - is not removed,
  - and uses STRK as its payment token.
- The approval is for the **exact amount** (`price × quantity`) and is sent in the same transaction as the mint. No unlimited allowances are ever requested.
- Countdowns use the chain's own timestamp, not the visitor's clock.
- The launch form and creator panel ask for a price of at least **0.1 STRK**. The contract only requires `> 0`, so a dust price (1 wei) would be a free mint in all but name with a 0 platform fee; collections that do this through a direct contract call can be removed from the site.
- The royalty panel reads the live receiver and rate through ERC-2981 `royalty_info`, never a guess, and refuses receivers that could never spend royalties: `0x0`, the collection itself, the STRK token and the factory.
- The owner first mint (#1) is one atomic multicall (unlock if needed → exact approval → `mint(1)` → restore the lock). It is a normal paid mint at the full price, and nobody can mint in between.
- `_headers` serves every `.js` and `.css` file with `max-age=0, must-revalidate`, so a fixed script or a new `config.js` reaches every visitor right after a deploy (set Cloudflare's Browser Cache TTL to *Respect Existing Headers*).

### Gas-free mints (`functions/api/sponsor.js`)

When it is configured, a Cloudflare Pages Function has a SNIP-29 paymaster (AVNU) pay the network fee of mints. Its paymaster API key is a server secret: it is never sent to the browser or written into any site file (an E2E check enforces this).

- **One shape only.** It sponsors `approve(STRK, collection, amount)` followed by `collection.mint(qty)`, and nothing else: no third call, no other token, no other spender.
- **Checked on-chain before forwarding:**
  - one of the configured factories registered the collection (`is_collection`);
  - the collection is verified (configurable) and not removed;
  - it is paid in STRK and the amount is exactly `price × qty`, with `qty` from 1 to 20;
  - the sale is live, there is enough supply left and the wallet limit is respected;
  - the buyer holds the amount and is not the collection's owner or payout wallet.
- **Floors and caps:**
  - orders under `SPONSOR_MIN_PRICE_STRK` (1 STRK by default) are refused;
  - an estimated fee above `SPONSOR_MAX_FEE_STRK` (0.5 STRK) is refused;
  - each wallet gets 3 gas-free mints per UTC day and everyone together gets 300 (configurable).
- **SNIP-29 typed-data check, twice:** the server re-checks the paymaster's answer, and the browser re-checks it before asking the wallet to sign. The calls must be exactly the ones sent, on this network, with nothing added (no fee transfer in sponsored mode). Before executing, the server re-runs every check on the typed data the wallet signed.
- **Bounded cost:** paymaster credits are prepaid, so the most this can spend is what is on the key. The daily limits live in Workers KV, which is eventually consistent, so a burst can go slightly past them; the credits remain the hard limit.
- **Remaining risk:** a sponsored mint can still revert if the sale sells out or pauses between the check and the transaction, and the network fee is spent anyway. Someone can also spread mints over many wallets to use up the daily total. Each of those mints still pays the full price and the platform fee, so set the minimum order and the daily total to match the credits you are ready to spend.
- **Fallback:** if a wallet refuses to sign an outside execution, or the paymaster is unavailable, the buyer pays the network fee as before. The site never retries a refused or failed gas-free attempt on its own: the next press of Mint is a normal transaction.

## Known limitations

- If a creator **lowers** the price between your approval and the mint landing, you pay the lower price, and the small difference stays approved to that collection. If a creator **raises** the price, your mint simply fails, because the approval is too small.
- Anyone can launch a collection with any name or artwork. That is what the **Unverified** warning is for: only trust the **Verified** badge, and check the creator's official channels.
- Profile images and token metadata live on IPFS or HTTPS. If the creator stops pinning them, they may stop loading. On-chain ownership is not affected.
- Token IDs are minted in order (#1, #2, …). If reveal metadata exists before the mint ends, whoever sees it can target the rare IDs. For tiered drops, build the metadata only after the sell-out with a seed announced in advance (the StarkQuanta Genesis mode in Creator Studio does this; see DEPLOYMENT.md).

## Operational checklist

- **Never commit private keys or seed phrases.** The `.gitignore` blocks `.env`, `.env.*`, `*.key`, `*.pem`, `*accounts*.json` and `snfoundry.toml`, but the real protection is not putting them in the repo folder at all.
- Deploy with a separate, low-balance `sncast` account. Pass your main wallet as `owner`; the deployer gets no rights.
- Double-check the platform treasury address before setting it: fees go there from the very next mint on.
- Keep unreleased artwork and metadata out of this public repository until reveal. Never upload reveal metadata to IPFS before the mint ends: pinned content is public and can be found.
- Use a Pinata key limited to pinning, and revoke it after the uploads.
- Only verify a collection after confirming the creator on their official channels.
- Nobody from the platform will ever DM you or ask you to "validate" or "sync" your wallet: that is a scam.
