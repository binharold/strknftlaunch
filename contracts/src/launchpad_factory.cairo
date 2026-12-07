// SPDX-License-Identifier: MIT
//
// LaunchpadFactory — anyone can launch an NFT collection; every collection is listed
// in this on-chain registry immediately.
//
//   * create_collection: deploys a LaunchCollection (fixed class hash, set at
//     deployment) with the caller as its creator/owner, and records it.
//   * Every collection pays STRK only (fixed here) and has a platform fee in basis
//     points that is FROZEN at creation. Changing the fee only affects collections
//     created afterwards. The fee can never exceed 10%.
//   * The platform owner can: change the fee for NEW collections, change the platform
//     treasury, mark collections verified (badge), hide collections from the site
//     (scam/abuse) and pause NEW collection creation. The platform owner has NO power
//     over a collection itself: it cannot mint, change prices, move funds or edit metadata.
//   * Non-upgradeable. Holds no funds. Two-step ownership transfer.

use starknet::{ClassHash, ContractAddress};
use crate::launch_collection::CollectionParams;

/// One registry row.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct CollectionEntry {
    pub collection: ContractAddress,
    pub creator: ContractAddress,
    pub index: u64,
    pub created_at: u64,
    pub platform_fee_bps: u16,
    pub verified: bool,
    pub hidden: bool,
}

/// Platform settings in one call.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct PlatformInfo {
    pub owner: ContractAddress,
    pub platform_treasury: ContractAddress,
    pub platform_fee_bps: u16,
    pub max_platform_fee_bps: u16,
    pub payment_token: ContractAddress,
    pub collection_class_hash: ClassHash,
    pub collection_count: u64,
    pub creation_paused: bool,
}

#[starknet::interface]
pub trait ILaunchpadFactory<TState> {
    // ---- Public ----
    /// Deploys a new collection owned by the caller. Returns its address.
    fn create_collection(ref self: TState, params: CollectionParams) -> ContractAddress;

    // ---- View ----
    fn platform_info(self: @TState) -> PlatformInfo;
    fn platform_treasury(self: @TState) -> ContractAddress;
    fn platform_fee_bps(self: @TState) -> u16;
    fn payment_token(self: @TState) -> ContractAddress;
    fn collection_class_hash(self: @TState) -> ClassHash;
    fn creation_paused(self: @TState) -> bool;
    fn collection_count(self: @TState) -> u64;
    fn collection_at(self: @TState, index: u64) -> ContractAddress;
    /// True only for collections deployed by this factory.
    fn is_collection(self: @TState, collection: ContractAddress) -> bool;
    fn collection_entry(self: @TState, collection: ContractAddress) -> CollectionEntry;
    /// Registry rows [start, start + count), clipped to the end; at most 100 per call.
    fn collections_page(self: @TState, start: u64, count: u64) -> Array<CollectionEntry>;
    fn creator_collection_count(self: @TState, creator: ContractAddress) -> u64;
    fn creator_collection_at(self: @TState, creator: ContractAddress, index: u64) -> ContractAddress;
    fn is_verified(self: @TState, collection: ContractAddress) -> bool;
    fn is_hidden(self: @TState, collection: ContractAddress) -> bool;

    // ---- Platform owner only ----
    fn set_platform_fee_bps(ref self: TState, fee_bps: u16);
    fn set_platform_treasury(ref self: TState, treasury: ContractAddress);
    fn set_verified(ref self: TState, collection: ContractAddress, verified: bool);
    fn set_hidden(ref self: TState, collection: ContractAddress, hidden: bool);
    fn set_creation_paused(ref self: TState, paused: bool);
}

#[starknet::contract]
pub mod LaunchpadFactory {
    use core::num::traits::Zero;
    use openzeppelin_access::ownable::OwnableComponent;
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::syscalls::deploy_syscall;
    use starknet::{
        ClassHash, ContractAddress, SyscallResultTrait, get_block_timestamp, get_caller_address,
        get_contract_address,
    };
    use crate::launch_collection::{CollectionParams, LaunchCollection, Limits};
    use super::{CollectionEntry, ILaunchpadFactory, PlatformInfo};

