// STRK NFT Launch test suite — run with:  snforge test
use openzeppelin_interfaces::access::ownable::{
    IOwnableTwoStepDispatcher, IOwnableTwoStepDispatcherTrait,
};
use openzeppelin_interfaces::erc20::{IERC20Dispatcher, IERC20DispatcherTrait};
use openzeppelin_interfaces::erc2981::{IERC2981Dispatcher, IERC2981DispatcherTrait, IERC2981_ID};
use openzeppelin_interfaces::erc721::{
    IERC721Dispatcher, IERC721DispatcherTrait, IERC721MetadataDispatcher,
    IERC721MetadataDispatcherTrait, IERC721_ID,
};
use openzeppelin_interfaces::introspection::{ISRC5Dispatcher, ISRC5DispatcherTrait};
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, declare, start_cheat_block_timestamp_global,
    start_cheat_caller_address, stop_cheat_caller_address,
};
use starknet::{ClassHash, ContractAddress};
use strknftlaunch::launch_collection::{
    ILaunchCollectionSafeDispatcher, ILaunchCollectionSafeDispatcherTrait,
};
use strknftlaunch::launchpad_factory::{
    ILaunchpadFactorySafeDispatcher, ILaunchpadFactorySafeDispatcherTrait,
};
use strknftlaunch::{
    CollectionParams, ILaunchCollectionDispatcher, ILaunchCollectionDispatcherTrait,
    ILaunchpadFactoryDispatcher, ILaunchpadFactoryDispatcherTrait,
};

// 44 STRK (18 decimals)
const PRICE: u256 = 44_000_000_000_000_000_000;
const BIG_BALANCE: u256 = 1_000_000_000_000_000_000_000_000; // 1M STRK
const SUPPLY: u256 = 10;
const LIMIT: u32 = 5;
const FEE_BPS: u16 = 500; // 5%
const T0: u64 = 1_800_000_000;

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
fn ZERO() -> ContractAddress {
    0.try_into().unwrap()
}

fn CONTRACT_URI() -> ByteArray {
    "ipfs://collectionCID/collection.json"
}
fn HIDDEN_URI() -> ByteArray {
    "ipfs://hiddenCID/hidden.json"
}
fn BASE_URI() -> ByteArray {
    "ipfs://metadataCID/"
}

fn repeat(n: usize) -> ByteArray {
    let mut out: ByteArray = "";
    let mut i = 0;
    while i < n {
        out.append_byte(97); // 'a'
        i += 1;
    }
    out
}

fn fee_of(total: u256, bps: u16) -> u256 {
    total * bps.into() / 10_000
}

