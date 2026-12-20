#![cfg(test)]
extern crate std;

use super::*;
use pegshield_sep40::PriceData;
use soroban_sdk::{contract, contractimpl, testutils::Address as _, testutils::Ledger};

// ---------------------------------------------------------------------------
// A configurable SEP-40 feed for tests: any decimals, any base, can be broken.
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone)]
enum MockKey {
    Decimals,
    Base,
    Broken,
    Price(Asset),
}

#[contract]
pub struct MockFeed;

#[contractimpl]
impl MockFeed {
    pub fn __constructor(env: Env, decimals: u32, base: Asset) {
        env.storage().instance().set(&MockKey::Decimals, &decimals);
        env.storage().instance().set(&MockKey::Base, &base);
    }
    pub fn set(env: Env, asset: Asset, price: i128, timestamp: u64) {
        env.storage()
            .instance()
            .set(&MockKey::Price(asset), &PriceData { price, timestamp });
    }
    pub fn break_it(env: Env) {
        env.storage().instance().set(&MockKey::Broken, &true);
    }
    pub fn base(env: Env) -> Asset {
        env.storage().instance().get(&MockKey::Base).unwrap()
    }
    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&MockKey::Decimals).unwrap()
    }
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        if env.storage().instance().has(&MockKey::Broken) {
            panic!("feed is down");
        }
        env.storage().instance().get(&MockKey::Price(asset))
    }
}

// ---------------------------------------------------------------------------

const NOW: u64 = 1_800_000_000;
const STRIKE: i128 = 970_000; // $0.97
const REFLECTOR_AGE: u64 = 900;
const REDSTONE_AGE: u64 = 46_800;

struct T {
    env: Env,
    oracle: PegOracleClient<'static>,
}

fn setup() -> T {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(NOW);
    let admin = Address::generate(&env);
    let id = env.register(PegOracle, (admin, Symbol::new(&env, "USDC")));
    let oracle = PegOracleClient::new(&env, &id);
    T { env, oracle }
}

fn usdc(env: &Env) -> Asset {
    Asset::Other(Symbol::new(env, "USDC"))
}

/// A feed with `decimals`, quoting USD, already holding `price` (micro-USD) at `ts`.
fn feed(t: &T, decimals: u32, asset: &Asset, price_micro: i128, ts: u64) -> MockFeedClient<'static> {
    let id = t.env.register(MockFeed, (decimals, usd(&t.env)));
    let f = MockFeedClient::new(&t.env, &id);
    let scaled = if decimals >= 6 {
        price_micro * 10i128.pow(decimals - 6)
    } else {
        price_micro / 10i128.pow(6 - decimals)
    };
    f.set(asset, &scaled, &ts);
    f
}

#[test]
fn normalizes_feed_decimals() {
    assert_eq!(normalize(100_000_000_000_000, 14), Some(1_000_000)); // Reflector $1
    assert_eq!(normalize(99_911_991, 8), Some(999_119)); // RedStone USDT0 reading
    assert_eq!(normalize(97, 2), Some(970_000));
    assert_eq!(normalize(i128::MAX, 0), None); // overflow is caught
}

#[test]
fn add_source_validates_feeds() {
    let t = setup();
    let a = usdc(&t.env);

    let not_usd = t
        .env
        .register(MockFeed, (14u32, Asset::Other(Symbol::new(&t.env, "EUR"))));
    assert_eq!(
        t.oracle.try_add_source(&not_usd, &a, &REFLECTOR_AGE),
        Err(Ok(OracleError::BaseNotUsd.into()))
    );

    let too_precise = t.env.register(MockFeed, (19u32, usd(&t.env)));
    assert_eq!(
        t.oracle.try_add_source(&too_precise, &a, &REFLECTOR_AGE),
        Err(Ok(OracleError::InvalidDecimals.into()))
    );

    let f = feed(&t, 14, &a, 1_000_000, NOW);
    assert_eq!(
        t.oracle.try_add_source(&f.address, &a, &0),
        Err(Ok(OracleError::InvalidMaxAge.into()))
    );
    t.oracle.add_source(&f.address, &a, &REFLECTOR_AGE);
    assert_eq!(
        t.oracle.try_add_source(&f.address, &a, &REFLECTOR_AGE),
        Err(Ok(OracleError::DuplicateSource.into()))
    );
    assert_eq!(t.oracle.sources().get(0).unwrap().decimals, 14);

    for _ in 1..MAX_SOURCES {
        let f = feed(&t, 14, &a, 1_000_000, NOW);
        t.oracle.add_source(&f.address, &a, &REFLECTOR_AGE);
    }
    let one_more = feed(&t, 14, &a, 1_000_000, NOW);
    assert_eq!(
        t.oracle.try_add_source(&one_more.address, &a, &REFLECTOR_AGE),
        Err(Ok(OracleError::TooManySources.into()))
    );

    t.oracle.remove_source(&0);
    assert_eq!(t.oracle.sources().len(), MAX_SOURCES - 1);
    assert_eq!(
        t.oracle.try_remove_source(&10),
        Err(Ok(OracleError::SourceNotFound.into()))
    );
}

#[test]
fn freshness_is_per_source() {
    let t = setup();
    let a = usdc(&t.env);
    let eight_hours_ago = NOW - 8 * 3600;
    // Same 8-hour-old reading: too old for a Reflector-style limit, fine for RedStone.
    let reflector_like = feed(&t, 14, &a, 999_000, eight_hours_ago);
    let redstone_like = feed(&t, 8, &a, 999_000, eight_hours_ago);
    t.oracle.add_source(&reflector_like.address, &a, &REFLECTOR_AGE);
    t.oracle.add_source(&redstone_like.address, &a, &REDSTONE_AGE);

    let r = t.oracle.readings();
    assert_eq!(r.get(0).unwrap().status, Status::Stale);
    assert_eq!(r.get(0).unwrap().price, 999_000); // still shown to the UI
    assert_eq!(r.get(1).unwrap().status, Status::Fresh);

    let c = t.oracle.check(&STRIKE, &1);
    assert_eq!(c.fresh, 1);
    assert_eq!(c.median, 999_000);
}

