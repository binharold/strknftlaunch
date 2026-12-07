// SPDX-License-Identifier: MIT
//
// LaunchCollection — one ERC-721 collection launched through the LaunchpadFactory.
// Built on OpenZeppelin Contracts for Cairo v4.0.1.
//
// Rules that are the same for EVERY collection on the launchpad (enforced in code):
//   * Paid public mint in STRK only. The payment token is fixed by the factory and can
//     never be changed. The price can never be 0. There is NO free mint and NO airdrop:
//     the paid `mint` is the only way a token can come into existence, for everyone,
//     the creator included.
//   * Every mint pays the platform fee (basis points, frozen at creation, max 10%) to the
//     platform treasury and the rest to the creator's treasury, in the same transaction.
//     The contract never holds funds.
//   * Max supply can ONLY be reduced, never increased.
//   * Hidden reveal (one shared pre-reveal JSON) -> reveal (base_uri + token id),
//     then metadata can be frozen forever.
//   * ERC-2981 royalty, capped at 10%.
//   * Non-upgradeable. Two-step ownership transfer. The platform has NO admin power
//     over a collection: only the creator (owner) can configure it.

use starknet::ContractAddress;

/// Hard limits shared by the factory and every collection.
pub mod Limits {
    /// 10% — the platform fee can never be set above this.
    pub const MAX_PLATFORM_FEE_BPS: u16 = 1_000;
    /// 10% — the secondary-sale royalty can never be set above this.
    pub const MAX_ROYALTY_BPS: u16 = 1_000;
    /// Maximum NFTs per mint transaction.
    pub const MAX_PER_TX: u32 = 20;
    /// Largest supply a collection can be created with.
    pub const MAX_SUPPLY: u256 = 100_000;
    pub const MAX_NAME_LEN: usize = 64;
    pub const MAX_SYMBOL_LEN: usize = 16;
    /// unrevealed_uri / base_uri
    pub const MAX_URI_LEN: usize = 1_024;
    /// contract_uri may hold an inline data: JSON (description, image, links).
    pub const MAX_CONTRACT_URI_LEN: usize = 2_048;
    pub const BPS_DENOMINATOR: u256 = 10_000;
}

/// Everything a creator chooses when launching a collection.
#[derive(Drop, Serde, Clone, Debug, PartialEq)]
pub struct CollectionParams {
    pub name: ByteArray,
    pub symbol: ByteArray,
    /// Collection metadata JSON (description, image, banner, links):
    /// ipfs://..., https://... or data:application/json;base64,...
    pub contract_uri: ByteArray,
    /// The single metadata JSON every token shows before reveal.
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
}

/// Mint state in one call (same layout as the original SUPERPOSED contract).
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct MintInfo {
    pub total_minted: u256,
    pub max_supply: u256,
    pub mint_price: u256,
    pub payment_token: ContractAddress,
    pub sale_active: bool,
    pub max_per_wallet: u32,
    pub revealed: bool,
}

/// Everything the launchpad pages need in one call.
/// The first seven fields have exactly the same layout as `MintInfo`.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct LaunchInfo {
    pub total_minted: u256,
    pub max_supply: u256,
    pub mint_price: u256,
    pub payment_token: ContractAddress,
    pub sale_active: bool,
    pub max_per_wallet: u32,
    pub revealed: bool,
    pub mint_start: u64,
    /// Block timestamp the answer was computed at (lets the site ignore a wrong local clock).
    pub now: u64,
    pub metadata_frozen: bool,
    pub platform_fee_bps: u16,
    pub royalty_bps: u16,
    pub owner: ContractAddress,
    pub treasury: ContractAddress,
    pub factory: ContractAddress,
}

#[starknet::interface]
pub trait ILaunchCollection<TState> {
    // ---- Public ----
    /// Mints `quantity` NFTs. The buyer first approves `quantity * mint_price` STRK
    /// to this contract (the site does approve + mint in one multicall).
    fn mint(ref self: TState, quantity: u32);

    // ---- View ----
    fn mint_info(self: @TState) -> MintInfo;
    fn launch_info(self: @TState) -> LaunchInfo;
    /// (total the buyer pays, platform fee, creator share) for `quantity` NFTs.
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
    fn is_metadata_frozen(self: @TState) -> bool;
    fn mint_start(self: @TState) -> u64;
    fn factory(self: @TState) -> ContractAddress;
    fn platform_fee_bps(self: @TState) -> u16;
    fn contract_uri(self: @TState) -> ByteArray;
    /// The shared pre-reveal metadata URI.
    fn unrevealed_uri(self: @TState) -> ByteArray;
    /// The revealed base URI ("" before reveal).
    fn base_uri(self: @TState) -> ByteArray;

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
}

#[starknet::contract]
pub mod LaunchCollection {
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
    use crate::launchpad_factory::{ILaunchpadFactoryDispatcher, ILaunchpadFactoryDispatcherTrait};
    use super::{CollectionParams, ILaunchCollection, LaunchInfo, Limits, MintInfo};

