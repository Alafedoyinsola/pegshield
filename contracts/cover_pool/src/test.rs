#![cfg(test)]
extern crate std;

use super::*;
use pegshield_sep40::peg::PegCheck;
use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Symbol,
};

// ---------------------------------------------------------------------------
// Mock price guard: returns whatever check the test sets, or fails on demand.
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone)]
enum MockKey {
    Check,
    Broken,
}

#[contract]
pub struct MockGuard;

#[contractimpl]
impl MockGuard {
    pub fn set(env: Env, check: PegCheck) {
        env.storage().instance().set(&MockKey::Check, &check);
    }
    pub fn set_broken(env: Env, broken: bool) {
        env.storage().instance().set(&MockKey::Broken, &broken);
    }
    pub fn check(env: Env, _strike: i128, _min_agree: u32) -> PegCheck {
        if env.storage().instance().get(&MockKey::Broken).unwrap_or(false) {
            panic!("guard down");
        }
        env.storage().instance().get(&MockKey::Check).unwrap()
    }
}

// ---------------------------------------------------------------------------

const T0: u64 = 1_800_000_000;
const USDC: i128 = 10_000_000; // 1 USDC at 7 decimals
const DAY: u64 = 86_400;

fn demo_config() -> Config {
    Config {
        strike: 970_000,
        min_agree: 2,
        observe_interval: 60,
        trigger_window: 300,
        min_observations: 4,
        activation_delay: 120,
        min_duration: 600,
        max_duration: 90 * DAY,
        min_cover: USDC,
        max_loss_bps: 3_000,
        base_apr_bps: 200,
        kink_util_bps: 8_000,
        kink_apr_bps: 1_500,
        max_apr_bps: 5_000,
        lp_cooldown: 180,
    }
}

struct T {
    env: Env,
    pool: CoverPoolClient<'static>,
    guard: MockGuardClient<'static>,
    token: TokenClient<'static>,
    lp: Address,
    buyer: Address,
}

fn setup() -> T {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(T0);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token = TokenClient::new(&env, &sac.address());
    let mint = StellarAssetClient::new(&env, &sac.address());
    let guard_id = env.register(MockGuard, ());
    let guard = MockGuardClient::new(&env, &guard_id);
    guard.set(&fine(3));
    let admin = Address::generate(&env);
    let pool_id = env.register(
        CoverPool,
        (admin, sac.address(), guard_id, demo_config()),
    );
    let pool = CoverPoolClient::new(&env, &pool_id);
    let lp = Address::generate(&env);
    let buyer = Address::generate(&env);
    mint.mint(&lp, &(1_000_000 * USDC));
    mint.mint(&buyer, &(1_000_000 * USDC));
    T { env, pool, guard, token, lp, buyer }
}

fn fine(fresh: u32) -> PegCheck {
    PegCheck { fresh, below: 0, depegged: false, median: 999_900, median_below: 0, timestamp: 0 }
}

fn depeg(price: i128) -> PegCheck {
    PegCheck { fresh: 3, below: 2, depegged: true, median: price, median_below: price, timestamp: 0 }
}

impl T {
    fn advance(&self, secs: u64) {
        let now = self.env.ledger().timestamp();
        self.env.ledger().set_timestamp(now + secs);
    }
    /// Observe `n` times, one `observe_interval` apart, with the given guard answer.
    fn observe_n(&self, check: &PegCheck, n: u32) -> Phase {
        self.guard.set(check);
        let mut phase = self.pool.pool().phase;
        for _ in 0..n {
            self.advance(60);
            phase = self.pool.observe();
        }
        phase
    }
    fn assert_solvent(&self) {
        let p = self.pool.pool();
        assert!(p.locked >= 0, "negative locked");
        assert!(p.capital >= p.locked, "insolvent: capital {} < locked {}", p.capital, p.locked);
        assert!(
            self.token.balance(&self.pool.address) >= p.capital,
            "token balance below capital"
        );
    }
}

// ---- config ----------------------------------------------------------------

