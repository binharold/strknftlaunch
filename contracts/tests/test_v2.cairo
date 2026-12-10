// StarkQuanta v2 ("trust pack") test suite — run with:  snforge test
// Locked reveal, declared creator reserve, price lock, auto-freeze, and the v1 rules
// that v2 must keep.
use openzeppelin_interfaces::erc20::{IERC20Dispatcher, IERC20DispatcherTrait};
use openzeppelin_interfaces::erc721::{
    IERC721Dispatcher, IERC721DispatcherTrait, IERC721MetadataDispatcher,
    IERC721MetadataDispatcherTrait,
};
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, declare, start_cheat_block_timestamp_global,
    start_cheat_caller_address, stop_cheat_caller_address,
};
use starknet::{ClassHash, ContractAddress};
use strknftlaunch::launch_collection_v2::sha256_u256;
use strknftlaunch::{
    CollectionParams, CollectionParamsV2, ILaunchCollectionV2Dispatcher,
    ILaunchCollectionV2DispatcherTrait, ILaunchpadFactoryDispatcher,
    ILaunchpadFactoryDispatcherTrait, ILaunchpadFactoryV2Dispatcher,
    ILaunchpadFactoryV2DispatcherTrait,
};

const PRICE: u256 = 44_000_000_000_000_000_000; // 44 STRK
const BIG_BALANCE: u256 = 1_000_000_000_000_000_000_000_000;
const SUPPLY: u256 = 100;
const RESERVE: u32 = 10; // the 10% maximum of 100
const FEE_BPS: u16 = 500;
const T0: u64 = 1_800_000_000;
const WEEK: u64 = 604_800;
// sha256("ipfs://metadataCID/") as computed by Python hashlib / browser SubtleCrypto.
const COMMIT: u256 = 0x5b78076910349320431786731302955d5f71ea6627944ce02a436ca78110b3ec;

fn PLATFORM() -> ContractAddress {
    'PLATFORM'.try_into().unwrap()
}
fn PVAULT() -> ContractAddress {
    'PVAULT'.try_into().unwrap()
}
fn CREATOR() -> ContractAddress {
    'CREATOR'.try_into().unwrap()
}
fn ALICE() -> ContractAddress {
    'ALICE'.try_into().unwrap()
}
fn BOB() -> ContractAddress {
    'BOB'.try_into().unwrap()
}
fn VAULT() -> ContractAddress {
    'VAULT'.try_into().unwrap()
}
fn FRIEND() -> ContractAddress {
    'FRIEND'.try_into().unwrap()
}
fn ZERO() -> ContractAddress {
    0.try_into().unwrap()
}

fn BASE_URI() -> ByteArray {
    "ipfs://metadataCID/"
}

fn params() -> CollectionParamsV2 {
    CollectionParamsV2 {
        name: "Locked Drop",
        symbol: "LOCK",
        contract_uri: "ipfs://collectionCID/collection.json",
        unrevealed_uri: "ipfs://hiddenCID/hidden.json",
        base_uri: "",
        max_supply: SUPPLY,
        mint_price: PRICE,
        max_per_wallet: 0,
        mint_start: 0,
        royalty_bps: 500,
        treasury: ZERO(),
        reveal_commitment: COMMIT,
        creator_reserve: RESERVE,
    }
}

#[derive(Drop, Copy)]
struct Env {
    factory: ILaunchpadFactoryV2Dispatcher,
    legacy: ILaunchpadFactoryDispatcher,
    strk: IERC20Dispatcher,
}

#[derive(Drop, Copy)]
struct Col {
    env: Env,
    nft: ILaunchCollectionV2Dispatcher,
}

fn deploy_strk() -> IERC20Dispatcher {
    let class = declare("MockSTRK").unwrap().contract_class();
    let mut calldata: Array<felt252> = array![];
    ALICE().serialize(ref calldata);
    BIG_BALANCE.serialize(ref calldata);
    let (address, _) = class.deploy(@calldata).unwrap();
    let strk = IERC20Dispatcher { contract_address: address };
    start_cheat_caller_address(address, ALICE());
    strk.transfer(BOB(), 1_000_000_000_000_000_000_000);
    strk.transfer(CREATOR(), 1_000_000_000_000_000_000_000);
    strk.transfer(VAULT(), 1_000_000_000_000_000_000_000);
    stop_cheat_caller_address(address);
    strk
}

