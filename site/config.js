// =====================================================================
//  SITE CONFIGURATION — the only file you need to edit before deploying.
// =====================================================================
window.LPCONFIG = {
  // Name shown in the header, titles and footer.
  platformName: "STRK NFT Launch",

  // "mainnet" or "sepolia" (launch and test everything on Sepolia first!)
  network: "mainnet",

  // LaunchpadFactory contract address (see DEPLOYMENT.md).
  // Leave empty to show the site in preview mode ("Launching soon").
  factoryAddress: "",

  // Payment token: official STRK (same address on mainnet and sepolia).
  // The site refuses to mint on any collection whose payment token is different.
  paymentToken: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
  tokenSymbol: "STRK",
  tokenDecimals: 18,

  // Collection addresses pinned at the top of the home page (they must be launchpad
  // collections; hidden ones are skipped). Example: ["0x0123..."]
  featured: [],

  // Public JSON-RPC endpoints, tried in order with automatic failover.
  // For more reliability put a free endpoint from Alchemy / Infura / Chainstack FIRST.
  rpcUrls: {
    mainnet: [
      "https://api.zan.top/public/starknet-mainnet/rpc/v0_10",
      "https://starknet-rpc.publicnode.com",
      "https://rpc.starknet.lava.build",
    ],
    sepolia: [
      "https://api.zan.top/public/starknet-sepolia/rpc/v0_10",
      "https://starknet-sepolia-rpc.publicnode.com",
      "https://rpc.starknet-testnet.lava.build",
    ],
  },

  // IPFS gateways for metadata and images, tried in order (each must end with /).
  // A dedicated gateway (Pinata, Filebase, ...) placed FIRST makes images load much faster.
  ipfsGateways: [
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
    twitter: "",
    discord: "",
    source: "https://github.com/binharold/strknftlaunch",
  },
};