#[test]
fn rejects_invalid_config() {
    let env = Env::default();
    let a = Address::generate(&env);
    let mut bad = demo_config();
    bad.strike = PRICE_SCALE;
    assert!(!valid_config(&bad));
    let mut bad = demo_config();
    bad.max_apr_bps = 20_000; // premium could exceed exposure over 90 days
    assert!(!valid_config(&bad));
    let mut bad = demo_config();
    bad.kink_apr_bps = 100; // below base
    assert!(!valid_config(&bad));
    assert!(valid_config(&demo_config()));
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(CoverPool, (a.clone(), a.clone(), a.clone(), {
            let mut c = demo_config();
            c.min_agree = 0;
            c
        }))
    }));
    assert!(res.is_err());
}

#[test]
fn apr_curve() {
    let c = demo_config();
    assert_eq!(apr_for(&c, 0), 200);
    assert_eq!(apr_for(&c, 4_000), 850);
    assert_eq!(apr_for(&c, 8_000), 1_500);
    assert_eq!(apr_for(&c, 9_000), 3_250);
    assert_eq!(apr_for(&c, 10_000), 5_000);
    assert_eq!(apr_for(&c, 12_000), 5_000); // clamped
}

// ---- LPs and buying ---------------------------------------------------------

#[test]
fn deposit_mints_proportional_shares() {
    let t = setup();
    assert_eq!(t.pool.deposit(&t.lp, &(1_000 * USDC)), 1_000 * USDC);
    assert_eq!(t.token.balance(&t.pool.address), 1_000 * USDC);

    // A premium raises the share price, so a later LP gets fewer shares per USDC.
    t.pool.buy(&t.buyer, &(1_000 * USDC), &(30 * DAY));
    let p = t.pool.pool();
    let lp2 = Address::generate(&t.env);
    StellarAssetClient::new(&t.env, &t.token.address).mint(&lp2, &(1_000 * USDC));
    let minted = t.pool.deposit(&lp2, &(1_000 * USDC));
    assert_eq!(minted, 1_000 * USDC * p.shares / p.capital);
    assert!(minted < 1_000 * USDC);
    assert_eq!(
        t.pool.try_deposit(&lp2, &0),
        Err(Ok(PoolError::InvalidAmount.into()))
    );
}

#[test]
fn buy_charges_premium_and_locks_exposure() {
    let t = setup();
    t.pool.deposit(&t.lp, &(10_000 * USDC));
    let q = t.pool.quote(&(1_000 * USDC), &(30 * DAY));
    // Exposure 30% of 1,000 = 300 → utilization 3% → APR 200 + 1300×300/8000 = 248.75 → 248 bps.
    assert_eq!(q.exposure, 300 * USDC);
    assert_eq!(q.utilization_bps, 300);
    assert_eq!(q.apr_bps, 248);
    // 1,000 × 2.48% × 30/365 = 2.0383… USDC, rounded up.
    assert_eq!(q.premium, 20_383_562);

    let before = t.token.balance(&t.buyer);
    let id = t.pool.buy(&t.buyer, &(1_000 * USDC), &(30 * DAY));
    assert_eq!(id, 1);
    assert_eq!(before - t.token.balance(&t.buyer), q.premium);
    let p = t.pool.pool();
    assert_eq!(p.capital, 10_000 * USDC + q.premium);
    assert_eq!(p.locked, 300 * USDC);
    let pol = t.pool.policy(&id);
    assert_eq!(pol.start, T0 + 120);
    assert_eq!(pol.end, T0 + 120 + 30 * DAY);
    assert_eq!(pol.status, PolicyStatus::Active);
    t.assert_solvent();
}

#[test]
fn buy_validates_and_respects_capacity() {
    let t = setup();
    assert_eq!(
        t.pool.try_buy(&t.buyer, &(100 * USDC), &DAY),
        Err(Ok(PoolError::InsufficientCapacity.into())) // empty pool
    );
    t.pool.deposit(&t.lp, &(300 * USDC));
    assert_eq!(
        t.pool.try_buy(&t.buyer, &(USDC / 2), &DAY),
        Err(Ok(PoolError::InvalidAmount.into()))
    );
    assert_eq!(
        t.pool.try_buy(&t.buyer, &(100 * USDC), &60),
        Err(Ok(PoolError::InvalidDuration.into()))
    );
    assert_eq!(
        t.pool.try_buy(&t.buyer, &(100 * USDC), &(91 * DAY)),
        Err(Ok(PoolError::InvalidDuration.into()))
    );
    // 300 USDC of capital backs exactly 1,000 USDC of cover at 30%.
    let id = t.pool.buy(&t.buyer, &(1_000 * USDC), &DAY);
    // Its premium (100% utilization → 50% APR → ~1.37 USDC) adds a little room,
    // enough for ~4.5 USDC more cover but not 10.
    let premium = t.pool.policy(&id).premium;
    assert_eq!(t.pool.pool().capital - t.pool.pool().locked, premium);
    assert_eq!(
        t.pool.try_buy(&t.buyer, &(10 * USDC), &DAY),
        Err(Ok(PoolError::InsufficientCapacity.into()))
    );
    t.assert_solvent();
}