fn class_of(name: ByteArray) -> ClassHash {
    *declare(name).unwrap().contract_class().class_hash
}

/// A v1 factory (the "legacy" one) and a v2 factory that knows about it.
fn setup_platform() -> Env {
    start_cheat_block_timestamp_global(T0);
    let strk = deploy_strk();

    let mut v1: Array<felt252> = array![];
    PLATFORM().serialize(ref v1);
    class_of("LaunchCollection").serialize(ref v1);
    strk.contract_address.serialize(ref v1);
    PVAULT().serialize(ref v1);
    FEE_BPS.serialize(ref v1);
    let (legacy, _) = declare("LaunchpadFactory").unwrap().contract_class().deploy(@v1).unwrap();

    let mut v2: Array<felt252> = array![];
    PLATFORM().serialize(ref v2);
    class_of("LaunchCollectionV2").serialize(ref v2);
    strk.contract_address.serialize(ref v2);
    PVAULT().serialize(ref v2);
    FEE_BPS.serialize(ref v2);
    legacy.serialize(ref v2);
    let (factory, _) = declare("LaunchpadFactoryV2").unwrap().contract_class().deploy(@v2).unwrap();

    Env {
        factory: ILaunchpadFactoryV2Dispatcher { contract_address: factory },
        legacy: ILaunchpadFactoryDispatcher { contract_address: legacy },
        strk,
    }
}

fn create_as(env: Env, who: ContractAddress, p: CollectionParamsV2) -> ILaunchCollectionV2Dispatcher {
    start_cheat_caller_address(env.factory.contract_address, who);
    let address = env.factory.create_collection(p);
    stop_cheat_caller_address(env.factory.contract_address);
    ILaunchCollectionV2Dispatcher { contract_address: address }
}

fn setup_with(p: CollectionParamsV2) -> Col {
    let env = setup_platform();
    Col { env, nft: create_as(env, CREATOR(), p) }
}

fn setup() -> Col {
    setup_with(params())
}

fn buy(c: Col, who: ContractAddress, quantity: u32) {
    start_cheat_caller_address(c.env.strk.contract_address, who);
    c.env.strk.approve(c.nft.contract_address, c.nft.mint_price() * quantity.into());
    stop_cheat_caller_address(c.env.strk.contract_address);
    start_cheat_caller_address(c.nft.contract_address, who);
    c.nft.mint(quantity);
    stop_cheat_caller_address(c.nft.contract_address);
}

fn as_creator(c: Col) {
    start_cheat_caller_address(c.nft.contract_address, CREATOR());
}

fn erc721(c: Col) -> IERC721Dispatcher {
    IERC721Dispatcher { contract_address: c.nft.contract_address }
}

// ---------------------------------------------------------------------------
// sha256 commitment encoding
// ---------------------------------------------------------------------------

#[test]
fn test_sha256_matches_reference_values() {
    assert(sha256_u256(@BASE_URI()) == COMMIT, 'metadataCID');
    let other: ByteArray = "ipfs://otherCID/";
    assert(
        sha256_u256(@other) == 0xb3f4b74e1eca4e1a367a164a0ab8cb1dca2fcdc54cfc938000dde7f7511243d3,
        'otherCID',
    );
    let empty: ByteArray = "";
    assert(
        sha256_u256(@empty) == 0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855,
        'empty',
    );
}

// ---------------------------------------------------------------------------
// Factory v2
// ---------------------------------------------------------------------------