    component!(path: OwnableComponent, storage: ownable, event: OwnableEvent);

    #[abi(embed_v0)]
    impl OwnableTwoStepMixinImpl =
        OwnableComponent::OwnableTwoStepMixinImpl<ContractState>;
    impl OwnableInternalImpl = OwnableComponent::InternalImpl<ContractState>;

    /// 5%
    pub const DEFAULT_PLATFORM_FEE_BPS: u16 = 500;
    /// Rows per collections_page call.
    pub const MAX_PAGE: u64 = 100;

    pub mod Errors {
        pub const ZERO_ADDRESS: felt252 = 'Zero address';
        pub const ZERO_CLASS_HASH: felt252 = 'Zero class hash';
        pub const FEE_TOO_HIGH: felt252 = 'Platform fee above 10%';
        pub const INVALID_TREASURY: felt252 = 'Invalid treasury';
        pub const NOT_A_COLLECTION: felt252 = 'Not a launchpad collection';
        pub const INDEX_OUT_OF_RANGE: felt252 = 'Index out of range';
        pub const CREATION_PAUSED: felt252 = 'Creation is paused';
    }

    #[storage]
    pub struct Storage {
        #[substorage(v0)]
        pub ownable: OwnableComponent::Storage,
        collection_class_hash: ClassHash,
        payment_token: ContractAddress,
        platform_treasury: ContractAddress,
        platform_fee_bps: u16,
        creation_paused: bool,
        // Registry. Index -> row; address -> index + 1 (0 = not ours).
        count: u64,
        collection_by_index: Map<u64, ContractAddress>,
        index_plus_one: Map<ContractAddress, u64>,
        creator_by_index: Map<u64, ContractAddress>,
        created_at_by_index: Map<u64, u64>,
        fee_by_index: Map<u64, u16>,
        verified: Map<ContractAddress, bool>,
        hidden: Map<ContractAddress, bool>,
        creator_count: Map<ContractAddress, u64>,
        creator_items: Map<(ContractAddress, u64), ContractAddress>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        #[flat]
        OwnableEvent: OwnableComponent::Event,
        CollectionCreated: CollectionCreated,
        PlatformFeeChanged: PlatformFeeChanged,
        PlatformTreasuryChanged: PlatformTreasuryChanged,
        CollectionVerified: CollectionVerified,
        CollectionHidden: CollectionHidden,
        CreationPausedChanged: CreationPausedChanged,
    }

    #[derive(Drop, starknet::Event)]
    pub struct CollectionCreated {
        #[key]
        pub collection: ContractAddress,
        #[key]
        pub creator: ContractAddress,
        pub index: u64,
        pub platform_fee_bps: u16,
    }

    #[derive(Drop, starknet::Event)]
    pub struct PlatformFeeChanged {
        pub old_fee_bps: u16,
        pub new_fee_bps: u16,
    }

    #[derive(Drop, starknet::Event)]
    pub struct PlatformTreasuryChanged {
        pub new_treasury: ContractAddress,
    }

    #[derive(Drop, starknet::Event)]
    pub struct CollectionVerified {
        #[key]
        pub collection: ContractAddress,
        pub verified: bool,
    }

    #[derive(Drop, starknet::Event)]
    pub struct CollectionHidden {
        #[key]
        pub collection: ContractAddress,
        pub hidden: bool,
    }

    #[derive(Drop, starknet::Event)]
    pub struct CreationPausedChanged {
        pub paused: bool,
    }