// ---- depeg detection ---------------------------------------------------------

#[test]
fn depeg_must_persist_for_the_window() {
    let t = setup();
    t.pool.deposit(&t.lp, &(10_000 * USDC));
    assert_eq!(t.pool.observe(), Phase::Normal);
    assert_eq!(t.pool.try_observe(), Err(Ok(PoolError::TooSoon.into())));

    // First depegged observation opens a watch.
    assert_eq!(t.observe_n(&depeg(950_000), 1), Phase::Watch);
    let start = t.pool.watch().unwrap().start;
    // Deposits and purchases stop during a watch.
    assert_eq!(
        t.pool.try_buy(&t.buyer, &(100 * USDC), &DAY),
        Err(Ok(PoolError::NotNormal.into()))
    );
    // 4 observations but only 180 s elapsed: still watching.
    assert_eq!(t.observe_n(&depeg(940_000), 3), Phase::Watch);
    // At 300 s with 6 observations: triggered.
    assert_eq!(t.observe_n(&depeg(930_000), 2), Phase::Triggered);
    let trig = t.pool.trigger().unwrap();
    assert_eq!(trig.watch_start, start);
    // Average of 950, 940×3, 930×2 = 938.333…
    assert_eq!(trig.settle_price, (950_000 + 3 * 940_000 + 2 * 930_000) / 6);
    // Triggered is final.
    assert_eq!(t.pool.observe(), Phase::Triggered);
}

#[test]
fn recovery_resets_but_missing_data_does_not() {
    let t = setup();
    t.pool.deposit(&t.lp, &(10_000 * USDC));
    assert_eq!(t.observe_n(&depeg(950_000), 2), Phase::Watch);

    // Only one fresh oracle says "fine": not enough to call off the watch.
    assert_eq!(t.observe_n(&fine(1), 1), Phase::Watch);
    // The guard itself fails: no change either.
    t.guard.set_broken(&true);
    t.advance(60);
    assert_eq!(t.pool.observe(), Phase::Watch);
    t.guard.set_broken(&false);
    // Two fresh oracles say "fine": back to normal, watch cleared.
    assert_eq!(t.observe_n(&fine(2), 1), Phase::Normal);
    assert_eq!(t.pool.watch(), None);
    // A new depeg starts a new watch from scratch.
    assert_eq!(t.observe_n(&depeg(960_000), 1), Phase::Watch);
    assert_eq!(t.pool.watch().unwrap().observations, 1);
}

// ---- settlement --------------------------------------------------------------

#[test]
fn payout_refund_and_expiry_after_trigger() {
    let t = setup();
    t.pool.deposit(&t.lp, &(10_000 * USDC));

    let old = t.pool.buy(&t.buyer, &(1_000 * USDC), &600); // ends before the depeg
    t.advance(1_000);
    let covered = t.pool.buy(&t.buyer, &(2_000 * USDC), &(30 * DAY));
    t.advance(200); // activation passed
    let late = t.pool.buy(&t.buyer, &(500 * USDC), &(30 * DAY)); // starts in 120 s

    // Depeg at $0.94 for the full window (6 observations, 300 s).
    assert_eq!(t.observe_n(&depeg(940_000), 6), Phase::Triggered);
    let watch_start = t.pool.trigger().unwrap().watch_start;
    assert!(t.pool.policy(&late).start > watch_start);
    assert_eq!(t.pool.trigger().unwrap().settle_price, 940_000);

    let before = t.token.balance(&t.buyer);
    // Settled by a stranger (keeper): money still goes to the owner.
    assert_eq!(t.pool.settle(&covered), PolicyStatus::Paid);
    assert_eq!(t.token.balance(&t.buyer) - before, 120 * USDC); // 6% of 2,000
    assert_eq!(t.pool.policy(&covered).paid, 120 * USDC);

    let late_premium = t.pool.policy(&late).premium;
    assert_eq!(t.pool.settle(&late), PolicyStatus::Refunded);
    assert_eq!(t.pool.policy(&late).paid, late_premium);

    assert_eq!(t.pool.settle(&old), PolicyStatus::Expired);
    assert_eq!(t.pool.policy(&old).paid, 0);

    assert_eq!(
        t.pool.try_settle(&covered),
        Err(Ok(PoolError::AlreadySettled.into()))
    );
    assert_eq!(t.pool.pool().locked, 0);
    t.assert_solvent();
}

