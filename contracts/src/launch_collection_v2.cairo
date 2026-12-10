// SPDX-License-Identifier: MIT
//
// LaunchCollectionV2 — the "trust pack" revision of LaunchCollection.
// Built on OpenZeppelin Contracts for Cairo v4.0.1.
//
// Everything LaunchCollection (v1) guarantees still holds: paid STRK mint with the price
// never 0, platform fee frozen at creation and paid in the same transaction, supply only
// goes down, hidden reveal then freeze, ERC-2981 royalty capped at 10%, non-upgradeable,
// two-step ownership, no platform power over the collection. v1 stays untouched (it is
// deployed on mainnet); v2 adds four rules that buyers can check on-chain:
//
//   1. Locked reveal. At launch the creator may commit sha256(final base URI). reveal()
//      then only accepts exactly that URI. An IPFS folder link names its content, so the
//      artwork and traits cannot be swapped after people have minted.
//   2. Declared creator reserve. A fixed number of tokens (at most 10% of supply) that the
//      creator may take, set at launch and never raised. reserve_mint() mints from it for
//      free, in the open. Any mint() by the owner or the payout wallet also counts against
//      it, so the creator's own wallets can hold at most the declared number from minting.
//   3. Price lock. Once anyone other than the creator has bought, the price can only go down.
//   4. Auto-freeze. Token metadata freezes by itself 7 days after the first reveal, even if
//      the creator never calls freeze_metadata().

use starknet::ContractAddress;

/// Rules that only exist in v2. The v1 limits (crate::launch_collection::Limits) still apply.
pub mod LimitsV2 {
    /// 10% — the creator reserve can never be set above this share of max supply.
    pub const MAX_RESERVE_BPS: u256 = 1_000;
    /// Metadata freezes automatically this long after the first reveal (7 days).
    pub const AUTO_FREEZE_SECONDS: u64 = 604_800;
    /// Value returned by trust_info().version.
    pub const VERSION: u8 = 2;
}

/// Everything a creator chooses when launching a v2 collection.
/// The first eleven fields are exactly v1's CollectionParams, in the same order.
#[derive(Drop, Serde, Clone, Debug, PartialEq)]
pub struct CollectionParamsV2 {
    pub name: ByteArray,
    pub symbol: ByteArray,
    pub contract_uri: ByteArray,
    pub unrevealed_uri: ByteArray,
    /// Optional. Non-empty = revealed from the start (must end with "/").
    pub base_uri: ByteArray,
    pub max_supply: u256,
    /// Price per NFT in STRK base units (18 decimals). Must be > 0.
    pub mint_price: u256,
    /// 0 = unlimited.
    pub max_per_wallet: u32,
    /// Unix time (seconds). Minting is possible from this moment on (0 = immediately).
    pub mint_start: u64,
    /// ERC-2981 royalty in basis points, max 1000 (10%).
    pub royalty_bps: u16,
    /// Receives the creator's share of every mint. Zero address = the creator's wallet.
    pub treasury: ContractAddress,
    /// sha256 of the UTF-8 bytes of the final base URI (e.g. "ipfs://<CID>/"), read as a
    /// big-endian u256. 0 = no commitment (reveal can point anywhere until frozen).
    pub reveal_commitment: u256,
    /// Tokens the creator's own wallets may take, at most 10% of max_supply. Fixed forever.
    pub creator_reserve: u32,
}

/// The v2 guarantees in one call.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct TrustInfo {
    pub version: u8,
    pub reveal_commitment: u256,
    pub creator_reserve: u32,
    pub reserve_minted: u32,
    /// Tokens minted by anyone other than the creator's own wallets.
    pub public_minted: u256,
    /// Block time of the first reveal (0 = not revealed yet).
    pub revealed_at: u64,
    /// Metadata is frozen from this time on (0 = not revealed yet).
    pub auto_freeze_at: u64,
    /// True once someone other than the creator bought: the price can only go down.
    pub price_locked: bool,
}

#[starknet::interface]
pub trait ILaunchCollectionV2<TState> {
    // ---- Public ----
    /// Mints `quantity` NFTs. The buyer first approves `quantity * mint_price` STRK.
    fn mint(ref self: TState, quantity: u32);