#[test]
fn test_factory_v2_registry_and_info() {
    let c = setup();
    let env = c.env;
    assert(env.factory.collection_count() == 1, 'count');
    assert(env.factory.is_collection(c.nft.contract_address), 'is_collection');
    assert(env.factory.is_known_collection(c.nft.contract_address), 'known');
    assert(env.factory.legacy_factory() == env.legacy.contract_address, 'legacy');
    let info = env.factory.platform_info();
    assert(info.collection_class_hash == class_of("LaunchCollectionV2"), 'class');
    assert(info.platform_fee_bps == FEE_BPS, 'fee');
    let entry = env.factory.collection_entry(c.nft.contract_address);
    assert(entry.creator == CREATOR() && entry.platform_fee_bps == FEE_BPS, 'entry');
    assert(c.nft.factory() == env.factory.contract_address, 'factory');
    assert(env.factory.creator_collection_count(CREATOR()) == 1, 'creator count');
}

#[test]
fn test_legacy_collections_are_known() {
    let env = setup_platform();
    let p = CollectionParams {
        name: "Old",
        symbol: "OLD",
        contract_uri: "ipfs://c/c.json",
        unrevealed_uri: "ipfs://h/h.json",
        base_uri: "",
        max_supply: 10,
        mint_price: PRICE,
        max_per_wallet: 0,
        mint_start: 0,
        royalty_bps: 0,
        treasury: ZERO(),
    };
    start_cheat_caller_address(env.legacy.contract_address, CREATOR());
    let old = env.legacy.create_collection(p);
    stop_cheat_caller_address(env.legacy.contract_address);
    assert(!env.factory.is_collection(old), 'not v2');
    assert(env.factory.is_known_collection(old), 'known via legacy');
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_v1_collection_refused_as_payout() {
    let env = setup_platform();
    let p = CollectionParams {
        name: "Old",
        symbol: "OLD",
        contract_uri: "ipfs://c/c.json",
        unrevealed_uri: "ipfs://h/h.json",
        base_uri: "",
        max_supply: 10,
        mint_price: PRICE,
        max_per_wallet: 0,
        mint_start: 0,
        royalty_bps: 0,
        treasury: ZERO(),
    };
    start_cheat_caller_address(env.legacy.contract_address, CREATOR());
    let old = env.legacy.create_collection(p);
    stop_cheat_caller_address(env.legacy.contract_address);
    let mut q = params();
    q.treasury = old;
    create_as(env, CREATOR(), q);
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_set_treasury_refuses_v1_collection() {
    let c = setup();
    let p = CollectionParams {
        name: "Old",
        symbol: "OLD",
        contract_uri: "ipfs://c/c.json",
        unrevealed_uri: "ipfs://h/h.json",
        base_uri: "",
        max_supply: 10,
        mint_price: PRICE,
        max_per_wallet: 0,
        mint_start: 0,
        royalty_bps: 0,
        treasury: ZERO(),
    };
    start_cheat_caller_address(c.env.legacy.contract_address, CREATOR());
    let old = c.env.legacy.create_collection(p);
    stop_cheat_caller_address(c.env.legacy.contract_address);
    as_creator(c);
    c.nft.set_treasury(old);
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_legacy_factory_refused_as_platform_treasury() {
    let env = setup_platform();
    start_cheat_caller_address(env.factory.contract_address, PLATFORM());
    env.factory.set_platform_treasury(env.legacy.contract_address);
}

#[test]
#[should_panic(expected: 'Creation is paused')]
fn test_factory_v2_pause() {
    let env = setup_platform();
    start_cheat_caller_address(env.factory.contract_address, PLATFORM());
    env.factory.set_creation_paused(true);
    stop_cheat_caller_address(env.factory.contract_address);
    create_as(env, CREATOR(), params());
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_factory_v2_owner_only() {
    let c = setup();
    start_cheat_caller_address(c.env.factory.contract_address, ALICE());
    c.env.factory.set_verified(c.nft.contract_address, true);
}

#[test]
fn test_factory_v2_verify_and_hide() {
    let c = setup();
    start_cheat_caller_address(c.env.factory.contract_address, PLATFORM());
    c.env.factory.set_verified(c.nft.contract_address, true);
    c.env.factory.set_hidden(c.nft.contract_address, true);
    let e = c.env.factory.collection_entry(c.nft.contract_address);
    assert(e.verified && e.hidden, 'flags');
}

// ---------------------------------------------------------------------------
// Paid mint (v1 rules kept)
// ---------------------------------------------------------------------------

#[test]
fn test_paid_mint_splits_in_same_tx() {
    let c = setup();
    let vault_before = c.env.strk.balance_of(PVAULT());
    let creator_before = c.env.strk.balance_of(CREATOR());
    buy(c, ALICE(), 2);
    let total = PRICE * 2;
    let fee = total * FEE_BPS.into() / 10_000;
    assert(c.env.strk.balance_of(PVAULT()) == vault_before + fee, 'fee');
    assert(c.env.strk.balance_of(CREATOR()) == creator_before + total - fee, 'creator');
    assert(c.env.strk.balance_of(c.nft.contract_address) == 0, 'holds nothing');
    assert(erc721(c).owner_of(1) == ALICE() && erc721(c).owner_of(2) == ALICE(), 'owners');
    let t = c.nft.trust_info();
    assert(t.public_minted == 2 && t.reserve_minted == 0 && t.price_locked, 'trust');
}

#[test]
#[should_panic(expected: 'Price must be > 0')]
fn test_zero_price_still_refused() {
    let mut p = params();
    p.mint_price = 0;
    setup_with(p);
}

// ---------------------------------------------------------------------------
// Declared creator reserve
// ---------------------------------------------------------------------------

#[test]
fn test_reserve_values() {
    let c = setup();
    let t = c.nft.trust_info();
    assert(t.version == 2, 'version');
    assert(t.creator_reserve == RESERVE && c.nft.creator_reserve() == RESERVE, 'reserve');
    assert(t.reveal_commitment == COMMIT && c.nft.reveal_commitment() == COMMIT, 'commit');
    assert(t.revealed_at == 0 && t.auto_freeze_at == 0 && !t.price_locked, 'fresh');
}

#[test]
#[should_panic(expected: 'Reserve above 10%')]
fn test_reserve_above_ten_percent_refused() {
    let mut p = params();
    p.creator_reserve = 11;
    setup_with(p);
}

#[test]
#[should_panic(expected: 'Reserve above 10%')]
fn test_tiny_supply_has_no_reserve() {
    let mut p = params();
    p.max_supply = 9;
    p.creator_reserve = 1;
    setup_with(p);
}

#[test]
fn test_reserve_mint_is_free_and_open() {
    let c = setup();
    let creator_before = c.env.strk.balance_of(CREATOR());
    as_creator(c);
    c.nft.reserve_mint(FRIEND(), 3);
    c.nft.reserve_mint(CREATOR(), 7);
    stop_cheat_caller_address(c.nft.contract_address);
    assert(c.env.strk.balance_of(CREATOR()) == creator_before, 'free');
    assert(erc721(c).owner_of(1) == FRIEND() && erc721(c).owner_of(10) == CREATOR(), 'owners');
    let t = c.nft.trust_info();
    assert(t.reserve_minted == 10 && t.public_minted == 0 && !t.price_locked, 'counts');
    assert(c.nft.total_supply() == 10, 'supply');
}

#[test]
#[should_panic(expected: 'Creator reserve exceeded')]
fn test_reserve_cannot_be_exceeded() {
    let c = setup();
    as_creator(c);
    c.nft.reserve_mint(CREATOR(), 10);
    c.nft.reserve_mint(CREATOR(), 1);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_owner_can_reserve_mint() {
    let c = setup();
    start_cheat_caller_address(c.nft.contract_address, ALICE());
    c.nft.reserve_mint(ALICE(), 1);
}

#[test]
#[should_panic(expected: 'Creator reserve exceeded')]
fn test_zero_reserve_blocks_owner_paid_mint() {
    let mut p = params();
    p.creator_reserve = 0;
    let c = setup_with(p);
    // The creator's own "paid" mint mostly pays the creator: it must come from the reserve.
    buy(c, CREATOR(), 1);
}

#[test]
fn test_owner_paid_mint_counts_against_reserve() {
    let c = setup();
    buy(c, CREATOR(), 4);
    let t = c.nft.trust_info();
    assert(t.reserve_minted == 4 && t.public_minted == 0 && !t.price_locked, 'counted');
}

#[test]
#[should_panic(expected: 'Creator reserve exceeded')]
fn test_payout_wallet_mint_counts_against_reserve() {
    let mut p = params();
    p.treasury = VAULT();
    let c = setup_with(p);
    buy(c, VAULT(), 10);
    buy(c, VAULT(), 1);
}

#[test]
fn test_reserve_mint_works_while_sale_paused_and_before_start() {
    let mut p = params();
    p.mint_start = T0 + 3600;
    let c = setup_with(p);
    as_creator(c);
    c.nft.set_sale_active(false);
    c.nft.reserve_mint(CREATOR(), 2);
    assert(c.nft.total_supply() == 2, 'minted');
}

#[test]
#[should_panic(expected: 'Exceeds max supply')]
fn test_reserve_mint_respects_supply() {
    let mut p = params();
    p.max_supply = 10;
    p.creator_reserve = 1;
    let c = setup_with(p);
    buy(c, ALICE(), 10);
    as_creator(c);
    c.nft.reserve_mint(CREATOR(), 1);
}

#[test]
#[should_panic(expected: 'Too many in one tx')]
fn test_reserve_mint_per_tx_limit() {
    let mut p = params();
    p.max_supply = 1000;
    p.creator_reserve = 100;
    let c = setup_with(p);
    as_creator(c);
    c.nft.reserve_mint(CREATOR(), 21);
}

// ---------------------------------------------------------------------------
// Locked reveal
// ---------------------------------------------------------------------------

#[test]
fn test_reveal_with_committed_uri() {
    let c = setup();
    buy(c, ALICE(), 1);
    start_cheat_block_timestamp_global(T0 + 100);
    as_creator(c);
    c.nft.reveal(BASE_URI());
    let meta = IERC721MetadataDispatcher { contract_address: c.nft.contract_address };
    assert(meta.token_uri(1) == "ipfs://metadataCID/1", 'uri');
    let t = c.nft.trust_info();
    assert(t.revealed_at == T0 + 100 && t.auto_freeze_at == T0 + 100 + WEEK, 'times');
}

#[test]
#[should_panic(expected: 'Reveal does not match commit')]
fn test_reveal_with_other_uri_refused() {
    let c = setup();
    as_creator(c);
    c.nft.reveal("ipfs://otherCID/");
}

#[test]
#[should_panic(expected: 'Reveal does not match commit')]
fn test_revealed_from_start_must_match_commitment() {
    let mut p = params();
    p.base_uri = "ipfs://otherCID/";
    setup_with(p);
}

#[test]
fn test_revealed_from_start_with_matching_commitment() {
    let mut p = params();
    p.base_uri = BASE_URI();
    let c = setup_with(p);
    assert(c.nft.is_revealed(), 'revealed');
    assert(c.nft.trust_info().auto_freeze_at == T0 + WEEK, 'auto freeze');
}

#[test]
fn test_without_commitment_reveal_is_free_until_frozen() {
    let mut p = params();
    p.reveal_commitment = 0;
    let c = setup_with(p);
    as_creator(c);
    c.nft.reveal("ipfs://otherCID/");
    c.nft.reveal(BASE_URI());
    assert(c.nft.base_uri() == BASE_URI(), 'fixed');
}

// ---------------------------------------------------------------------------
// Auto-freeze
// ---------------------------------------------------------------------------

#[test]
fn test_auto_freeze_after_seven_days() {
    let mut p = params();
    p.reveal_commitment = 0;
    let c = setup_with(p);
    as_creator(c);
    c.nft.reveal(BASE_URI());
    assert(!c.nft.is_metadata_frozen(), 'not yet');
    start_cheat_block_timestamp_global(T0 + WEEK - 1);
    assert(!c.nft.is_metadata_frozen(), 'one second left');
    assert(!c.nft.launch_info().metadata_frozen, 'info not yet');
    start_cheat_block_timestamp_global(T0 + WEEK);
    assert(c.nft.is_metadata_frozen(), 'frozen');
    assert(c.nft.launch_info().metadata_frozen, 'info frozen');
}

#[test]
#[should_panic(expected: 'Metadata is frozen')]
fn test_reveal_refused_after_auto_freeze() {
    let mut p = params();
    p.reveal_commitment = 0;
    let c = setup_with(p);
    as_creator(c);
    c.nft.reveal(BASE_URI());
    start_cheat_block_timestamp_global(T0 + WEEK);
    c.nft.reveal("ipfs://otherCID/");
}

#[test]
#[should_panic(expected: 'Metadata is frozen')]
fn test_placeholder_refused_after_auto_freeze() {
    let c = setup();
    as_creator(c);
    c.nft.reveal(BASE_URI());
    start_cheat_block_timestamp_global(T0 + WEEK);
    c.nft.set_unrevealed_uri("ipfs://new/hidden.json");
}

#[test]
fn test_second_reveal_does_not_extend_auto_freeze() {
    let mut p = params();
    p.reveal_commitment = 0;
    let c = setup_with(p);
    as_creator(c);
    c.nft.reveal("ipfs://otherCID/");
    start_cheat_block_timestamp_global(T0 + 3 * 86400);
    c.nft.reveal(BASE_URI());
    assert(c.nft.trust_info().auto_freeze_at == T0 + WEEK, 'window from first reveal');
}

#[test]
fn test_manual_freeze_still_works() {
    let c = setup();
    as_creator(c);
    c.nft.reveal(BASE_URI());
    c.nft.freeze_metadata();
    assert(c.nft.is_metadata_frozen(), 'frozen');
}

#[test]
#[should_panic(expected: 'Not revealed yet')]
fn test_freeze_needs_reveal() {
    let c = setup();
    as_creator(c);
    c.nft.freeze_metadata();
}

// ---------------------------------------------------------------------------
// Price lock
// ---------------------------------------------------------------------------

#[test]
fn test_price_can_go_up_before_any_public_mint() {
    let c = setup();
    as_creator(c);
    c.nft.reserve_mint(CREATOR(), 5);
    c.nft.set_mint_price(PRICE * 2);
    assert(c.nft.mint_price() == PRICE * 2, 'raised');
}

#[test]
fn test_price_can_go_down_after_public_mint() {
    let c = setup();
    buy(c, ALICE(), 1);
    as_creator(c);
    c.nft.set_mint_price(PRICE / 2);
    assert(c.nft.mint_price() == PRICE / 2, 'lowered');
    c.nft.set_mint_price(PRICE / 2);
}

#[test]
#[should_panic(expected: 'Price can only go down')]
fn test_price_cannot_go_up_after_public_mint() {
    let c = setup();
    buy(c, BOB(), 1);
    as_creator(c);
    c.nft.set_mint_price(PRICE + 1);
}

#[test]
#[should_panic(expected: 'Price must be > 0')]
fn test_price_never_zero_in_v2() {
    let c = setup();
    as_creator(c);
    c.nft.set_mint_price(0);
}

// ---------------------------------------------------------------------------
// Other v1 rules kept by v2
// ---------------------------------------------------------------------------

#[test]
#[should_panic(expected: 'Wallet limit reached')]
fn test_wallet_limit_kept() {
    let mut p = params();
    p.max_per_wallet = 2;
    let c = setup_with(p);
    buy(c, ALICE(), 2);
    buy(c, ALICE(), 1);
}

#[test]
#[should_panic(expected: 'Mint has not started')]
fn test_mint_start_kept() {
    let mut p = params();
    p.mint_start = T0 + 10;
    let c = setup_with(p);
    buy(c, ALICE(), 1);
}

#[test]
#[should_panic(expected: 'Invalid max supply')]
fn test_supply_only_goes_down_kept() {
    let c = setup();
    as_creator(c);
    c.nft.reduce_max_supply(SUPPLY + 1);
}

#[test]
#[should_panic(expected: 'Royalty above 10%')]
fn test_royalty_cap_kept() {
    let c = setup();
    as_creator(c);
    c.nft.set_royalty(CREATOR(), 1001);
}