#[test]
fn payout_is_capped_at_max_loss() {
    let t = setup();
    t.pool.deposit(&t.lp, &(10_000 * USDC));
    let id = t.pool.buy(&t.buyer, &(1_000 * USDC), &(30 * DAY));
    t.advance(200);
    assert_eq!(t.observe_n(&depeg(400_000), 6), Phase::Triggered); // $0.40!
    let before = t.token.balance(&t.buyer);
    t.pool.settle(&id);
    assert_eq!(t.token.balance(&t.buyer) - before, 300 * USDC); // capped at 30%
    t.assert_solvent();
}

#[test]
fn settle_rules_before_trigger() {
    let t = setup();
    t.pool.deposit(&t.lp, &(10_000 * USDC));
    let short = t.pool.buy(&t.buyer, &(1_000 * USDC), &600);
    let long = t.pool.buy(&t.buyer, &(1_000 * USDC), &(30 * DAY));
    assert_eq!(
        t.pool.try_settle(&short),
        Err(Ok(PoolError::NotSettleable.into()))
    );
    assert_eq!(t.pool.try_settle(&99), Err(Ok(PoolError::PolicyNotFound.into())));

    t.advance(600); // `short` still running (ends at +720); the watch opens at +660
    assert_eq!(t.observe_n(&depeg(950_000), 1), Phase::Watch);
    t.advance(1_000); // `short` has ended, but it was running when the watch began
    assert_eq!(
        t.pool.try_settle(&short),
        Err(Ok(PoolError::NotSettleable.into()))
    );
    // Watch called off: now it can expire and release its capital.
    assert_eq!(t.observe_n(&fine(3), 1), Phase::Normal);
    let locked = t.pool.pool().locked;
    assert_eq!(t.pool.settle(&short), PolicyStatus::Expired);
    assert_eq!(t.pool.pool().locked, locked - 300 * USDC);
    assert_eq!(t.pool.policy(&long).status, PolicyStatus::Active);
}

#[test]
fn settle_many_skips_what_it_cannot_settle() {
    let t = setup();
    t.pool.deposit(&t.lp, &(10_000 * USDC));
    let a = t.pool.buy(&t.buyer, &(1_000 * USDC), &600);
    let b = t.pool.buy(&t.buyer, &(1_000 * USDC), &(30 * DAY));
    t.advance(800);
    assert_eq!(t.pool.settle_many(&vec![&t.env, a, b, 42]), 1);
    assert_eq!(t.pool.policy(&a).status, PolicyStatus::Expired);
    assert_eq!(t.pool.policy(&b).status, PolicyStatus::Active);
    let too_many: Vec<u64> = Vec::from_iter(&t.env, 0..(MAX_BATCH as u64 + 1));
    assert_eq!(
        t.pool.try_settle_many(&too_many),
        Err(Ok(PoolError::BatchTooLarge.into()))
    );
}

// ---- withdrawals -------------------------------------------------------------