    /// owner: platform owner (your main wallet).
    /// collection_class_hash: the DECLARED LaunchCollection class. Fixed forever.
    /// payment_token: STRK. Fixed forever.
    /// platform_treasury: receives every platform fee.
    /// platform_fee_bps: fee for new collections (500 = 5%, max 1000 = 10%).
    #[constructor]
    fn constructor(
        ref self: ContractState,
        owner: ContractAddress,
        collection_class_hash: ClassHash,
        payment_token: ContractAddress,
        platform_treasury: ContractAddress,
        platform_fee_bps: u16,
    ) {
        assert(collection_class_hash.is_non_zero(), Errors::ZERO_CLASS_HASH);
        assert(payment_token.is_non_zero(), Errors::ZERO_ADDRESS);
        assert(platform_fee_bps <= Limits::MAX_PLATFORM_FEE_BPS, Errors::FEE_TOO_HIGH);
        // Rejects a zero owner.
        self.ownable.initializer(owner);
        self.collection_class_hash.write(collection_class_hash);
        self.payment_token.write(payment_token);
        self.platform_fee_bps.write(platform_fee_bps);
        self._assert_valid_payout(platform_treasury);
        self.platform_treasury.write(platform_treasury);
    }

    #[abi(embed_v0)]
    impl LaunchpadFactoryImpl of ILaunchpadFactory<ContractState> {
        fn create_collection(
            ref self: ContractState, params: CollectionParams,
        ) -> ContractAddress {
            assert(!self.creation_paused.read(), Errors::CREATION_PAUSED);
            let creator = get_caller_address();
            assert(creator.is_non_zero(), Errors::ZERO_ADDRESS);
            // Same rules for everyone: paid STRK mint (price > 0), sane limits.
            LaunchCollection::assert_valid_params(@params);
            // Zero means "the creator's own wallet"; anything else must be able to move STRK.
            if params.treasury.is_non_zero() {
                self._assert_valid_payout(params.treasury);
            }

            let index = self.count.read();
            self.count.write(index + 1);
            let fee_bps = self.platform_fee_bps.read();

            let mut calldata: Array<felt252> = array![];
            creator.serialize(ref calldata);
            self.payment_token.read().serialize(ref calldata);
            fee_bps.serialize(ref calldata);
            params.serialize(ref calldata);

            // The registry index is unique, so the salt (and the address) is too.
            let (collection, _) = deploy_syscall(
                self.collection_class_hash.read(), index.into(), calldata.span(), false,
            )
                .unwrap_syscall();

            self.collection_by_index.write(index, collection);
            self.index_plus_one.write(collection, index + 1);
            self.creator_by_index.write(index, creator);
            self.created_at_by_index.write(index, get_block_timestamp());
            self.fee_by_index.write(index, fee_bps);

            let n = self.creator_count.read(creator);
            self.creator_items.write((creator, n), collection);
            self.creator_count.write(creator, n + 1);

            self.emit(CollectionCreated { collection, creator, index, platform_fee_bps: fee_bps });
            collection
        }

        fn platform_info(self: @ContractState) -> PlatformInfo {
            PlatformInfo {
                owner: self.ownable.owner(),
                platform_treasury: self.platform_treasury.read(),
                platform_fee_bps: self.platform_fee_bps.read(),
                max_platform_fee_bps: Limits::MAX_PLATFORM_FEE_BPS,
                payment_token: self.payment_token.read(),
                collection_class_hash: self.collection_class_hash.read(),
                collection_count: self.count.read(),
                creation_paused: self.creation_paused.read(),
            }
        }

        fn platform_treasury(self: @ContractState) -> ContractAddress {
            self.platform_treasury.read()
        }

        fn platform_fee_bps(self: @ContractState) -> u16 {
            self.platform_fee_bps.read()
        }

        fn payment_token(self: @ContractState) -> ContractAddress {
            self.payment_token.read()
        }

        fn collection_class_hash(self: @ContractState) -> ClassHash {
            self.collection_class_hash.read()
        }

        fn creation_paused(self: @ContractState) -> bool {
            self.creation_paused.read()
        }

        fn collection_count(self: @ContractState) -> u64 {
            self.count.read()
        }

        fn collection_at(self: @ContractState, index: u64) -> ContractAddress {
            assert(index < self.count.read(), Errors::INDEX_OUT_OF_RANGE);
            self.collection_by_index.read(index)
        }

        fn is_collection(self: @ContractState, collection: ContractAddress) -> bool {
            self.index_plus_one.read(collection) != 0
        }

        fn collection_entry(self: @ContractState, collection: ContractAddress) -> CollectionEntry {
            let index_plus_one = self.index_plus_one.read(collection);
            assert(index_plus_one != 0, Errors::NOT_A_COLLECTION);
            self._entry(index_plus_one - 1)
        }