    // ---- View (same names and layouts as v1) ----
    fn mint_info(self: @TState) -> crate::launch_collection::MintInfo;
    fn launch_info(self: @TState) -> crate::launch_collection::LaunchInfo;
    fn quote(self: @TState, quantity: u32) -> (u256, u256, u256);
    fn total_supply(self: @TState) -> u256;
    fn max_supply(self: @TState) -> u256;
    fn mint_price(self: @TState) -> u256;
    fn payment_token(self: @TState) -> ContractAddress;
    fn treasury(self: @TState) -> ContractAddress;
    fn sale_active(self: @TState) -> bool;
    fn max_per_wallet(self: @TState) -> u32;
    fn minted_by(self: @TState, account: ContractAddress) -> u32;
    fn is_revealed(self: @TState) -> bool;
    /// True after freeze_metadata() OR once the auto-freeze time has passed.
    fn is_metadata_frozen(self: @TState) -> bool;
    fn mint_start(self: @TState) -> u64;
    fn factory(self: @TState) -> ContractAddress;
    fn platform_fee_bps(self: @TState) -> u16;
    fn contract_uri(self: @TState) -> ByteArray;
    fn unrevealed_uri(self: @TState) -> ByteArray;
    fn base_uri(self: @TState) -> ByteArray;

    // ---- View (v2) ----
    fn trust_info(self: @TState) -> TrustInfo;
    fn reveal_commitment(self: @TState) -> u256;
    fn creator_reserve(self: @TState) -> u32;
    fn reserve_minted(self: @TState) -> u32;

    // ---- Creator (owner) only ----
    fn set_sale_active(ref self: TState, active: bool);
    fn set_mint_start(ref self: TState, mint_start: u64);
    fn set_mint_price(ref self: TState, new_price: u256);
    fn set_max_per_wallet(ref self: TState, new_limit: u32);
    fn set_treasury(ref self: TState, new_treasury: ContractAddress);
    fn set_royalty(ref self: TState, receiver: ContractAddress, royalty_bps: u16);
    fn reduce_max_supply(ref self: TState, new_max_supply: u256);
    fn set_contract_uri(ref self: TState, uri: ByteArray);
    fn set_unrevealed_uri(ref self: TState, uri: ByteArray);
    fn reveal(ref self: TState, base_uri: ByteArray);
    fn freeze_metadata(ref self: TState);
    /// Free mint from the declared creator reserve, to any address.
    fn reserve_mint(ref self: TState, to: ContractAddress, quantity: u32);
}

/// sha256 of a ByteArray as a big-endian u256 (what a browser's SHA-256 hex reads as).
pub fn sha256_u256(data: @ByteArray) -> u256 {
    let words = core::sha256::compute_sha256_byte_array(data);
    let w = words.span();
    let w32: u128 = 0x100000000;
    let w64: u128 = 0x10000000000000000;
    let w96: u128 = 0x1000000000000000000000000;
    let high: u128 = (*w[0]).into() * w96 + (*w[1]).into() * w64 + (*w[2]).into() * w32 + (*w[3]).into();
    let low: u128 = (*w[4]).into() * w96 + (*w[5]).into() * w64 + (*w[6]).into() * w32 + (*w[7]).into();
    u256 { low, high }
}

#[starknet::contract]
pub mod LaunchCollectionV2 {
    use core::num::traits::Zero;
    use openzeppelin_access::ownable::OwnableComponent;
    use openzeppelin_interfaces::erc20::{IERC20Dispatcher, IERC20DispatcherTrait};
    use openzeppelin_introspection::src5::SRC5Component;
    use openzeppelin_token::common::erc2981::{DefaultConfig, ERC2981Component};
    use openzeppelin_token::erc721::{
        ERC721Component, ERC721HooksEmptyImpl, ERC721OwnerOfDefaultImpl,
    };
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::{
        ContractAddress, get_block_timestamp, get_caller_address, get_contract_address,
    };
    use crate::launch_collection::{LaunchInfo, Limits, MintInfo};
    use crate::launchpad_factory_v2::{
        ILaunchpadFactoryV2Dispatcher, ILaunchpadFactoryV2DispatcherTrait,
    };
    use super::{CollectionParamsV2, ILaunchCollectionV2, LimitsV2, TrustInfo, sha256_u256};

