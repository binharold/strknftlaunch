// =====================================================================
//  SITE CONFIGURATION — the only file you need to edit before deploying.
// =====================================================================
window.LPCONFIG = {
  // Name shown in the header, titles and footer.
  platformName: "StarkQuanta",

  // Public address of the site (no trailing slash). Used for canonical links on
  // collection pages so search engines index one URL per collection.
  siteUrl: "https://starkquanta.com",

  // "mainnet" or "sepolia" (launch and test everything on Sepolia first!)
  network: "mainnet",

  // LaunchpadFactory contract address (see DEPLOYMENT.md).
  // Leave empty to show the site in preview mode ("Launching soon").
  factoryAddress: "0x058e6dde28cae9d047125a3878001afeaf93d8cb72100afd6edd4433e2131f58",

  // LaunchpadFactoryV2 address (trust pack: locked reveal, declared creator reserve,
  // price lock, auto-freeze). Empty = not deployed yet: everything keeps using the
  // factory above. Once set, NEW collections launch on v2 while every collection of
  // the factory above stays listed and mintable. See DEPLOYMENT.md, "Upgrade to v2".
  factoryV2Address: "",

  // Gas-free mints (optional): the platform pays the network fee of mints on verified
  // collections through a paymaster. Needs the server function in functions/api/sponsor.js
  // (Cloudflare Pages) with an AVNU API key; see DEPLOYMENT.md, "Gas-free mints".
  // Empty = off: every wallet pays its own network fee.
  sponsorUrl: "",

  // Payment token: official STRK (same address on mainnet and sepolia).
  // The site refuses to mint on any collection whose payment token is different.
  paymentToken: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
  tokenSymbol: "STRK",
  tokenDecimals: 18,

  // Collection addresses pinned at the top of the home page (they must be launchpad
  // collections; hidden ones are skipped). Example: ["0x0123..."]
  featured: ["0x0760206fcfac39ddfb4095c1206deb573a651ea8ebf6d0c23311a6f6a5c2ee9b"],

  // Official StarkQuanta Genesis collection. Leave "" until it is launched: the home page
  // then shows "Launching Soon". Once set, it shows "Mint Genesis →" linking to it.
  genesisCollection: "0x0760206fcfac39ddfb4095c1206deb573a651ea8ebf6d0c23311a6f6a5c2ee9b",

  // Public JSON-RPC endpoints, tried in order with automatic failover.
  // For launch day put a free endpoint from Alchemy / Infura / Chainstack FIRST
  // (restrict that key to your site's domain in the provider dashboard: it is public here).
  rpcUrls: {
    mainnet: [
      "https://starknet-rpc.publicnode.com",
      "https://api.zan.top/public/starknet-mainnet/rpc/v0_10",
      "https://starknet.api.onfinality.io/public",
    ],
    sepolia: [
      "https://starknet-sepolia-rpc.publicnode.com",
      "https://starknet-sepolia.drpc.org",
      "https://api.zan.top/public/starknet-sepolia/rpc/v0_10",
    ],
  },

  // IPFS gateways for metadata and images, tried in order (each must end with /).
  // A dedicated gateway (Pinata, Filebase, ...) placed FIRST makes images load much faster.
  ipfsGateways: [
    "https://ipfs.filebase.io/ipfs/",
    "https://gateway.pinata.cloud/ipfs/",
    // Fallbacks when Filebase/Pinata are busy or blocked in a region.
    "https://ipfs.io/ipfs/",
    "https://dweb.link/ipfs/",
  ],

  // Optional "View on marketplace" link in the token window.
  // {contract} and {id} are filled in automatically. Leave empty to hide the button.
  tokenUrlTemplate: "",

  explorer: {
    mainnet: "https://voyager.online",
    sepolia: "https://sepolia.voyager.online",
  },

  links: {
    twitter: "https://x.com/StarknetQuanta",
    discord: "",
    source: "https://github.com/binharold/strknftlaunch",
  },
};