        fn collections_page(
            self: @ContractState, start: u64, count: u64,
        ) -> Array<CollectionEntry> {
            let total = self.count.read();
            let mut rows: Array<CollectionEntry> = array![];
            if start >= total {
                return rows;
            }
            let take = if count > MAX_PAGE {
                MAX_PAGE
            } else {
                count
            };
            let end = if total - start < take {
                total
            } else {
                start + take
            };
            let mut i = start;
            while i < end {
                rows.append(self._entry(i));
                i += 1;
            }
            rows
        }

        fn creator_collection_count(self: @ContractState, creator: ContractAddress) -> u64 {
            self.creator_count.read(creator)
        }

        fn creator_collection_at(
            self: @ContractState, creator: ContractAddress, index: u64,
        ) -> ContractAddress {
            assert(index < self.creator_count.read(creator), Errors::INDEX_OUT_OF_RANGE);
            self.creator_items.read((creator, index))
        }

        fn is_verified(self: @ContractState, collection: ContractAddress) -> bool {
            self.verified.read(collection)
        }

        fn is_hidden(self: @ContractState, collection: ContractAddress) -> bool {
            self.hidden.read(collection)
        }

        // ---------------- Platform owner only ----------------

        /// Applies to collections created AFTER this call. Existing collections keep the
        /// fee they were created with.
        fn set_platform_fee_bps(ref self: ContractState, fee_bps: u16) {
            self.ownable.assert_only_owner();
            assert(fee_bps <= Limits::MAX_PLATFORM_FEE_BPS, Errors::FEE_TOO_HIGH);
            let old_fee_bps = self.platform_fee_bps.read();
            self.platform_fee_bps.write(fee_bps);
            self.emit(PlatformFeeChanged { old_fee_bps, new_fee_bps: fee_bps });
        }

        fn set_platform_treasury(ref self: ContractState, treasury: ContractAddress) {
            self.ownable.assert_only_owner();
            self._assert_valid_payout(treasury);
            self.platform_treasury.write(treasury);
            self.emit(PlatformTreasuryChanged { new_treasury: treasury });
        }

        fn set_verified(ref self: ContractState, collection: ContractAddress, verified: bool) {
            self.ownable.assert_only_owner();
            assert(self.is_collection(collection), Errors::NOT_A_COLLECTION);
            self.verified.write(collection, verified);
            self.emit(CollectionVerified { collection, verified });
        }

        fn set_hidden(ref self: ContractState, collection: ContractAddress, hidden: bool) {
            self.ownable.assert_only_owner();
            assert(self.is_collection(collection), Errors::NOT_A_COLLECTION);
            self.hidden.write(collection, hidden);
            self.emit(CollectionHidden { collection, hidden });
        }

        /// Stops NEW collections from being created (spam emergency). Existing
        /// collections are not affected in any way.
        fn set_creation_paused(ref self: ContractState, paused: bool) {
            self.ownable.assert_only_owner();
            self.creation_paused.write(paused);
            self.emit(CreationPausedChanged { paused });
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn _entry(self: @ContractState, index: u64) -> CollectionEntry {
            let collection = self.collection_by_index.read(index);
            CollectionEntry {
                collection,
                creator: self.creator_by_index.read(index),
                index,
                created_at: self.created_at_by_index.read(index),
                platform_fee_bps: self.fee_by_index.read(index),
                verified: self.verified.read(collection),
                hidden: self.hidden.read(collection),
            }
        }

        /// STRK sent to any of these addresses could never be moved again
        /// (none of them has a withdraw function).
        fn _assert_valid_payout(self: @ContractState, payout: ContractAddress) {
            assert(payout.is_non_zero(), Errors::ZERO_ADDRESS);
            assert(payout != get_contract_address(), Errors::INVALID_TREASURY);
            assert(payout != self.payment_token.read(), Errors::INVALID_TREASURY);
            assert(self.index_plus_one.read(payout) == 0, Errors::INVALID_TREASURY);
        }
    }
}