#[test]
fn two_of_three_below_strike_is_a_depeg() {
    let t = setup();
    let a = usdc(&t.env);
    let f1 = feed(&t, 14, &a, 1_000_000, NOW);
    let f2 = feed(&t, 14, &a, 950_000, NOW);
    let f3 = feed(&t, 8, &a, 940_000, NOW - 600);
    for f in [&f1, &f2, &f3] {
        t.oracle.add_source(&f.address, &a, &REDSTONE_AGE);
    }

    let c = t.oracle.check(&STRIKE, &2);
    assert_eq!(c.fresh, 3);
    assert_eq!(c.below, 2);
    assert!(c.depegged);
    assert_eq!(c.median, 950_000);
    assert_eq!(c.median_below, 945_000);
    assert_eq!(c.timestamp, NOW);

    // Price recovers on one feed: only one source below, no depeg.
    f2.set(&a, &(1_000_000 * 10i128.pow(8)), &NOW);
    let c = t.oracle.check(&STRIKE, &2);
    assert_eq!(c.below, 1);
    assert!(!c.depegged);
}

#[test]
fn one_rogue_source_cannot_trigger() {
    let t = setup();
    let a = usdc(&t.env);
    let honest1 = feed(&t, 14, &a, 999_900, NOW);
    let honest2 = feed(&t, 14, &a, 1_000_100, NOW);
    let rogue = feed(&t, 14, &a, 500_000, NOW);
    for f in [&honest1, &honest2, &rogue] {
        t.oracle.add_source(&f.address, &a, &REFLECTOR_AGE);
    }
    let c = t.oracle.check(&STRIKE, &2);
    assert_eq!(c.below, 1);
    assert!(!c.depegged);
}

#[test]
fn a_dead_source_cannot_block_a_real_depeg() {
    let t = setup();
    let a = usdc(&t.env);
    let f1 = feed(&t, 14, &a, 900_000, NOW);
    let f2 = feed(&t, 14, &a, 910_000, NOW);
    let dead = feed(&t, 14, &a, 1_000_000, NOW);
    for f in [&f1, &f2, &dead] {
        t.oracle.add_source(&f.address, &a, &REFLECTOR_AGE);
    }
    dead.break_it();

    let r = t.oracle.readings();
    assert_eq!(r.get(2).unwrap().status, Status::Failed);
    let c = t.oracle.check(&STRIKE, &2);
    assert_eq!(c.fresh, 2);
    assert!(c.depegged);
    assert_eq!(c.median_below, 905_000);
}

#[test]
fn missing_and_invalid_readings_are_skipped() {
    let t = setup();
    let a = usdc(&t.env);
    let other = Asset::Other(Symbol::new(&t.env, "USDT"));
    let missing = feed(&t, 14, &other, 1_000_000, NOW); // has USDT, not USDC
    let future = feed(&t, 14, &a, 900_000, NOW + MAX_FUTURE_SKEW + 1);
    let negative = feed(&t, 14, &a, 0, NOW);
    negative.set(&a, &-5, &NOW);
    for f in [&missing, &future, &negative] {
        t.oracle.add_source(&f.address, &a, &REFLECTOR_AGE);
    }
    let r = t.oracle.readings();
    assert_eq!(r.get(0).unwrap().status, Status::Missing);
    assert_eq!(r.get(1).unwrap().status, Status::Invalid);
    assert_eq!(r.get(2).unwrap().status, Status::Invalid);

    let c = t.oracle.check(&STRIKE, &1);
    assert_eq!(c.fresh, 0);
    assert!(!c.depegged);
    assert_eq!(c.median, 0);
}

#[test]
fn check_rejects_nonsense_params() {
    let t = setup();
    assert_eq!(
        t.oracle.try_check(&0, &2),
        Err(Ok(OracleError::InvalidParams.into()))
    );
    assert_eq!(
        t.oracle.try_check(&STRIKE, &0),
        Err(Ok(OracleError::InvalidParams.into()))
    );
}

#[test]
fn freshness_boundary() {
    let t = setup();
    let a = usdc(&t.env);
    let f = feed(&t, 14, &a, 960_000, NOW);
    t.oracle.add_source(&f.address, &a, &REFLECTOR_AGE);

    let c = t.oracle.check(&STRIKE, &1);
    assert_eq!(c.median, 960_000);
    assert!(c.depegged);

    // No new price: fresh up to and including 900 s, stale after.
    t.env.ledger().set_timestamp(NOW + 900);
    assert_eq!(t.oracle.readings().get(0).unwrap().status, Status::Fresh);
    t.env.ledger().set_timestamp(NOW + 901);
    assert_eq!(t.oracle.readings().get(0).unwrap().status, Status::Stale);
    assert!(!t.oracle.check(&STRIKE, &1).depegged);
}

#[test]
fn admin_actions_need_admin_auth() {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let admin = Address::generate(&env);
    let id = env.register(PegOracle, (admin, Symbol::new(&env, "USDC")));
    let oracle = PegOracleClient::new(&env, &id);
    let f = env.register(MockFeed, (14u32, usd(&env)));
    // No auths mocked.
    assert!(oracle
        .try_add_source(&f, &usdc(&env), &REFLECTOR_AGE)
        .is_err());
    assert!(oracle.try_remove_source(&0).is_err());
}