    component!(path: ERC721Component, storage: erc721, event: ERC721Event);
    component!(path: SRC5Component, storage: src5, event: SRC5Event);
    component!(path: OwnableComponent, storage: ownable, event: OwnableEvent);
    component!(path: ERC2981Component, storage: erc2981, event: ERC2981Event);

    #[abi(embed_v0)]
    impl ERC721MixinImpl = ERC721Component::ERC721MixinImpl<ContractState>;
    impl ERC721InternalImpl = ERC721Component::InternalImpl<ContractState>;

    #[abi(embed_v0)]
    impl OwnableTwoStepMixinImpl =
        OwnableComponent::OwnableTwoStepMixinImpl<ContractState>;
    impl OwnableInternalImpl = OwnableComponent::InternalImpl<ContractState>;

    // Royalty views only; the owner changes royalty through `set_royalty` (10% cap).
    #[abi(embed_v0)]
    impl ERC2981Impl = ERC2981Component::ERC2981Impl<ContractState>;
    impl ERC2981InternalImpl = ERC2981Component::InternalImpl<ContractState>;

    /// ASCII '/'
    const SLASH: u8 = 47;

    pub mod Errors {
        pub const SALE_NOT_ACTIVE: felt252 = 'Sale is not active';
        pub const NOT_STARTED: felt252 = 'Mint has not started';
        pub const ZERO_QUANTITY: felt252 = 'Quantity must be > 0';
        pub const ZERO_PRICE: felt252 = 'Price must be > 0';
        pub const TX_LIMIT: felt252 = 'Too many in one tx';
        pub const SOLD_OUT: felt252 = 'Exceeds max supply';
        pub const WALLET_LIMIT: felt252 = 'Wallet limit reached';
        pub const PAYMENT_FAILED: felt252 = 'Payment failed';
        pub const ZERO_ADDRESS: felt252 = 'Zero address';
        pub const INVALID_TREASURY: felt252 = 'Invalid treasury';
        pub const INVALID_SUPPLY: felt252 = 'Invalid max supply';
        pub const INVALID_FEE: felt252 = 'Invalid platform fee';
        pub const ROYALTY_TOO_HIGH: felt252 = 'Royalty above 10%';
        pub const INVALID_NAME: felt252 = 'Invalid name';
        pub const INVALID_SYMBOL: felt252 = 'Invalid symbol';
        pub const URI_TOO_LONG: felt252 = 'URI too long';
        pub const METADATA_FROZEN: felt252 = 'Metadata is frozen';
        pub const NOT_REVEALED: felt252 = 'Not revealed yet';
        pub const EMPTY_URI: felt252 = 'URI is empty';
        pub const MISSING_SLASH: felt252 = 'Base URI must end with /';
        // v2
        pub const RESERVE_TOO_HIGH: felt252 = 'Reserve above 10%';
        pub const RESERVE_EXCEEDED: felt252 = 'Creator reserve exceeded';
        pub const COMMIT_MISMATCH: felt252 = 'Reveal does not match commit';
        pub const PRICE_LOCKED: felt252 = 'Price can only go down';
    }

    #[storage]
    pub struct Storage {
        #[substorage(v0)]
        pub erc721: ERC721Component::Storage,
        #[substorage(v0)]
        pub src5: SRC5Component::Storage,
        #[substorage(v0)]
        pub ownable: OwnableComponent::Storage,
        #[substorage(v0)]
        pub erc2981: ERC2981Component::Storage,
        factory: ContractAddress,
        payment_token: ContractAddress,
        platform_fee_bps: u16,
        treasury: ContractAddress,
        total_minted: u256,
        max_supply: u256,
        mint_price: u256,
        sale_active: bool,
        mint_start: u64,
        max_per_wallet: u32,
        minted_by: Map<ContractAddress, u32>,
        revealed: bool,
        metadata_frozen: bool,
        unrevealed_uri: ByteArray,
        contract_uri: ByteArray,
        // v2
        reveal_commitment: u256,
        creator_reserve: u32,
        reserve_minted: u32,
        revealed_at: u64,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        #[flat]
        ERC721Event: ERC721Component::Event,
        #[flat]
        SRC5Event: SRC5Component::Event,
        #[flat]
        OwnableEvent: OwnableComponent::Event,
        #[flat]
        ERC2981Event: ERC2981Component::Event,
        Minted: Minted,
        ReserveMinted: ReserveMinted,
        SaleStateChanged: SaleStateChanged,
        MintStartChanged: MintStartChanged,
        MintPriceChanged: MintPriceChanged,
        MaxPerWalletChanged: MaxPerWalletChanged,
        TreasuryChanged: TreasuryChanged,
        RoyaltyChanged: RoyaltyChanged,
        MaxSupplyReduced: MaxSupplyReduced,
        ContractURIUpdated: ContractURIUpdated,
        Revealed: Revealed,
        MetadataFrozen: MetadataFrozen,
        BatchMetadataUpdate: BatchMetadataUpdate,
    }

