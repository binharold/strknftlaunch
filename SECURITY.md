# Security notes

> **The contracts have not been audited.** They are covered by 105 Starknet Foundry tests and the site by 114 end-to-end checks, but tests are not an audit. Launch with that in mind.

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

## Site design choices

- Static files only. There is no backend, no cookies, no analytics and no third-party scripts.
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

## Known limitations

- If a creator **lowers** the price between your approval and the mint landing, you pay the lower price, and the small difference stays approved to that collection. If a creator **raises** the price, your mint simply fails, because the approval is too small.
- Anyone can launch a collection with any name or artwork. That is what the **Unverified** warning is for: only trust the **Verified** badge, and check the creator's official channels.
- Profile images and token metadata live on IPFS or HTTPS. If the creator stops pinning them, they may stop loading. On-chain ownership is not affected.

## Operational checklist

- **Never commit private keys or seed phrases.** The `.gitignore` blocks `.env`, `*.key`, `*accounts*.json` and `snfoundry.toml`, but the real protection is not putting them in the repo folder at all.
- Deploy with a separate, low-balance `sncast` account. Pass your main wallet as `owner`; the deployer gets no rights.
- Double-check the platform treasury address before setting it: fees go there from the very next mint on.
- Keep unreleased artwork and metadata out of this public repository until reveal.
- Only verify a collection after confirming the creator on their official channels.
- Nobody from the platform will ever DM you or ask you to "validate" or "sync" your wallet: that is a scam.