    component!(path: ERC721Component, storage: erc721, event: ERC721Event);
    component!(path: SRC5Component, storage: src5, event: SRC5Event);
    component!(path: OwnableComponent, storage: ownable, event: OwnableEvent);
    component!(path: ERC2981Component, storage: erc2981, event: ERC2981Event);

    // ERC721 (snake_case + camelCase, name/symbol/token_uri, supports_interface)
    #[abi(embed_v0)]
    impl ERC721MixinImpl = ERC721Component::ERC721MixinImpl<ContractState>;
    impl ERC721InternalImpl = ERC721Component::InternalImpl<ContractState>;

    // Ownable (two-step transfer: transfer_ownership + accept_ownership)
    #[abi(embed_v0)]
    impl OwnableTwoStepMixinImpl =
        OwnableComponent::OwnableTwoStepMixinImpl<ContractState>;
    impl OwnableInternalImpl = OwnableComponent::InternalImpl<ContractState>;

    // ERC2981 royalty views only. The admin entry points are NOT embedded: the owner
    // changes royalty through `set_royalty`, which enforces the 10% cap.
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

    #[derive(Drop, starknet::Event)]
    pub struct Minted {
        #[key]
        pub to: ContractAddress,
        pub first_token_id: u256,
        pub quantity: u32,
        pub amount_paid: u256,
        pub platform_fee: u256,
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

    /// ERC-7572 style signal that the collection-level metadata changed.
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

    /// EIP-4906: signal marketplaces to refresh token metadata.
    #[derive(Drop, starknet::Event)]
    pub struct BatchMetadataUpdate {
        pub from_token_id: u256,
        pub to_token_id: u256,
    }

    /// Deployed only by the LaunchpadFactory (the deployer is recorded as `factory`).
    /// A copy deployed any other way is not in the factory's registry, and the
    /// launchpad site refuses to interact with it.
    #[constructor]
    fn constructor(
        ref self: ContractState,
        owner: ContractAddress,
        payment_token: ContractAddress,
        platform_fee_bps: u16,
        params: CollectionParams,
    ) {
        let factory = get_caller_address();
        assert(owner.is_non_zero(), Errors::ZERO_ADDRESS);
        assert(payment_token.is_non_zero(), Errors::ZERO_ADDRESS);
        assert(factory.is_non_zero(), Errors::ZERO_ADDRESS);
        assert(platform_fee_bps <= Limits::MAX_PLATFORM_FEE_BPS, Errors::INVALID_FEE);

        // Same rules the factory checks before deploying (defence in depth).
        assert_valid_params(@params);
        let CollectionParams {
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
        } = params;

        self.factory.write(factory);
        self.payment_token.write(payment_token);
        self.platform_fee_bps.write(platform_fee_bps);

        let treasury = if treasury.is_zero() {
            owner
        } else {
            treasury
        };
        // The factory has already checked `treasury` against its registry.
        self._assert_basic_treasury(treasury);
        self.treasury.write(treasury);

        self.erc721.initializer(name, symbol, "");
        self.ownable.initializer(owner);
        self.erc2981.initializer(treasury, royalty_bps.into());

        self.max_supply.write(max_supply);
        self.mint_price.write(mint_price);
        self.max_per_wallet.write(max_per_wallet);
        self.mint_start.write(mint_start);
        // Live from `mint_start`. The creator can pause at any time.
        self.sale_active.write(true);
        self.unrevealed_uri.write(unrevealed_uri);
        self.contract_uri.write(contract_uri);

        if base_uri.len() > 0 {
            self.erc721._set_base_uri(base_uri);
            self.revealed.write(true);
        }
    }

    /// token_uri: pre-reveal returns the shared hidden JSON;
    /// post-reveal returns base_uri + token_id.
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
    impl LaunchCollectionImpl of ILaunchCollection<ContractState> {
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

            // 2) State updates BEFORE external calls (checks-effects-interactions)
            self.minted_by.write(caller, new_count);
            let first_token_id = self._mint_batch(caller, quantity);

            // 3) Payment, straight from the buyer: platform fee to the platform treasury,
            // the rest to the creator's treasury. The contract never holds funds; if
            // either transfer fails the whole transaction (mint included) reverts.
            let (total, platform_fee, creator_amount) = self._split(quantity);
            let token = IERC20Dispatcher { contract_address: self.payment_token.read() };
            if platform_fee > 0 {
                let factory = ILaunchpadFactoryDispatcher {
                    contract_address: self.factory.read(),
                };
                let ok = token.transfer_from(caller, factory.platform_treasury(), platform_fee);
                assert(ok, Errors::PAYMENT_FAILED);
            }
            // price > 0 and fee <= 10%, so the creator's share is always > 0.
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
                metadata_frozen: self.metadata_frozen.read(),
                platform_fee_bps: self.platform_fee_bps.read(),
                // Always <= 1000 (enforced on every write).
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
            // No burning, so minted count == total supply.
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
            self.metadata_frozen.read()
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

        // ---------------- Creator (owner) only ----------------

        // Note: there is no function that lets the owner create NFTs for free, change the
        // payment token or change the platform fee. The paid `mint` above is the only
        // way a new token can come into existence.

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