    /// Same layout as v1's Minted (paid mints only).
    #[derive(Drop, starknet::Event)]
    pub struct Minted {
        #[key]
        pub to: ContractAddress,
        pub first_token_id: u256,
        pub quantity: u32,
        pub amount_paid: u256,
        pub platform_fee: u256,
    }

    /// Free mint from the declared creator reserve.
    #[derive(Drop, starknet::Event)]
    pub struct ReserveMinted {
        #[key]
        pub to: ContractAddress,
        pub first_token_id: u256,
        pub quantity: u32,
    }

    #[derive(Drop, starknet::Event)]
    pub struct SaleStateChanged {
        pub active: bool,
    }

    #[derive(Drop, starknet::Event)]
    pub struct MintStartChanged {
        pub mint_start: u64,
    }

    #[derive(Drop, starknet::Event)]
    pub struct MintPriceChanged {
        pub old_price: u256,
        pub new_price: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct MaxPerWalletChanged {
        pub new_limit: u32,
    }

    #[derive(Drop, starknet::Event)]
    pub struct TreasuryChanged {
        pub new_treasury: ContractAddress,
    }

    #[derive(Drop, starknet::Event)]
    pub struct RoyaltyChanged {
        pub receiver: ContractAddress,
        pub royalty_bps: u16,
    }

    #[derive(Drop, starknet::Event)]
    pub struct MaxSupplyReduced {
        pub old_max_supply: u256,
        pub new_max_supply: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct ContractURIUpdated {}

    #[derive(Drop, starknet::Event)]
    pub struct Revealed {
        pub base_uri: ByteArray,
    }

    #[derive(Drop, starknet::Event)]
    pub struct MetadataFrozen {
        pub base_uri: ByteArray,
    }

    #[derive(Drop, starknet::Event)]
    pub struct BatchMetadataUpdate {
        pub from_token_id: u256,
        pub to_token_id: u256,
    }

    /// Deployed only by the LaunchpadFactoryV2 (the deployer is recorded as `factory`).
    #[constructor]
    fn constructor(
        ref self: ContractState,
        owner: ContractAddress,
        payment_token: ContractAddress,
        platform_fee_bps: u16,
        params: CollectionParamsV2,
    ) {
        let factory = get_caller_address();
        assert(owner.is_non_zero(), Errors::ZERO_ADDRESS);
        assert(payment_token.is_non_zero(), Errors::ZERO_ADDRESS);
        assert(factory.is_non_zero(), Errors::ZERO_ADDRESS);
        assert(platform_fee_bps <= Limits::MAX_PLATFORM_FEE_BPS, Errors::INVALID_FEE);

        assert_valid_params(@params);
        let CollectionParamsV2 {
            name,
            symbol,
            contract_uri,
            unrevealed_uri,
            base_uri,
            max_supply,
            mint_price,
            max_per_wallet,
            mint_start,
            royalty_bps,
            treasury,
            reveal_commitment,
            creator_reserve,
        } = params;

        self.factory.write(factory);
        self.payment_token.write(payment_token);
        self.platform_fee_bps.write(platform_fee_bps);

        let treasury = if treasury.is_zero() {
            owner
        } else {
            treasury
        };
        self._assert_basic_treasury(treasury);
        self.treasury.write(treasury);

        self.erc721.initializer(name, symbol, "");
        self.ownable.initializer(owner);
        self.erc2981.initializer(treasury, royalty_bps.into());

        self.max_supply.write(max_supply);
        self.mint_price.write(mint_price);
        self.max_per_wallet.write(max_per_wallet);
        self.mint_start.write(mint_start);
        self.sale_active.write(true);
        self.unrevealed_uri.write(unrevealed_uri);
        self.contract_uri.write(contract_uri);
        self.reveal_commitment.write(reveal_commitment);
        self.creator_reserve.write(creator_reserve);

        if base_uri.len() > 0 {
            // assert_valid_params already checked it against the commitment.
            self.erc721._set_base_uri(base_uri);
            self.revealed.write(true);
            self.revealed_at.write(get_block_timestamp());
        }
    }

