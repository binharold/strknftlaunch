// StarkQuanta — permissionless NFT launchpad contracts for Starknet.
pub mod launch_collection;
pub mod launchpad_factory;
// v2 "trust pack": locked reveal, declared creator reserve, price lock, auto-freeze.
// v1 above is unchanged (it is the code deployed on mainnet).
pub mod launch_collection_v2;
pub mod launchpad_factory_v2;
// Mock STRK token used only in tests (NOT deployed to mainnet).
pub mod mocks;

pub use launch_collection::{
    CollectionParams, ILaunchCollectionDispatcher, ILaunchCollectionDispatcherTrait, LaunchCollection,
    LaunchInfo, Limits, MintInfo,
};
pub use launch_collection_v2::{
    CollectionParamsV2, ILaunchCollectionV2Dispatcher, ILaunchCollectionV2DispatcherTrait,
    LaunchCollectionV2, LimitsV2, TrustInfo,
};
pub use launchpad_factory::{
    CollectionEntry, ILaunchpadFactoryDispatcher, ILaunchpadFactoryDispatcherTrait, LaunchpadFactory,
    PlatformInfo,
};
pub use launchpad_factory_v2::{
    ILaunchpadFactoryV2Dispatcher, ILaunchpadFactoryV2DispatcherTrait, LaunchpadFactoryV2,
};