        fn set_mint_price(ref self: ContractState, new_price: u256) {
            self.ownable.assert_only_owner();
            // The price can never be 0: free mints are impossible.
            assert(new_price > 0, Errors::ZERO_PRICE);
            let old_price = self.mint_price.read();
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
            // Another launchpad collection cannot move STRK out either.
            let factory = ILaunchpadFactoryDispatcher { contract_address: self.factory.read() };
            assert(!factory.is_collection(new_treasury), Errors::INVALID_TREASURY);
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

        /// ONLY reduces max supply (e.g. to close the collection at the minted count).
        /// Cannot drop below total_minted and can never be increased.
        fn reduce_max_supply(ref self: ContractState, new_max_supply: u256) {
            self.ownable.assert_only_owner();
            let old_max_supply = self.max_supply.read();
            assert(new_max_supply < old_max_supply, Errors::INVALID_SUPPLY);
            assert(new_max_supply >= self.total_minted.read(), Errors::INVALID_SUPPLY);
            self.max_supply.write(new_max_supply);
            self.emit(MaxSupplyReduced { old_max_supply, new_max_supply });
        }

        /// Collection profile (description, image, links). Not part of token metadata,
        /// so it stays editable after freeze.
        fn set_contract_uri(ref self: ContractState, uri: ByteArray) {
            self.ownable.assert_only_owner();
            assert_contract_uri(@uri);
            self.contract_uri.write(uri);
            self.emit(ContractURIUpdated {});
        }

        fn set_unrevealed_uri(ref self: ContractState, uri: ByteArray) {
            self.ownable.assert_only_owner();
            assert(!self.metadata_frozen.read(), Errors::METADATA_FROZEN);
            assert_uri(@uri);
            self.unrevealed_uri.write(uri);
            self._emit_metadata_refresh();
        }

        /// Sets base_uri and switches token_uri to revealed metadata.
        /// Can be called again before freezing to fix mistakes.
        /// base_uri must end with "/": ipfs://<CID>/  -> token 7 = ipfs://<CID>/7
        fn reveal(ref self: ContractState, base_uri: ByteArray) {
            self.ownable.assert_only_owner();
            assert(!self.metadata_frozen.read(), Errors::METADATA_FROZEN);
            assert_base_uri(@base_uri);
            self.erc721._set_base_uri(base_uri.clone());
            self.revealed.write(true);
            self.emit(Revealed { base_uri });
            self._emit_metadata_refresh();
        }

        /// PERMANENTLY freezes token metadata. Irreversible. Only callable after reveal.
        fn freeze_metadata(ref self: ContractState) {
            self.ownable.assert_only_owner();
            assert(self.revealed.read(), Errors::NOT_REVEALED);
            assert(!self.metadata_frozen.read(), Errors::METADATA_FROZEN);
            self.metadata_frozen.write(true);
            self.emit(MetadataFrozen { base_uri: self.erc721._base_uri() });
        }
    }

    /// The rules every collection must follow. Checked by the factory BEFORE deploying
    /// (clear error, no wasted deployment) and again by the constructor.
    pub fn assert_valid_params(params: @CollectionParams) {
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

    /// "ipfs://CID" + "7" would break URI resolution; enforce the trailing "/".
    fn assert_base_uri(uri: @ByteArray) {
        assert_uri(uri);
        let last_char: u8 = uri.at(uri.len() - 1).unwrap();
        assert(last_char == SLASH, Errors::MISSING_SLASH);
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        /// (total, platform fee, creator share). The fee rounds down (in the creator's
        /// favour); total == fee + creator share exactly.
        fn _split(self: @ContractState, quantity: u32) -> (u256, u256, u256) {
            let total = self.mint_price.read() * quantity.into();
            let fee_bps: u256 = self.platform_fee_bps.read().into();
            let platform_fee = total * fee_bps / Limits::BPS_DENOMINATOR;
            (total, platform_fee, total - platform_fee)
        }

        /// STRK sent to any of these addresses could never be moved again.
        fn _assert_basic_treasury(self: @ContractState, treasury: ContractAddress) {
            assert(treasury.is_non_zero(), Errors::ZERO_ADDRESS);
            assert(treasury != get_contract_address(), Errors::INVALID_TREASURY);
            assert(treasury != self.payment_token.read(), Errors::INVALID_TREASURY);
            assert(treasury != self.factory.read(), Errors::INVALID_TREASURY);
        }

        /// Mints the next `quantity` sequential tokens to `to` and returns the first token ID.
        /// Token IDs start at 1 (1..max_supply), matching metadata filenames 1:1.
        fn _mint_batch(ref self: ContractState, to: ContractAddress, quantity: u32) -> u256 {
            let minted = self.total_minted.read();
            let new_total = minted + quantity.into();
            assert(new_total <= self.max_supply.read(), Errors::SOLD_OUT);
            self.total_minted.write(new_total);

            let first_token_id = minted + 1;
            let mut token_id = first_token_id;
            while token_id <= new_total {
                // `mint` (not safe_mint): no call into the recipient -> no reentrancy.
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