    impl ERC721TokenURIImpl of ERC721Component::ERC721TokenURITrait<ContractState> {
        fn token_uri(
            self: @ERC721Component::ComponentState<ContractState>, token_id: u256,
        ) -> ByteArray {
            self._require_owned(token_id);
            let contract = self.get_contract();
            if contract.revealed.read() {
                format!("{}{}", self._base_uri(), token_id)
            } else {
                contract.unrevealed_uri.read()
            }
        }
    }

    #[abi(embed_v0)]
    impl LaunchCollectionV2Impl of ILaunchCollectionV2<ContractState> {
        fn mint(ref self: ContractState, quantity: u32) {
            // 1) Checks
            assert(self.sale_active.read(), Errors::SALE_NOT_ACTIVE);
            assert(get_block_timestamp() >= self.mint_start.read(), Errors::NOT_STARTED);
            assert(quantity > 0, Errors::ZERO_QUANTITY);
            assert(quantity <= Limits::MAX_PER_TX, Errors::TX_LIMIT);

            let caller = get_caller_address();
            let new_count = self.minted_by.read(caller) + quantity;
            let limit = self.max_per_wallet.read();
            if limit != 0 {
                assert(new_count <= limit, Errors::WALLET_LIMIT);
            }

            // 2) State updates BEFORE external calls
            // The creator's own wallets draw from the declared reserve, paid or not:
            // for them a "paid" mint mostly pays themselves.
            if self._is_creator_wallet(caller) {
                let used = self.reserve_minted.read() + quantity;
                assert(used <= self.creator_reserve.read(), Errors::RESERVE_EXCEEDED);
                self.reserve_minted.write(used);
            }
            self.minted_by.write(caller, new_count);
            let first_token_id = self._mint_batch(caller, quantity);

            // 3) Payment straight from the buyer, split in the same transaction.
            let (total, platform_fee, creator_amount) = self._split(quantity);
            let token = IERC20Dispatcher { contract_address: self.payment_token.read() };
            if platform_fee > 0 {
                let factory = ILaunchpadFactoryV2Dispatcher {
                    contract_address: self.factory.read(),
                };
                let ok = token.transfer_from(caller, factory.platform_treasury(), platform_fee);
                assert(ok, Errors::PAYMENT_FAILED);
            }
            let ok = token.transfer_from(caller, self.treasury.read(), creator_amount);
            assert(ok, Errors::PAYMENT_FAILED);

            self.emit(Minted { to: caller, first_token_id, quantity, amount_paid: total, platform_fee });
        }

        fn mint_info(self: @ContractState) -> MintInfo {
            MintInfo {
                total_minted: self.total_minted.read(),
                max_supply: self.max_supply.read(),
                mint_price: self.mint_price.read(),
                payment_token: self.payment_token.read(),
                sale_active: self.sale_active.read(),
                max_per_wallet: self.max_per_wallet.read(),
                revealed: self.revealed.read(),
            }
        }

        fn launch_info(self: @ContractState) -> LaunchInfo {
            let (_, royalty, _) = self.erc2981._default_royalty();
            LaunchInfo {
                total_minted: self.total_minted.read(),
                max_supply: self.max_supply.read(),
                mint_price: self.mint_price.read(),
                payment_token: self.payment_token.read(),
                sale_active: self.sale_active.read(),
                max_per_wallet: self.max_per_wallet.read(),
                revealed: self.revealed.read(),
                mint_start: self.mint_start.read(),
                now: get_block_timestamp(),
                metadata_frozen: self._frozen(),
                platform_fee_bps: self.platform_fee_bps.read(),
                royalty_bps: royalty.try_into().unwrap(),
                owner: self.ownable.owner(),
                treasury: self.treasury.read(),
                factory: self.factory.read(),
            }
        }