#[test]
fn withdrawals_respect_cooldown_watch_and_locked_capital() {
    let t = setup();
    t.pool.deposit(&t.lp, &(1_000 * USDC));
    assert_eq!(t.pool.try_withdraw(&t.lp), Err(Ok(PoolError::NoWithdrawRequest.into())));
    assert_eq!(
        t.pool.try_request_withdraw(&t.lp, &(2_000 * USDC)),
        Err(Ok(PoolError::InsufficientShares.into()))
    );

    // Lock 300 of the 1,000 in a policy.
    t.pool.buy(&t.buyer, &(1_000 * USDC), &(30 * DAY));
    let all = t.pool.position(&t.lp).shares;
    t.pool.request_withdraw(&t.lp, &all);
    assert_eq!(t.pool.try_withdraw(&t.lp), Err(Ok(PoolError::CooldownActive.into())));
    t.advance(180);
    // Everything can't leave while 300 is locked.
    assert_eq!(
        t.pool.try_withdraw(&t.lp),
        Err(Ok(PoolError::InsufficientFreeCapital.into()))
    );

    // Half can.
    t.pool.request_withdraw(&t.lp, &(all / 2));
    t.advance(180);
    let value = t.pool.position(&t.lp).value;
    let got = t.pool.withdraw(&t.lp);
    assert_eq!(got, value / 2);
    t.assert_solvent();

    // During a watch nothing can leave.
    t.pool.request_withdraw(&t.lp, &(USDC));
    t.advance(180);
    assert_eq!(t.observe_n(&depeg(950_000), 1), Phase::Watch);
    assert_eq!(
        t.pool.try_withdraw(&t.lp),
        Err(Ok(PoolError::WithdrawBlockedDuringWatch.into()))
    );
}

#[test]
fn withdraw_requests_expire_after_one_window() {
    let t = setup();
    t.pool.deposit(&t.lp, &(1_000 * USDC));
    let all = t.pool.position(&t.lp).shares;

    // Usable from ready_at (cooldown 180) until one more cooldown has passed.
    t.pool.request_withdraw(&t.lp, &all);
    t.advance(180 + 180 + 1);
    assert_eq!(t.pool.try_withdraw(&t.lp), Err(Ok(PoolError::RequestExpired.into())));

    // Asking again restarts the cooldown: no standing exit.
    t.pool.request_withdraw(&t.lp, &all);
    assert_eq!(t.pool.try_withdraw(&t.lp), Err(Ok(PoolError::CooldownActive.into())));
    t.advance(180 + 180); // last second of the window still works
    assert_eq!(t.pool.withdraw(&t.lp), 1_000 * USDC);
    t.assert_solvent();
}

#[test]
fn lps_earn_premiums_and_bear_payouts() {
    let t = setup();
    t.pool.deposit(&t.lp, &(1_000 * USDC));
    let id = t.pool.buy(&t.buyer, &(1_000 * USDC), &(30 * DAY));
    let premium = t.pool.policy(&id).premium;
    assert_eq!(t.pool.position(&t.lp).value, 1_000 * USDC + premium);

    t.advance(200);
    assert_eq!(t.observe_n(&depeg(950_000), 6), Phase::Triggered);
    t.pool.settle(&id); // pays 5% of 1,000 = 50
    assert_eq!(t.pool.position(&t.lp).value, 1_000 * USDC + premium - 50 * USDC);

    // After the trigger the LP can take everything that is left.
    t.pool.request_withdraw(&t.lp, &t.pool.position(&t.lp).shares);
    t.advance(180);
    assert_eq!(t.pool.withdraw(&t.lp), 1_000 * USDC + premium - 50 * USDC);
    assert_eq!(t.pool.pool().capital, 0);
    t.assert_solvent();
}

// ---- invariant ---------------------------------------------------------------