fn params() -> CollectionParams {
    CollectionParams {
        name: "Superposed",
        symbol: "QBIT",
        contract_uri: CONTRACT_URI(),
        unrevealed_uri: HIDDEN_URI(),
        base_uri: "",
        max_supply: SUPPLY,
        mint_price: PRICE,
        max_per_wallet: LIMIT,
        mint_start: 0,
        royalty_bps: 500,
        treasury: ZERO(),
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

#[derive(Drop, Copy)]
struct Env {
    factory: ILaunchpadFactoryDispatcher,
    strk: IERC20Dispatcher,
    class_hash: ClassHash,
}

#[derive(Drop, Copy)]
struct Col {
    env: Env,
    nft: ILaunchCollectionDispatcher,
}

fn deploy_strk() -> IERC20Dispatcher {
    let class = declare("MockSTRK").unwrap().contract_class();
    let mut calldata: Array<felt252> = array![];
    ALICE().serialize(ref calldata);
    BIG_BALANCE.serialize(ref calldata);
    let (address, _) = class.deploy(@calldata).unwrap();
    let strk = IERC20Dispatcher { contract_address: address };
    // Fund Bob and the creator as well.
    start_cheat_caller_address(address, ALICE());
    strk.transfer(BOB(), 1_000_000_000_000_000_000_000);
    strk.transfer(CREATOR(), 1_000_000_000_000_000_000_000);
    stop_cheat_caller_address(address);
    strk
}

fn collection_class_hash() -> ClassHash {
    *declare("LaunchCollection").unwrap().contract_class().class_hash
}

fn factory_calldata(
    owner: ContractAddress,
    class_hash: ClassHash,
    token: ContractAddress,
    treasury: ContractAddress,
    fee_bps: u16,
) -> Array<felt252> {
    let mut calldata: Array<felt252> = array![];
    owner.serialize(ref calldata);
    class_hash.serialize(ref calldata);
    token.serialize(ref calldata);
    treasury.serialize(ref calldata);
    fee_bps.serialize(ref calldata);
    calldata
}

fn setup_platform_with(fee_bps: u16) -> Env {
    start_cheat_block_timestamp_global(T0);
    let strk = deploy_strk();
    let class_hash = collection_class_hash();
    let factory_class = declare("LaunchpadFactory").unwrap().contract_class();
    let calldata = factory_calldata(PLATFORM(), class_hash, strk.contract_address, PVAULT(), fee_bps);
    let (address, _) = factory_class.deploy(@calldata).unwrap();
    Env { factory: ILaunchpadFactoryDispatcher { contract_address: address }, strk, class_hash }
}

fn setup_platform() -> Env {
    setup_platform_with(FEE_BPS)
}

fn create_as(env: Env, who: ContractAddress, p: CollectionParams) -> ILaunchCollectionDispatcher {
    start_cheat_caller_address(env.factory.contract_address, who);
    let address = env.factory.create_collection(p);
    stop_cheat_caller_address(env.factory.contract_address);
    ILaunchCollectionDispatcher { contract_address: address }
}

fn setup_with(p: CollectionParams) -> Col {
    let env = setup_platform();
    Col { env, nft: create_as(env, CREATOR(), p) }
}

fn setup() -> Col {
    setup_with(params())
}

fn unlimited() -> Col {
    let mut p = params();
    p.max_per_wallet = 0;
    p.max_supply = 100;
    setup_with(p)
}

fn approve(c: Col, who: ContractAddress, amount: u256) {
    start_cheat_caller_address(c.env.strk.contract_address, who);
    c.env.strk.approve(c.nft.contract_address, amount);
    stop_cheat_caller_address(c.env.strk.contract_address);
}

fn mint_as(c: Col, who: ContractAddress, quantity: u32) {
    start_cheat_caller_address(c.nft.contract_address, who);
    c.nft.mint(quantity);
    stop_cheat_caller_address(c.nft.contract_address);
}

fn buy(c: Col, who: ContractAddress, quantity: u32) {
    approve(c, who, c.nft.mint_price() * quantity.into());
    mint_as(c, who, quantity);
}

fn as_creator(c: Col) {
    start_cheat_caller_address(c.nft.contract_address, CREATOR());
}

fn as_platform(env: Env) {
    start_cheat_caller_address(env.factory.contract_address, PLATFORM());
}

fn erc721(c: Col) -> IERC721Dispatcher {
    IERC721Dispatcher { contract_address: c.nft.contract_address }
}

fn metadata(c: Col) -> IERC721MetadataDispatcher {
    IERC721MetadataDispatcher { contract_address: c.nft.contract_address }
}

fn contains(data: Span<felt252>, expected: felt252) -> bool {
    let mut found = false;
    for item in data {
        if *item == expected {
            found = true;
        }
    }
    found
}

/// create_collection must revert and the revert data must contain `expected`.
#[feature("safe_dispatcher")]
fn assert_create_fails_on(env: Env, p: CollectionParams, expected: felt252) {
    let safe = ILaunchpadFactorySafeDispatcher { contract_address: env.factory.contract_address };
    start_cheat_caller_address(env.factory.contract_address, CREATOR());
    match safe.create_collection(p) {
        Result::Ok(_) => panic!("create_collection should fail"),
        Result::Err(data) => assert!(contains(data.span(), expected), "unexpected error"),
    }
    stop_cheat_caller_address(env.factory.contract_address);
    assert_eq!(env.factory.collection_count(), 0);
}

fn assert_create_fails(p: CollectionParams, expected: felt252) {
    assert_create_fails_on(setup_platform(), p, expected);
}

fn assert_factory_deploy_fails(calldata: Array<felt252>, expected: felt252) {
    let factory_class = declare("LaunchpadFactory").unwrap().contract_class();
    match factory_class.deploy(@calldata) {
        Result::Ok(_) => panic!("deploy should fail"),
        Result::Err(data) => assert!(contains(data.span(), expected), "unexpected error"),
    }
}

// ===========================================================================
// Factory: deployment
// ===========================================================================

#[test]
fn test_factory_constructor_state() {
    let env = setup_platform();
    let info = env.factory.platform_info();
    assert_eq!(info.owner, PLATFORM());
    assert_eq!(info.platform_treasury, PVAULT());
    assert_eq!(info.platform_fee_bps, 500);
    assert_eq!(info.max_platform_fee_bps, 1000);
    assert_eq!(info.payment_token, env.strk.contract_address);
    assert_eq!(info.collection_class_hash, env.class_hash);
    assert_eq!(info.collection_count, 0);
    assert!(!info.creation_paused);
    assert_eq!(env.factory.platform_treasury(), PVAULT());
    assert_eq!(env.factory.platform_fee_bps(), 500);
    assert_eq!(env.factory.payment_token(), env.strk.contract_address);
    assert_eq!(env.factory.collection_class_hash(), env.class_hash);
    let ownable = IOwnableTwoStepDispatcher { contract_address: env.factory.contract_address };
    assert_eq!(ownable.owner(), PLATFORM());
}

#[test]
fn test_factory_rejects_fee_above_10_percent() {
    let strk = deploy_strk();
    let calldata = factory_calldata(
        PLATFORM(), collection_class_hash(), strk.contract_address, PVAULT(), 1001,
    );
    assert_factory_deploy_fails(calldata, 'Platform fee above 10%');
}

#[test]
fn test_factory_rejects_zero_owner() {
    let strk = deploy_strk();
    let calldata = factory_calldata(
        ZERO(), collection_class_hash(), strk.contract_address, PVAULT(), 500,
    );
    assert_factory_deploy_fails(calldata, 'New owner is the zero address');
}

#[test]
fn test_factory_rejects_zero_treasury() {
    let strk = deploy_strk();
    let calldata = factory_calldata(
        PLATFORM(), collection_class_hash(), strk.contract_address, ZERO(), 500,
    );
    assert_factory_deploy_fails(calldata, 'Zero address');
}

#[test]
fn test_factory_rejects_token_as_treasury() {
    let strk = deploy_strk();
    let calldata = factory_calldata(
        PLATFORM(), collection_class_hash(), strk.contract_address, strk.contract_address, 500,
    );
    assert_factory_deploy_fails(calldata, 'Invalid treasury');
}

#[test]
fn test_factory_rejects_zero_class_hash() {
    let strk = deploy_strk();
    let zero_hash: ClassHash = 0.try_into().unwrap();
    let calldata = factory_calldata(PLATFORM(), zero_hash, strk.contract_address, PVAULT(), 500);
    assert_factory_deploy_fails(calldata, 'Zero class hash');
}

// ===========================================================================
// Factory: creating collections + registry
// ===========================================================================

#[test]
fn test_create_registers_collection() {
    let c = setup();
    let factory = c.env.factory;
    let addr = c.nft.contract_address;

    assert_eq!(factory.collection_count(), 1);
    assert_eq!(factory.collection_at(0), addr);
    assert!(factory.is_collection(addr));
    let entry = factory.collection_entry(addr);
    assert_eq!(entry.collection, addr);
    assert_eq!(entry.creator, CREATOR());
    assert_eq!(entry.index, 0);
    assert_eq!(entry.created_at, T0);
    assert_eq!(entry.platform_fee_bps, 500);
    assert!(!entry.verified);
    assert!(!entry.hidden);
    assert_eq!(factory.creator_collection_count(CREATOR()), 1);
    assert_eq!(factory.creator_collection_at(CREATOR(), 0), addr);
}

#[test]
fn test_new_collection_state() {
    let c = setup();
    let info = c.nft.launch_info();
    assert_eq!(info.total_minted, 0);
    assert_eq!(info.max_supply, SUPPLY);
    assert_eq!(info.mint_price, PRICE);
    assert_eq!(info.payment_token, c.env.strk.contract_address);
    assert!(info.sale_active);
    assert_eq!(info.max_per_wallet, LIMIT);
    assert!(!info.revealed);
    assert_eq!(info.mint_start, 0);
    assert_eq!(info.now, T0);
    assert!(!info.metadata_frozen);
    assert_eq!(info.platform_fee_bps, 500);
    assert_eq!(info.royalty_bps, 500);
    assert_eq!(info.owner, CREATOR());
    assert_eq!(info.treasury, CREATOR());
    assert_eq!(info.factory, c.env.factory.contract_address);

    // mint_info keeps the classic layout
    let mi = c.nft.mint_info();
    assert_eq!(mi.total_minted, 0);
    assert_eq!(mi.max_supply, SUPPLY);
    assert_eq!(mi.mint_price, PRICE);
    assert!(mi.sale_active);

    assert_eq!(c.nft.factory(), c.env.factory.contract_address);
    assert_eq!(c.nft.platform_fee_bps(), 500);
    assert_eq!(c.nft.contract_uri(), CONTRACT_URI());
    assert_eq!(c.nft.unrevealed_uri(), HIDDEN_URI());
    assert_eq!(c.nft.base_uri(), "");
    assert_eq!(metadata(c).name(), "Superposed");
    assert_eq!(metadata(c).symbol(), "QBIT");
    let ownable = IOwnableTwoStepDispatcher { contract_address: c.nft.contract_address };
    assert_eq!(ownable.owner(), CREATOR());
    let src5 = ISRC5Dispatcher { contract_address: c.nft.contract_address };
    assert!(src5.supports_interface(IERC721_ID));
    assert!(src5.supports_interface(IERC2981_ID));
}

#[test]
fn test_is_collection_false_for_other_addresses() {
    let c = setup();
    assert!(!c.env.factory.is_collection(ALICE()));
    assert!(!c.env.factory.is_collection(c.env.strk.contract_address));
    assert!(!c.env.factory.is_collection(c.env.factory.contract_address));
}

#[test]
fn test_many_collections_and_pages() {
    let env = setup_platform();
    let a = create_as(env, CREATOR(), params());
    let b = create_as(env, ALICE(), params());
    let c = create_as(env, CREATOR(), params());
    assert!(a.contract_address != b.contract_address);
    assert!(b.contract_address != c.contract_address);
    assert_eq!(env.factory.collection_count(), 3);

    let all = env.factory.collections_page(0, 10);
    assert_eq!(all.len(), 3);
    assert_eq!(*all.at(0).collection, a.contract_address);
    assert_eq!(*all.at(1).collection, b.contract_address);
    assert_eq!(*all.at(1).creator, ALICE());
    assert_eq!(*all.at(2).index, 2);

    let middle = env.factory.collections_page(1, 1);
    assert_eq!(middle.len(), 1);
    assert_eq!(*middle.at(0).collection, b.contract_address);

    assert_eq!(env.factory.collections_page(2, 100).len(), 1);
    assert_eq!(env.factory.collections_page(3, 5).len(), 0);
    assert_eq!(env.factory.collections_page(1000, 1000).len(), 0);

    assert_eq!(env.factory.creator_collection_count(CREATOR()), 2);
    assert_eq!(env.factory.creator_collection_at(CREATOR(), 1), c.contract_address);
    assert_eq!(env.factory.creator_collection_count(ALICE()), 1);
    assert_eq!(env.factory.creator_collection_count(BOB()), 0);
}

#[test]
#[should_panic(expected: 'Index out of range')]
fn test_collection_at_out_of_range() {
    let c = setup();
    c.env.factory.collection_at(1);
}

#[test]
#[should_panic(expected: 'Index out of range')]
fn test_creator_collection_at_out_of_range() {
    let c = setup();
    c.env.factory.creator_collection_at(ALICE(), 0);
}

#[test]
#[should_panic(expected: 'Not a launchpad collection')]
fn test_collection_entry_of_unknown_address() {
    let env = setup_platform();
    env.factory.collection_entry(ALICE());
}

#[test]
fn test_treasury_param_sets_payout_and_royalty_receiver() {
    let mut p = params();
    p.treasury = VAULT();
    let c = setup_with(p);
    assert_eq!(c.nft.treasury(), VAULT());
    let royalty = IERC2981Dispatcher { contract_address: c.nft.contract_address };
    let (receiver, _) = royalty.royalty_info(1, 1_000);
    assert_eq!(receiver, VAULT());
}

#[test]
fn test_base_uri_at_creation_reveals_immediately() {
    let mut p = params();
    p.base_uri = BASE_URI();
    let c = setup_with(p);
    assert!(c.nft.is_revealed());
    buy(c, ALICE(), 2);
    assert_eq!(metadata(c).token_uri(2), "ipfs://metadataCID/2");
}

// ---- Rules every collection must follow ----

#[test]
fn test_create_rejects_zero_price() {
    let mut p = params();
    p.mint_price = 0;
    assert_create_fails(p, 'Price must be > 0');
}

#[test]
fn test_create_rejects_zero_supply() {
    let mut p = params();
    p.max_supply = 0;
    assert_create_fails(p, 'Invalid max supply');
}

#[test]
fn test_create_rejects_supply_above_cap() {
    let mut p = params();
    p.max_supply = 100_001;
    assert_create_fails(p, 'Invalid max supply');
}

#[test]
fn test_create_accepts_supply_at_cap() {
    let mut p = params();
    p.max_supply = 100_000;
    let c = setup_with(p);
    assert_eq!(c.nft.max_supply(), 100_000);
}

#[test]
fn test_create_rejects_empty_name() {
    let mut p = params();
    p.name = "";
    assert_create_fails(p, 'Invalid name');
}

#[test]
fn test_create_rejects_long_name() {
    let mut p = params();
    p.name = repeat(65);
    assert_create_fails(p, 'Invalid name');
}

#[test]
fn test_create_rejects_empty_symbol() {
    let mut p = params();
    p.symbol = "";
    assert_create_fails(p, 'Invalid symbol');
}

#[test]
fn test_create_rejects_long_symbol() {
    let mut p = params();
    p.symbol = repeat(17);
    assert_create_fails(p, 'Invalid symbol');
}

#[test]
fn test_create_rejects_empty_contract_uri() {
    let mut p = params();
    p.contract_uri = "";
    assert_create_fails(p, 'URI is empty');
}

#[test]
fn test_create_rejects_too_long_contract_uri() {
    let mut p = params();
    p.contract_uri = repeat(2049);
    assert_create_fails(p, 'URI too long');
}

#[test]
fn test_create_accepts_max_length_contract_uri() {
    let mut p = params();
    p.contract_uri = repeat(2048);
    let c = setup_with(p);
    assert_eq!(c.nft.contract_uri().len(), 2048);
}

#[test]
fn test_create_rejects_empty_unrevealed_uri() {
    let mut p = params();
    p.unrevealed_uri = "";
    assert_create_fails(p, 'URI is empty');
}

#[test]
fn test_create_rejects_royalty_above_10_percent() {
    let mut p = params();
    p.royalty_bps = 1001;
    assert_create_fails(p, 'Royalty above 10%');
}

#[test]
fn test_create_rejects_base_uri_without_slash() {
    let mut p = params();
    p.base_uri = "ipfs://metadataCID";
    assert_create_fails(p, 'Base URI must end with /');
}

#[test]
fn test_create_rejects_token_as_treasury() {
    let env = setup_platform();
    let mut p = params();
    p.treasury = env.strk.contract_address;
    assert_create_fails_on(env, p, 'Invalid treasury');
}

#[test]
fn test_create_rejects_factory_as_treasury() {
    let env = setup_platform();
    let mut p = params();
    p.treasury = env.factory.contract_address;
    assert_create_fails_on(env, p, 'Invalid treasury');
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_create_rejects_collection_as_treasury() {
    let c = setup();
    let mut p = params();
    p.treasury = c.nft.contract_address;
    create_as(c.env, ALICE(), p);
}

// ===========================================================================
// Factory: platform owner controls
// ===========================================================================

#[test]
fn test_fee_change_only_affects_new_collections() {
    let c = setup();
    as_platform(c.env);
    c.env.factory.set_platform_fee_bps(800);
    stop_cheat_caller_address(c.env.factory.contract_address);

    let newer = create_as(c.env, ALICE(), params());
    assert_eq!(newer.platform_fee_bps(), 800);
    assert_eq!(c.env.factory.collection_entry(newer.contract_address).platform_fee_bps, 800);

    // The first collection keeps the fee it was created with.
    assert_eq!(c.nft.platform_fee_bps(), 500);
    assert_eq!(c.env.factory.collection_entry(c.nft.contract_address).platform_fee_bps, 500);
    buy(c, ALICE(), 1);
    assert_eq!(c.env.strk.balance_of(PVAULT()), fee_of(PRICE, 500));
}

#[test]
fn test_fee_can_be_set_to_10_percent_and_to_zero() {
    let env = setup_platform();
    as_platform(env);
    env.factory.set_platform_fee_bps(1000);
    assert_eq!(env.factory.platform_fee_bps(), 1000);
    env.factory.set_platform_fee_bps(0);
    assert_eq!(env.factory.platform_fee_bps(), 0);
}

#[test]
#[should_panic(expected: 'Platform fee above 10%')]
fn test_fee_cannot_exceed_10_percent() {
    let env = setup_platform();
    as_platform(env);
    env.factory.set_platform_fee_bps(1001);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_platform_owner_sets_fee() {
    let env = setup_platform();
    start_cheat_caller_address(env.factory.contract_address, ALICE());
    env.factory.set_platform_fee_bps(0);
}

#[test]
fn test_platform_treasury_change_redirects_fees() {
    let c = setup();
    as_platform(c.env);
    c.env.factory.set_platform_treasury(VAULT());
    stop_cheat_caller_address(c.env.factory.contract_address);
    buy(c, ALICE(), 1);
    assert_eq!(c.env.strk.balance_of(VAULT()), fee_of(PRICE, 500));
    assert_eq!(c.env.strk.balance_of(PVAULT()), 0);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_platform_owner_sets_treasury() {
    let env = setup_platform();
    start_cheat_caller_address(env.factory.contract_address, ALICE());
    env.factory.set_platform_treasury(ALICE());
}

#[test]
#[should_panic(expected: 'Zero address')]
fn test_platform_treasury_cannot_be_zero() {
    let env = setup_platform();
    as_platform(env);
    env.factory.set_platform_treasury(ZERO());
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_platform_treasury_cannot_be_factory() {
    let env = setup_platform();
    as_platform(env);
    env.factory.set_platform_treasury(env.factory.contract_address);
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_platform_treasury_cannot_be_token() {
    let env = setup_platform();
    as_platform(env);
    env.factory.set_platform_treasury(env.strk.contract_address);
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_platform_treasury_cannot_be_collection() {
    let c = setup();
    as_platform(c.env);
    c.env.factory.set_platform_treasury(c.nft.contract_address);
}

#[test]
fn test_verify_and_hide() {
    let c = setup();
    let factory = c.env.factory;
    let addr = c.nft.contract_address;
    as_platform(c.env);
    factory.set_verified(addr, true);
    assert!(factory.is_verified(addr));
    assert!(factory.collection_entry(addr).verified);
    factory.set_hidden(addr, true);
    assert!(factory.is_hidden(addr));
    let page = factory.collections_page(0, 10);
    assert!(*page.at(0).verified);
    assert!(*page.at(0).hidden);
    factory.set_verified(addr, false);
    factory.set_hidden(addr, false);
    let entry = factory.collection_entry(addr);
    assert!(!entry.verified);
    assert!(!entry.hidden);
    // Hiding is a site-level flag: the collection itself keeps working.
    stop_cheat_caller_address(factory.contract_address);
    as_platform(c.env);
    factory.set_hidden(addr, true);
    stop_cheat_caller_address(factory.contract_address);
    buy(c, ALICE(), 1);
    assert_eq!(c.nft.total_supply(), 1);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_platform_owner_can_verify() {
    let c = setup();
    start_cheat_caller_address(c.env.factory.contract_address, CREATOR());
    c.env.factory.set_verified(c.nft.contract_address, true);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_platform_owner_can_hide() {
    let c = setup();
    start_cheat_caller_address(c.env.factory.contract_address, ALICE());
    c.env.factory.set_hidden(c.nft.contract_address, true);
}

#[test]
#[should_panic(expected: 'Not a launchpad collection')]
fn test_cannot_verify_unknown_address() {
    let env = setup_platform();
    as_platform(env);
    env.factory.set_verified(ALICE(), true);
}

#[test]
fn test_creation_pause() {
    let c = setup();
    as_platform(c.env);
    c.env.factory.set_creation_paused(true);
    stop_cheat_caller_address(c.env.factory.contract_address);
    assert!(c.env.factory.creation_paused());

    // Existing collections are not affected.
    buy(c, ALICE(), 1);
    assert_eq!(c.nft.total_supply(), 1);

    as_platform(c.env);
    c.env.factory.set_creation_paused(false);
    stop_cheat_caller_address(c.env.factory.contract_address);
    create_as(c.env, ALICE(), params());
    assert_eq!(c.env.factory.collection_count(), 2);
}

#[test]
#[should_panic(expected: 'Creation is paused')]
fn test_cannot_create_while_paused() {
    let env = setup_platform();
    as_platform(env);
    env.factory.set_creation_paused(true);
    stop_cheat_caller_address(env.factory.contract_address);
    create_as(env, ALICE(), params());
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_platform_owner_can_pause() {
    let env = setup_platform();
    start_cheat_caller_address(env.factory.contract_address, ALICE());
    env.factory.set_creation_paused(true);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_platform_owner_has_no_power_over_collections() {
    let c = setup();
    start_cheat_caller_address(c.nft.contract_address, PLATFORM());
    c.nft.set_mint_price(1);
}

// ===========================================================================
// Collection: paid mint + fee split
// ===========================================================================

#[test]
fn test_mint_splits_payment_between_platform_and_creator() {
    let c = setup();
    let alice_before = c.env.strk.balance_of(ALICE());
    let creator_before = c.env.strk.balance_of(CREATOR());
    buy(c, ALICE(), 3);

    let total = PRICE * 3;
    let fee = fee_of(total, 500); // 6.6 STRK
    assert_eq!(fee, 6_600_000_000_000_000_000);
    assert_eq!(c.env.strk.balance_of(PVAULT()), fee);
    assert_eq!(c.env.strk.balance_of(CREATOR()), creator_before + total - fee);
    assert_eq!(c.env.strk.balance_of(ALICE()), alice_before - total);
    // Nothing stays in the collection or the factory; no allowance is left over.
    assert_eq!(c.env.strk.balance_of(c.nft.contract_address), 0);
    assert_eq!(c.env.strk.balance_of(c.env.factory.contract_address), 0);
    assert_eq!(c.env.strk.allowance(ALICE(), c.nft.contract_address), 0);

    assert_eq!(erc721(c).balance_of(ALICE()), 3);
    assert_eq!(erc721(c).owner_of(1), ALICE());
    assert_eq!(erc721(c).owner_of(3), ALICE());
    assert_eq!(c.nft.total_supply(), 3);
    assert_eq!(c.nft.minted_by(ALICE()), 3);
}

#[test]
fn test_quote_matches_payment() {
    let c = setup();
    let (total, fee, creator) = c.nft.quote(3);
    assert_eq!(total, PRICE * 3);
    assert_eq!(fee, fee_of(PRICE * 3, 500));
    assert_eq!(total, fee + creator);
}

#[test]
fn test_fee_rounds_down_on_tiny_price() {
    let mut p = params();
    p.mint_price = 19; // 19 wei: 5% = 0.95 -> 0
    let c = setup_with(p);
    buy(c, ALICE(), 1);
    assert_eq!(c.env.strk.balance_of(PVAULT()), 0);
    assert_eq!(c.env.strk.allowance(ALICE(), c.nft.contract_address), 0);
    assert_eq!(c.nft.total_supply(), 1);
}

#[test]
fn test_zero_fee_collection_pays_creator_everything() {
    let env = setup_platform_with(0);
    let c = Col { env, nft: create_as(env, CREATOR(), params()) };
    let creator_before = env.strk.balance_of(CREATOR());
    buy(c, ALICE(), 2);
    assert_eq!(env.strk.balance_of(PVAULT()), 0);
    assert_eq!(env.strk.balance_of(CREATOR()), creator_before + PRICE * 2);
}

#[test]
fn test_ten_percent_fee_collection() {
    let env = setup_platform_with(1000);
    let c = Col { env, nft: create_as(env, CREATOR(), params()) };
    buy(c, ALICE(), 1);
    assert_eq!(env.strk.balance_of(PVAULT()), PRICE / 10);
}

#[test]
fn test_creator_pays_like_everyone() {
    // The creator has no free path: minting their own collection costs the same,
    // and the platform fee is still paid.
    let c = setup();
    let before = c.env.strk.balance_of(CREATOR());
    buy(c, CREATOR(), 1);
    assert_eq!(c.env.strk.balance_of(PVAULT()), fee_of(PRICE, 500));
    assert_eq!(c.env.strk.balance_of(CREATOR()), before - fee_of(PRICE, 500));
    assert_eq!(erc721(c).owner_of(1), CREATOR());
}

#[test]
fn test_token_ids_are_sequential_across_buyers() {
    let c = setup();
    buy(c, ALICE(), 2);
    buy(c, BOB(), 1);
    assert_eq!(erc721(c).owner_of(2), ALICE());
    assert_eq!(erc721(c).owner_of(3), BOB());
}

#[test]
#[should_panic(expected: 'Mint has not started')]
fn test_mint_before_start_fails() {
    let mut p = params();
    p.mint_start = T0 + 100;
    let c = setup_with(p);
    approve(c, ALICE(), PRICE);
    mint_as(c, ALICE(), 1);
}

#[test]
fn test_mint_works_from_start_time() {
    let mut p = params();
    p.mint_start = T0 + 100;
    let c = setup_with(p);
    start_cheat_block_timestamp_global(T0 + 100);
    buy(c, ALICE(), 1);
    assert_eq!(c.nft.total_supply(), 1);
}

#[test]
#[should_panic(expected: 'Sale is not active')]
fn test_paused_sale_blocks_mint() {
    let c = setup();
    as_creator(c);
    c.nft.set_sale_active(false);
    stop_cheat_caller_address(c.nft.contract_address);
    approve(c, ALICE(), PRICE);
    mint_as(c, ALICE(), 1);
}

#[test]
#[should_panic(expected: 'Sale is not active')]
fn test_creator_cannot_mint_while_paused() {
    let c = setup();
    as_creator(c);
    c.nft.set_sale_active(false);
    c.nft.mint(1);
}

#[test]
#[should_panic(expected: 'ERC20: insufficient allowance')]
fn test_mint_without_approval_fails() {
    let c = setup();
    mint_as(c, ALICE(), 1);
}

#[test]
#[should_panic(expected: 'ERC20: insufficient allowance')]
fn test_mint_with_too_small_approval_fails() {
    let c = setup();
    approve(c, ALICE(), PRICE); // allowance for 1 token
    mint_as(c, ALICE(), 2);
}

#[test]
#[should_panic(expected: 'Quantity must be > 0')]
fn test_mint_zero_quantity_fails() {
    let c = setup();
    mint_as(c, ALICE(), 0);
}

#[test]
#[should_panic(expected: 'Wallet limit reached')]
fn test_wallet_limit() {
    let c = setup();
    approve(c, ALICE(), PRICE * 6);
    mint_as(c, ALICE(), 5);
    mint_as(c, ALICE(), 1);
}

#[test]
#[should_panic(expected: 'Too many in one tx')]
fn test_tx_limit() {
    let c = unlimited();
    approve(c, ALICE(), PRICE * 21);
    mint_as(c, ALICE(), 21);
}

#[test]
#[should_panic(expected: 'Exceeds max supply')]
fn test_cannot_exceed_max_supply() {
    let mut p = params();
    p.max_supply = 3;
    p.max_per_wallet = 0;
    let c = setup_with(p);
    approve(c, ALICE(), PRICE * 4);
    mint_as(c, ALICE(), 4);
}

// ===========================================================================
// Collection: creator controls
// ===========================================================================

#[test]
#[should_panic(expected: 'Price must be > 0')]
fn test_price_can_never_be_zero() {
    let c = setup();
    as_creator(c);
    c.nft.set_mint_price(0);
}

#[test]
fn test_price_change_applies_to_next_mint() {
    let c = setup();
    let new_price: u256 = 66_000_000_000_000_000_000;
    as_creator(c);
    c.nft.set_mint_price(new_price);
    stop_cheat_caller_address(c.nft.contract_address);
    let before = c.env.strk.balance_of(CREATOR());
    buy(c, ALICE(), 1);
    assert_eq!(c.env.strk.balance_of(CREATOR()), before + new_price - fee_of(new_price, 500));
}

#[test]
#[should_panic(expected: 'ERC20: insufficient allowance')]
fn test_price_increase_cannot_overcharge_buyer() {
    // A buyer who approved at the old price cannot be charged the new one.
    let c = setup();
    approve(c, ALICE(), PRICE);
    as_creator(c);
    c.nft.set_mint_price(PRICE * 2);
    stop_cheat_caller_address(c.nft.contract_address);
    mint_as(c, ALICE(), 1);
}

#[test]
fn test_mint_start_can_be_changed() {
    let c = setup();
    as_creator(c);
    c.nft.set_mint_start(T0 + 3600);
    assert_eq!(c.nft.mint_start(), T0 + 3600);
    assert_eq!(c.nft.launch_info().mint_start, T0 + 3600);
}

#[test]
fn test_max_per_wallet_can_be_changed() {
    let c = setup();
    as_creator(c);
    c.nft.set_max_per_wallet(1);
    assert_eq!(c.nft.max_per_wallet(), 1);
}

#[test]
fn test_set_treasury_redirects_payments() {
    let c = setup();
    as_creator(c);
    c.nft.set_treasury(VAULT());
    stop_cheat_caller_address(c.nft.contract_address);
    buy(c, ALICE(), 1);
    assert_eq!(c.env.strk.balance_of(VAULT()), PRICE - fee_of(PRICE, 500));
}

#[test]
#[should_panic(expected: 'Zero address')]
fn test_treasury_cannot_be_zero() {
    let c = setup();
    as_creator(c);
    c.nft.set_treasury(ZERO());
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_treasury_cannot_be_the_collection() {
    let c = setup();
    as_creator(c);
    c.nft.set_treasury(c.nft.contract_address);
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_treasury_cannot_be_payment_token() {
    let c = setup();
    as_creator(c);
    c.nft.set_treasury(c.env.strk.contract_address);
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_treasury_cannot_be_factory() {
    let c = setup();
    as_creator(c);
    c.nft.set_treasury(c.env.factory.contract_address);
}

#[test]
#[should_panic(expected: 'Invalid treasury')]
fn test_treasury_cannot_be_another_collection() {
    let c = setup();
    let other = create_as(c.env, ALICE(), params());
    as_creator(c);
    c.nft.set_treasury(other.contract_address);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_creator_can_set_treasury() {
    let c = setup();
    start_cheat_caller_address(c.nft.contract_address, ALICE());
    c.nft.set_treasury(ALICE());
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_creator_can_pause() {
    let c = setup();
    start_cheat_caller_address(c.nft.contract_address, ALICE());
    c.nft.set_sale_active(false);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_creator_can_change_price() {
    let c = setup();
    start_cheat_caller_address(c.nft.contract_address, ALICE());
    c.nft.set_mint_price(1);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_creator_can_change_start() {
    let c = setup();
    start_cheat_caller_address(c.nft.contract_address, ALICE());
    c.nft.set_mint_start(0);
}

#[test]
fn test_reduce_max_supply() {
    let c = setup();
    buy(c, BOB(), 3);
    as_creator(c);
    c.nft.reduce_max_supply(3);
    assert_eq!(c.nft.max_supply(), 3);
}

#[test]
#[should_panic(expected: 'Invalid max supply')]
fn test_max_supply_cannot_increase() {
    let c = setup();
    as_creator(c);
    c.nft.reduce_max_supply(SUPPLY + 1);
}

#[test]
#[should_panic(expected: 'Invalid max supply')]
fn test_max_supply_cannot_go_below_minted() {
    let c = setup();
    buy(c, BOB(), 3);
    as_creator(c);
    c.nft.reduce_max_supply(2);
}

#[test]
fn test_ownership_transfer_is_two_step() {
    let c = setup();
    let ownable = IOwnableTwoStepDispatcher { contract_address: c.nft.contract_address };
    as_creator(c);
    ownable.transfer_ownership(ALICE());
    stop_cheat_caller_address(c.nft.contract_address);
    assert_eq!(ownable.owner(), CREATOR());
    start_cheat_caller_address(c.nft.contract_address, ALICE());
    ownable.accept_ownership();
    c.nft.set_mint_price(1);
    assert_eq!(ownable.owner(), ALICE());
    assert_eq!(c.nft.mint_price(), 1);
}

// ===========================================================================
// Collection: metadata (hidden -> reveal -> freeze) + contract URI
// ===========================================================================

#[test]
fn test_token_uri_hidden_then_revealed() {
    let c = unlimited();
    buy(c, ALICE(), 7);
    assert_eq!(metadata(c).token_uri(7), HIDDEN_URI());
    as_creator(c);
    c.nft.reveal(BASE_URI());
    assert!(c.nft.is_revealed());
    assert_eq!(c.nft.base_uri(), BASE_URI());
    assert_eq!(metadata(c).token_uri(7), "ipfs://metadataCID/7");
    assert_eq!(metadata(c).token_uri(1), "ipfs://metadataCID/1");
}

#[test]
#[should_panic(expected: 'ERC721: invalid token ID')]
fn test_token_uri_of_unminted_token_fails() {
    let c = setup();
    metadata(c).token_uri(1);
}

#[test]
fn test_unrevealed_uri_can_be_updated() {
    let c = setup();
    buy(c, ALICE(), 1);
    as_creator(c);
    c.nft.set_unrevealed_uri("ipfs://newHidden/hidden.json");
    assert_eq!(c.nft.unrevealed_uri(), "ipfs://newHidden/hidden.json");
    assert_eq!(metadata(c).token_uri(1), "ipfs://newHidden/hidden.json");
}

#[test]
#[should_panic(expected: 'Metadata is frozen')]
fn test_frozen_metadata_cannot_change() {
    let c = setup();
    as_creator(c);
    c.nft.reveal(BASE_URI());
    c.nft.freeze_metadata();
    assert!(c.nft.is_metadata_frozen());
    c.nft.reveal("ipfs://another/");
}

#[test]
#[should_panic(expected: 'Metadata is frozen')]
fn test_frozen_hidden_uri_cannot_change() {
    let c = setup();
    as_creator(c);
    c.nft.reveal(BASE_URI());
    c.nft.freeze_metadata();
    c.nft.set_unrevealed_uri("ipfs://x/hidden.json");
}

#[test]
#[should_panic(expected: 'Not revealed yet')]
fn test_freeze_requires_reveal() {
    let c = setup();
    as_creator(c);
    c.nft.freeze_metadata();
}

#[test]
#[should_panic(expected: 'Base URI must end with /')]
fn test_reveal_requires_trailing_slash() {
    let c = setup();
    as_creator(c);
    c.nft.reveal("ipfs://metadataCID");
}

#[test]
#[should_panic(expected: 'URI is empty')]
fn test_reveal_rejects_empty_uri() {
    let c = setup();
    as_creator(c);
    c.nft.reveal("");
}

#[test]
#[should_panic(expected: 'URI too long')]
fn test_reveal_rejects_too_long_uri() {
    let c = setup();
    let mut uri = repeat(1024);
    uri.append_byte(47); // '/'
    as_creator(c);
    c.nft.reveal(uri);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_creator_can_reveal() {
    let c = setup();
    start_cheat_caller_address(c.nft.contract_address, ALICE());
    c.nft.reveal(BASE_URI());
}

#[test]
fn test_contract_uri_editable_even_after_freeze() {
    let c = setup();
    as_creator(c);
    c.nft.reveal(BASE_URI());
    c.nft.freeze_metadata();
    c.nft.set_contract_uri("data:application/json;base64,e30=");
    assert_eq!(c.nft.contract_uri(), "data:application/json;base64,e30=");
}

#[test]
#[should_panic(expected: 'URI is empty')]
fn test_contract_uri_cannot_be_empty() {
    let c = setup();
    as_creator(c);
    c.nft.set_contract_uri("");
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_creator_can_set_contract_uri() {
    let c = setup();
    start_cheat_caller_address(c.nft.contract_address, ALICE());
    c.nft.set_contract_uri("ipfs://x");
}

// ===========================================================================
// Collection: royalty (ERC-2981, max 10%)
// ===========================================================================

#[test]
fn test_royalty_from_params() {
    let c = setup();
    let royalty = IERC2981Dispatcher { contract_address: c.nft.contract_address };
    let (receiver, amount) = royalty.royalty_info(1, 1_000);
    assert_eq!(receiver, CREATOR());
    assert_eq!(amount, 50); // 5%
}

#[test]
fn test_set_royalty() {
    let c = setup();
    as_creator(c);
    c.nft.set_royalty(VAULT(), 1000);
    let royalty = IERC2981Dispatcher { contract_address: c.nft.contract_address };
    let (receiver, amount) = royalty.royalty_info(1, 1_000);
    assert_eq!(receiver, VAULT());
    assert_eq!(amount, 100); // 10%
    assert_eq!(c.nft.launch_info().royalty_bps, 1000);
}

#[test]
#[should_panic(expected: 'Royalty above 10%')]
fn test_royalty_cannot_exceed_10_percent() {
    let c = setup();
    as_creator(c);
    c.nft.set_royalty(VAULT(), 1001);
}

#[test]
#[should_panic(expected: 'Zero address')]
fn test_royalty_receiver_cannot_be_zero() {
    let c = setup();
    as_creator(c);
    c.nft.set_royalty(ZERO(), 100);
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_creator_can_set_royalty() {
    let c = setup();
    start_cheat_caller_address(c.nft.contract_address, ALICE());
    c.nft.set_royalty(ALICE(), 100);
}

// ===========================================================================
// A copy of the collection class deployed outside the factory is useless:
// it is not in the registry (the site refuses it) and its "factory" is not a factory.
// ===========================================================================

#[test]
#[feature("safe_dispatcher")]
fn test_rogue_copy_is_not_registered_and_cannot_take_fees() {
    let env = setup_platform();
    let class = declare("LaunchCollection").unwrap().contract_class();
    let mut calldata: Array<felt252> = array![];
    ALICE().serialize(ref calldata);
    env.strk.contract_address.serialize(ref calldata);
    let fee: u16 = 500;
    fee.serialize(ref calldata);
    params().serialize(ref calldata);
    let (rogue, _) = class.deploy(@calldata).unwrap();
    assert!(!env.factory.is_collection(rogue));

    // Its recorded "factory" is the test deployer, which has no platform_treasury(),
    // so a paid mint cannot succeed.
    start_cheat_caller_address(env.strk.contract_address, BOB());
    env.strk.approve(rogue, PRICE);
    stop_cheat_caller_address(env.strk.contract_address);
    let safe = ILaunchCollectionSafeDispatcher { contract_address: rogue };
    start_cheat_caller_address(rogue, BOB());
    assert!(safe.mint(1).is_err());
}