        fn quote(self: @ContractState, quantity: u32) -> (u256, u256, u256) {
            self._split(quantity)
        }

        fn total_supply(self: @ContractState) -> u256 {
            self.total_minted.read()
        }

        fn max_supply(self: @ContractState) -> u256 {
            self.max_supply.read()
        }

        fn mint_price(self: @ContractState) -> u256 {
            self.mint_price.read()
        }

        fn payment_token(self: @ContractState) -> ContractAddress {
            self.payment_token.read()
        }

        fn treasury(self: @ContractState) -> ContractAddress {
            self.treasury.read()
        }

        fn sale_active(self: @ContractState) -> bool {
            self.sale_active.read()
        }

        fn max_per_wallet(self: @ContractState) -> u32 {
            self.max_per_wallet.read()
        }

        fn minted_by(self: @ContractState, account: ContractAddress) -> u32 {
            self.minted_by.read(account)
        }

        fn is_revealed(self: @ContractState) -> bool {
            self.revealed.read()
        }

        fn is_metadata_frozen(self: @ContractState) -> bool {
            self._frozen()
        }

        fn mint_start(self: @ContractState) -> u64 {
            self.mint_start.read()
        }

        fn factory(self: @ContractState) -> ContractAddress {
            self.factory.read()
        }

        fn platform_fee_bps(self: @ContractState) -> u16 {
            self.platform_fee_bps.read()
        }

        fn contract_uri(self: @ContractState) -> ByteArray {
            self.contract_uri.read()
        }

        fn unrevealed_uri(self: @ContractState) -> ByteArray {
            self.unrevealed_uri.read()
        }

        fn base_uri(self: @ContractState) -> ByteArray {
            self.erc721._base_uri()
        }

        fn trust_info(self: @ContractState) -> TrustInfo {
            let revealed_at = self.revealed_at.read();
            let auto_freeze_at = if self.revealed.read() {
                revealed_at + LimitsV2::AUTO_FREEZE_SECONDS
            } else {
                0
            };
            let public_minted = self._public_minted();
            TrustInfo {
                version: LimitsV2::VERSION,
                reveal_commitment: self.reveal_commitment.read(),
                creator_reserve: self.creator_reserve.read(),
                reserve_minted: self.reserve_minted.read(),
                public_minted,
                revealed_at,
                auto_freeze_at,
                price_locked: public_minted > 0,
            }
        }

        fn reveal_commitment(self: @ContractState) -> u256 {
            self.reveal_commitment.read()
        }

        fn creator_reserve(self: @ContractState) -> u32 {
            self.creator_reserve.read()
        }

        fn reserve_minted(self: @ContractState) -> u32 {
            self.reserve_minted.read()
        }

        // ---------------- Creator (owner) only ----------------

        fn set_sale_active(ref self: ContractState, active: bool) {
            self.ownable.assert_only_owner();
            self.sale_active.write(active);
            self.emit(SaleStateChanged { active });
        }

        fn set_mint_start(ref self: ContractState, mint_start: u64) {
            self.ownable.assert_only_owner();
            self.mint_start.write(mint_start);
            self.emit(MintStartChanged { mint_start });
        }

        /// Never 0. Once anyone other than the creator has bought, it can only go down.
        fn set_mint_price(ref self: ContractState, new_price: u256) {
            self.ownable.assert_only_owner();
            assert(new_price > 0, Errors::ZERO_PRICE);
            let old_price = self.mint_price.read();
            if self._public_minted() > 0 {
                assert(new_price <= old_price, Errors::PRICE_LOCKED);
            }
            self.mint_price.write(new_price);
            self.emit(MintPriceChanged { old_price, new_price });
        }

        fn set_max_per_wallet(ref self: ContractState, new_limit: u32) {
            self.ownable.assert_only_owner();
            self.max_per_wallet.write(new_limit);
            self.emit(MaxPerWalletChanged { new_limit });
        }