/// Random sequences of every action. After each step: `capital >= locked`,
/// the token balance covers `capital`, and `locked` equals the exposure of all
/// active policies.
#[test]
fn solvency_holds_under_random_sequences() {
    for seed in 1..=6u64 {
        let t = setup();
        let mint = StellarAssetClient::new(&t.env, &t.token.address);
        let lps: std::vec::Vec<Address> = (0..3).map(|_| Address::generate(&t.env)).collect();
        for lp in &lps {
            mint.mint(lp, &(1_000_000 * USDC));
        }
        let mut rng = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let mut next = |n: u64| {
            rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (rng >> 33) % n
        };
        let mut policies: std::vec::Vec<u64> = std::vec::Vec::new();

        for _ in 0..120 {
            let lp = &lps[next(3) as usize];
            match next(8) {
                0 => {
                    let _ = t.pool.try_deposit(lp, &((1 + next(5_000) as i128) * USDC));
                }
                1 | 2 => {
                    let amt = (1 + next(3_000) as i128) * USDC;
                    let dur = 600 + next(20 * DAY);
                    if let Ok(Ok(id)) = t.pool.try_buy(&t.buyer, &amt, &dur) {
                        policies.push(id);
                    }
                }
                3 => {
                    let shares = t.pool.position(lp).shares;
                    if shares > 0 {
                        let _ = t.pool.try_request_withdraw(lp, &(1 + next(shares as u64) as i128));
                    }
                }
                4 => {
                    let _ = t.pool.try_withdraw(lp);
                }
                5 => {
                    let check = match next(4) {
                        0 => depeg(500_000 + next(469_000) as i128),
                        1 => fine(3),
                        2 => fine(1),
                        _ => depeg(940_000),
                    };
                    t.guard.set(&check);
                    let _ = t.pool.try_observe();
                }
                6 => {
                    if !policies.is_empty() {
                        let id = policies[next(policies.len() as u64) as usize];
                        let _ = t.pool.try_settle(&id);
                    }
                }
                _ => t.advance(next(4 * DAY)),
            }

            t.assert_solvent();
            let active: i128 = policies
                .iter()
                .map(|id| t.pool.policy(id))
                .filter(|p| p.status == PolicyStatus::Active)
                .map(|p| p.exposure)
                .sum();
            assert_eq!(t.pool.pool().locked, active, "seed {seed}: locked != active exposure");
        }
    }
}

// ---- end to end: real price guard + scripted feeds ----------------------------

#[test]
fn end_to_end_with_real_price_guard() {
    use peg_oracle::{PegOracle, PegOracleClient as GuardClient};
    use pegshield_sep40::Asset;
    use scenario_feed::{ScenarioFeed, ScenarioFeedClient};

    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(T0);
    let admin = Address::generate(&env);
    let usdc_key = Asset::Other(Symbol::new(&env, "USDC"));
    let one: i128 = 100_000_000_000_000; // $1 at 14 decimals

    let feeds: std::vec::Vec<ScenarioFeedClient> = (0..3)
        .map(|_| {
            let id = env.register(ScenarioFeed, (admin.clone(), vec![&env, usdc_key.clone()]));
            let f = ScenarioFeedClient::new(&env, &id);
            f.set_price(&usdc_key, &one);
            f
        })
        .collect();
    let guard_id = env.register(PegOracle, (admin.clone(), Symbol::new(&env, "USDC")));
    let guard = GuardClient::new(&env, &guard_id);
    for f in &feeds {
        guard.add_source(&f.address, &usdc_key, &900);
    }

    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token = TokenClient::new(&env, &sac.address());
    let mint = StellarAssetClient::new(&env, &sac.address());
    let pool_id = env.register(CoverPool, (admin, sac.address(), guard_id, demo_config()));
    let pool = CoverPoolClient::new(&env, &pool_id);
    let (lp, buyer) = (Address::generate(&env), Address::generate(&env));
    mint.mint(&lp, &(10_000 * USDC));
    mint.mint(&buyer, &(100 * USDC));

    pool.deposit(&lp, &(10_000 * USDC));
    let id = pool.buy(&buyer, &(5_000 * USDC), &(7 * DAY));
    let after_premium = token.balance(&buyer);

    let tick = |secs: u64| env.ledger().set_timestamp(env.ledger().timestamp() + secs);
    tick(200);
    assert_eq!(pool.observe(), Phase::Normal);

    // Feeds 0 and 1 crash to $0.92; feed 2 lags at $1. Two of three agree.
    let mut phase = Phase::Normal;
    for _ in 0..6 {
        tick(60);
        feeds[0].set_price(&usdc_key, &(one * 92 / 100));
        feeds[1].set_price(&usdc_key, &(one * 92 / 100));
        phase = pool.observe();
    }
    assert_eq!(phase, Phase::Triggered);
    assert_eq!(pool.trigger().unwrap().settle_price, 920_000);

    assert_eq!(pool.settle(&id), PolicyStatus::Paid);
    // 8% of 5,000 = 400 USDC to the buyer.
    assert_eq!(token.balance(&buyer) - after_premium, 400 * USDC);
}