        fn set_treasury(ref self: ContractState, new_treasury: ContractAddress) {
            self.ownable.assert_only_owner();
            self._assert_basic_treasury(new_treasury);
            // No launchpad collection (v1 or v2) can move STRK out.
            let factory = ILaunchpadFactoryV2Dispatcher { contract_address: self.factory.read() };
            assert(!factory.is_known_collection(new_treasury), Errors::INVALID_TREASURY);
            self.treasury.write(new_treasury);
            self.emit(TreasuryChanged { new_treasury });
        }

        fn set_royalty(ref self: ContractState, receiver: ContractAddress, royalty_bps: u16) {
            self.ownable.assert_only_owner();
            assert(royalty_bps <= Limits::MAX_ROYALTY_BPS, Errors::ROYALTY_TOO_HIGH);
            assert(receiver.is_non_zero(), Errors::ZERO_ADDRESS);
            self.erc2981._set_default_royalty(receiver, royalty_bps.into());
            self.emit(RoyaltyChanged { receiver, royalty_bps });
        }

        fn reduce_max_supply(ref self: ContractState, new_max_supply: u256) {
            self.ownable.assert_only_owner();
            let old_max_supply = self.max_supply.read();
            assert(new_max_supply < old_max_supply, Errors::INVALID_SUPPLY);
            assert(new_max_supply >= self.total_minted.read(), Errors::INVALID_SUPPLY);
            self.max_supply.write(new_max_supply);
            self.emit(MaxSupplyReduced { old_max_supply, new_max_supply });
        }

        fn set_contract_uri(ref self: ContractState, uri: ByteArray) {
            self.ownable.assert_only_owner();
            assert_contract_uri(@uri);
            self.contract_uri.write(uri);
            self.emit(ContractURIUpdated {});
        }

        fn set_unrevealed_uri(ref self: ContractState, uri: ByteArray) {
            self.ownable.assert_only_owner();
            assert(!self._frozen(), Errors::METADATA_FROZEN);
            assert_uri(@uri);
            self.unrevealed_uri.write(uri);
            self._emit_metadata_refresh();
        }

        /// With a commitment, only the committed URI is accepted. Without one, it can be
        /// called again to fix mistakes until the metadata is frozen (by hand or 7 days
        /// after the first reveal).
        fn reveal(ref self: ContractState, base_uri: ByteArray) {
            self.ownable.assert_only_owner();
            assert(!self._frozen(), Errors::METADATA_FROZEN);
            assert_base_uri(@base_uri);
            assert_matches_commitment(@base_uri, self.reveal_commitment.read());
            self.erc721._set_base_uri(base_uri.clone());
            if !self.revealed.read() {
                self.revealed.write(true);
                self.revealed_at.write(get_block_timestamp());
            }
            self.emit(Revealed { base_uri });
            self._emit_metadata_refresh();
        }

        fn freeze_metadata(ref self: ContractState) {
            self.ownable.assert_only_owner();
            assert(self.revealed.read(), Errors::NOT_REVEALED);
            assert(!self._frozen(), Errors::METADATA_FROZEN);
            self.metadata_frozen.write(true);
            self.emit(MetadataFrozen { base_uri: self.erc721._base_uri() });
        }

        fn reserve_mint(ref self: ContractState, to: ContractAddress, quantity: u32) {
            self.ownable.assert_only_owner();
            assert(to.is_non_zero(), Errors::ZERO_ADDRESS);
            assert(quantity > 0, Errors::ZERO_QUANTITY);
            assert(quantity <= Limits::MAX_PER_TX, Errors::TX_LIMIT);
            let used = self.reserve_minted.read() + quantity;
            assert(used <= self.creator_reserve.read(), Errors::RESERVE_EXCEEDED);
            self.reserve_minted.write(used);
            let first_token_id = self._mint_batch(to, quantity);
            self.emit(ReserveMinted { to, first_token_id, quantity });
        }
    }

    /// The rules every v2 collection must follow. Checked by the factory BEFORE deploying
    /// and again by the constructor.
    pub fn assert_valid_params(params: @CollectionParamsV2) {
        let name_len = params.name.len();
        assert(name_len > 0 && name_len <= Limits::MAX_NAME_LEN, Errors::INVALID_NAME);
        let symbol_len = params.symbol.len();
        assert(symbol_len > 0 && symbol_len <= Limits::MAX_SYMBOL_LEN, Errors::INVALID_SYMBOL);
        let max_supply = *params.max_supply;
        assert(max_supply > 0 && max_supply <= Limits::MAX_SUPPLY, Errors::INVALID_SUPPLY);
        assert(*params.mint_price > 0, Errors::ZERO_PRICE);
        assert(*params.royalty_bps <= Limits::MAX_ROYALTY_BPS, Errors::ROYALTY_TOO_HIGH);
        assert_contract_uri(params.contract_uri);
        assert_uri(params.unrevealed_uri);
        if params.base_uri.len() > 0 {
            assert_base_uri(params.base_uri);
            assert_matches_commitment(params.base_uri, *params.reveal_commitment);
        }
        let reserve: u256 = (*params.creator_reserve).into();
        assert(
            reserve * Limits::BPS_DENOMINATOR <= max_supply * LimitsV2::MAX_RESERVE_BPS,
            Errors::RESERVE_TOO_HIGH,
        );
    }

    fn assert_matches_commitment(base_uri: @ByteArray, commitment: u256) {
        if commitment != 0 {
            assert(sha256_u256(base_uri) == commitment, Errors::COMMIT_MISMATCH);
        }
    }

    fn assert_uri(uri: @ByteArray) {
        let len = uri.len();
        assert(len > 0, Errors::EMPTY_URI);
        assert(len <= Limits::MAX_URI_LEN, Errors::URI_TOO_LONG);
    }

    fn assert_contract_uri(uri: @ByteArray) {
        let len = uri.len();
        assert(len > 0, Errors::EMPTY_URI);
        assert(len <= Limits::MAX_CONTRACT_URI_LEN, Errors::URI_TOO_LONG);
    }

    fn assert_base_uri(uri: @ByteArray) {
        assert_uri(uri);
        let last_char: u8 = uri.at(uri.len() - 1).unwrap();
        assert(last_char == SLASH, Errors::MISSING_SLASH);
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn _split(self: @ContractState, quantity: u32) -> (u256, u256, u256) {
            let total = self.mint_price.read() * quantity.into();
            let fee_bps: u256 = self.platform_fee_bps.read().into();
            let platform_fee = total * fee_bps / Limits::BPS_DENOMINATOR;
            (total, platform_fee, total - platform_fee)
        }

        /// Frozen by hand, or automatically 7 days after the first reveal.
        fn _frozen(self: @ContractState) -> bool {
            if self.metadata_frozen.read() {
                return true;
            }
            self.revealed.read()
                && get_block_timestamp() >= self.revealed_at.read() + LimitsV2::AUTO_FREEZE_SECONDS
        }

        fn _is_creator_wallet(self: @ContractState, account: ContractAddress) -> bool {
            account == self.ownable.owner() || account == self.treasury.read()
        }

        /// Tokens minted by anyone other than the creator's own wallets.
        fn _public_minted(self: @ContractState) -> u256 {
            self.total_minted.read() - self.reserve_minted.read().into()
        }

        fn _assert_basic_treasury(self: @ContractState, treasury: ContractAddress) {
            assert(treasury.is_non_zero(), Errors::ZERO_ADDRESS);
            assert(treasury != get_contract_address(), Errors::INVALID_TREASURY);
            assert(treasury != self.payment_token.read(), Errors::INVALID_TREASURY);
            assert(treasury != self.factory.read(), Errors::INVALID_TREASURY);
        }

        /// Mints the next `quantity` sequential tokens to `to`; returns the first token ID.
        fn _mint_batch(ref self: ContractState, to: ContractAddress, quantity: u32) -> u256 {
            let minted = self.total_minted.read();
            let new_total = minted + quantity.into();
            assert(new_total <= self.max_supply.read(), Errors::SOLD_OUT);
            self.total_minted.write(new_total);

            let first_token_id = minted + 1;
            let mut token_id = first_token_id;
            while token_id <= new_total {
                self.erc721.mint(to, token_id);
                token_id += 1;
            }
            first_token_id
        }

        fn _emit_metadata_refresh(ref self: ContractState) {
            let max_supply = self.max_supply.read();
            self.emit(BatchMetadataUpdate { from_token_id: 1, to_token_id: max_supply });
        }
    }
}
