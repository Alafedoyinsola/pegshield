//! # Cover pool (PegShield)
//!
//! Cover against one stablecoin losing its $1 peg, paid in a collateral token
//! (USDC on testnet).
//!
//! - **Liquidity providers (LPs)** deposit collateral and receive pool shares.
//!   They earn every premium and pay every payout.
//! - **Buyers** pay a premium for cover on an amount for a duration. Cover
//!   starts after `activation_delay`, so nobody can buy once trouble is visible.
//! - **Anyone** can call `observe()`. It asks the price guard whether at least
//!   `min_agree` fresh oracles see the price below `strike`:
//!   - `Normal` → `Watch` on the first depegged observation.
//!   - `Watch` → `Triggered` once the depeg has lasted `trigger_window` seconds
//!     over at least `min_observations` observations.
//!   - `Watch` → `Normal` when enough fresh oracles say the price is fine.
//!   - Too few fresh oracles changes nothing, either way.
//! - **Anyone** can call `settle(policy)`. It pays the owner, refunds the
//!   premium of cover that hadn't started, or expires the policy, depending on
//!   the state. A keeper can therefore pay everyone with no claim form.
//!
//! **Solvency rule:** every policy is fully collateralized for its maximum
//! payout (`covered × max_loss`). The pool keeps `locked ≤ capital` after every
//! call; the tests check this after every step of random sequences.
#![no_std]

use pegshield_sep40::peg::{PegOracleClient, PRICE_SCALE};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, BytesN, ContractExecutable, Env, Vec,
};

pub const BPS: i128 = 10_000;
pub const YEAR: i128 = 365 * 24 * 3600;
/// Most policies `settle_many` handles in one call.
pub const MAX_BATCH: u32 = 25;

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 7 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 30 * DAY_LEDGERS;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// Fixed at deployment. Times are in seconds, prices in micro-USD.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Depeg threshold, for example `970_000` for $0.97.
    pub strike: i128,
    /// Fresh oracles that must agree the price is below `strike`.
    pub min_agree: u32,
    /// Minimum spacing between `observe()` calls.
    pub observe_interval: u64,
    /// How long a depeg must last before cover pays.
    pub trigger_window: u64,
    /// Depegged observations needed within the window.
    pub min_observations: u32,
    /// Delay between buying cover and the cover starting.
    pub activation_delay: u64,
    pub min_duration: u64,
    pub max_duration: u64,
    /// Smallest amount that can be covered, in collateral units.
    pub min_cover: i128,
    /// Payout cap per unit covered, in basis points (3000 = 30%).
    pub max_loss_bps: u32,
    /// Premium APR at 0% utilization.
    pub base_apr_bps: u32,
    /// Utilization where the APR curve steepens.
    pub kink_util_bps: u32,
    /// Premium APR at the kink.
    pub kink_apr_bps: u32,
    /// Premium APR at 100% utilization.
    pub max_apr_bps: u32,
    /// Wait between an LP's withdrawal request and the withdrawal.
    pub lp_cooldown: u64,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Phase {
    Normal,
    Watch,
    Triggered,
}

/// Pool-wide accounting, in collateral units.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Pool {
    /// Collateral owned by LPs: deposits + premiums − payouts − refunds − withdrawals.
    pub capital: i128,
    /// Sum of the maximum payouts of all unsettled policies.
    pub locked: i128,
    /// LP shares outstanding.
    pub shares: i128,
    pub phase: Phase,
    pub next_policy_id: u64,
    /// Time of the last `observe()` (0 = never).
    pub last_observe: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Watch {
    pub start: u64,
    pub observations: u32,
    /// Sum of `median_below` over the observations (for the settlement average).
    pub price_sum: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Trigger {
    pub at: u64,
    /// When the depeg began. Cover must be active at this moment to pay.
    pub watch_start: u64,
    /// Average below-strike median over the watch window, in micro-USD.
    pub settle_price: i128,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PolicyStatus {
    Active,
    Expired,
    Paid,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub owner: Address,
    pub covered: i128,
    /// Maximum payout, locked in the pool until the policy settles.
    pub exposure: i128,
    pub premium: i128,
    pub start: u64,
    pub end: u64,
    pub status: PolicyStatus,
    /// Amount paid out or refunded on settlement.
    pub paid: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawRequest {
    pub shares: i128,
    pub ready_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Position {
    pub shares: i128,
    /// Current value of the shares in collateral units.
    pub value: i128,
    /// Shares in a pending withdrawal request (0 if none).
    pub requested_shares: i128,
    /// When the pending request can be withdrawn (0 if none).
    pub ready_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Quote {
    pub premium: i128,
    pub exposure: i128,
    pub apr_bps: u32,
    /// Utilization after this purchase.
    pub utilization_bps: u32,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PoolError {
    InvalidConfig = 1,
    /// Cover can only be bought, and capital deposited, in `Normal`.
    NotNormal = 2,
    InvalidAmount = 3,
    InvalidDuration = 4,
    InsufficientCapacity = 5,
    TooSoon = 6,
    PolicyNotFound = 7,
    NotSettleable = 8,
    AlreadySettled = 9,
    NoWithdrawRequest = 10,
    CooldownActive = 11,
    WithdrawBlockedDuringWatch = 12,
    InsufficientFreeCapital = 13,
    InsufficientShares = 14,
    BatchTooLarge = 15,
    /// The withdrawal window passed; request again.
    RequestExpired = 16,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Asset,
    Oracle,
    Config,
    Pool,
    Watch,
    Trigger,
    Policy(u64),
    Shares(Address),
    Request(Address),
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

#[contractevent]
pub struct Deposited {
    #[topic]
    pub lp: Address,
    pub amount: i128,
    pub shares: i128,
}

#[contractevent]
pub struct WithdrawRequested {
    #[topic]
    pub lp: Address,
    pub shares: i128,
    pub ready_at: u64,
}

#[contractevent]
pub struct Withdrawn {
    #[topic]
    pub lp: Address,
    pub shares: i128,
    pub amount: i128,
}

#[contractevent]
pub struct CoverBought {
    #[topic]
    pub owner: Address,
    pub policy_id: u64,
    pub covered: i128,
    pub premium: i128,
    pub start: u64,
    pub end: u64,
}

#[contractevent]
pub struct WatchStarted {
    pub start: u64,
    pub price: i128,
    pub below: u32,
}

#[contractevent]
pub struct WatchObserved {
    pub observations: u32,
    pub price: i128,
    pub below: u32,
}

#[contractevent]
pub struct WatchReset {
    pub fresh: u32,
    pub below: u32,
}

#[contractevent]
pub struct ObservationSkipped {
    pub fresh: u32,
    pub below: u32,
}

#[contractevent]
pub struct Triggered {
    pub watch_start: u64,
    pub settle_price: i128,
    pub observations: u32,
}

#[contractevent]
pub struct PolicySettled {
    #[topic]
    pub owner: Address,
    pub policy_id: u64,
    pub status: PolicyStatus,
    pub amount: i128,
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct CoverPool;

#[contractimpl]
impl CoverPool {
    /// `asset`: the collateral token (a SEP-41 token such as a Stellar Asset Contract).
    /// `oracle`: the `peg_oracle` instance for the covered coin.
    pub fn __constructor(env: Env, admin: Address, asset: Address, oracle: Address, config: Config) {
        if !valid_config(&config) {
            panic_with_error!(&env, PoolError::InvalidConfig);
        }
        let s = env.storage().instance();
        s.set(&DataKey::Admin, &admin);
        s.set(&DataKey::Asset, &asset);
        s.set(&DataKey::Oracle, &oracle);
        s.set(&DataKey::Config, &config);
        s.set(
            &DataKey::Pool,
            &Pool {
                capital: 0,
                locked: 0,
                shares: 0,
                phase: Phase::Normal,
                next_policy_id: 1,
                last_observe: 0,
            },
        );
    }

    // ---- liquidity providers ----

    /// Deposit collateral; returns the shares minted.
    pub fn deposit(env: Env, lp: Address, amount: i128) -> i128 {
        lp.require_auth();
        let mut pool = load_pool(&env);
        if pool.phase != Phase::Normal {
            panic_with_error!(&env, PoolError::NotNormal);
        }
        if amount <= 0 {
            panic_with_error!(&env, PoolError::InvalidAmount);
        }
        let minted = if pool.shares == 0 || pool.capital == 0 {
            amount
        } else {
            amount * pool.shares / pool.capital
        };
        if minted <= 0 {
            panic_with_error!(&env, PoolError::InvalidAmount);
        }
        token::Client::new(&env, &asset(&env)).transfer(&lp, env.current_contract_address(), &amount);
        pool.capital += amount;
        pool.shares += minted;
        let shares = shares_of(&env, &lp) + minted;
        set_persistent(&env, &DataKey::Shares(lp.clone()), &shares);
        save_pool(&env, &pool);
        Deposited { lp, amount, shares: minted }.publish(&env);
        minted
    }

    /// Start the cooldown for withdrawing `shares`. Replaces any earlier request.
    /// The shares stay in the pool, and keep sharing in premiums and payouts, until withdrawn.
    /// The request can be used from `ready_at` for one more cooldown length, then
    /// expires: an LP can't keep a request armed and leave the moment a depeg starts.
    pub fn request_withdraw(env: Env, lp: Address, shares: i128) {
        lp.require_auth();
        if shares <= 0 || shares > shares_of(&env, &lp) {
            panic_with_error!(&env, PoolError::InsufficientShares);
        }
        let ready_at = env.ledger().timestamp() + config(&env).lp_cooldown;
        set_persistent(
            &env,
            &DataKey::Request(lp.clone()),
            &WithdrawRequest { shares, ready_at },
        );
        bump_instance(&env);
        WithdrawRequested { lp, shares, ready_at }.publish(&env);
    }

    /// Withdraw the requested shares once the cooldown has passed. Blocked
    /// during `Watch`, and only capital not locked for policies can leave.
    pub fn withdraw(env: Env, lp: Address) -> i128 {
        lp.require_auth();
        let request: WithdrawRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(lp.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, PoolError::NoWithdrawRequest));
        let now = env.ledger().timestamp();
        if now < request.ready_at {
            panic_with_error!(&env, PoolError::CooldownActive);
        }
        if now > request.ready_at + config(&env).lp_cooldown {
            panic_with_error!(&env, PoolError::RequestExpired);
        }
        let mut pool = load_pool(&env);
        if pool.phase == Phase::Watch {
            panic_with_error!(&env, PoolError::WithdrawBlockedDuringWatch);
        }
        let held = shares_of(&env, &lp);
        let shares = request.shares.min(held);
        if shares <= 0 {
            panic_with_error!(&env, PoolError::InsufficientShares);
        }
        let amount = shares * pool.capital / pool.shares;
        if amount > pool.capital - pool.locked {
            panic_with_error!(&env, PoolError::InsufficientFreeCapital);
        }
        pool.capital -= amount;
        pool.shares -= shares;
        set_persistent(&env, &DataKey::Shares(lp.clone()), &(held - shares));
        env.storage().persistent().remove(&DataKey::Request(lp.clone()));
        save_pool(&env, &pool);
        if amount > 0 {
            token::Client::new(&env, &asset(&env)).transfer(&env.current_contract_address(), &lp, &amount);
        }
        Withdrawn { lp, shares, amount }.publish(&env);
        amount
    }

    // ---- buyers ----

    /// Price cover on `covered` collateral units for `duration` seconds.
    pub fn quote(env: Env, covered: i128, duration: u64) -> Quote {
        let cfg = config(&env);
        let pool = load_pool(&env);
        quote_for(&env, &cfg, &pool, covered, duration)
    }

    /// Buy cover. Returns the policy id. Cover runs from
    /// `now + activation_delay` for `duration` seconds.
    pub fn buy(env: Env, buyer: Address, covered: i128, duration: u64) -> u64 {
        buyer.require_auth();
        let cfg = config(&env);
        let mut pool = load_pool(&env);
        if pool.phase != Phase::Normal {
            panic_with_error!(&env, PoolError::NotNormal);
        }
        let q = quote_for(&env, &cfg, &pool, covered, duration);
        token::Client::new(&env, &asset(&env)).transfer(
            &buyer,
            env.current_contract_address(),
            &q.premium,
        );
        let now = env.ledger().timestamp();
        let start = now + cfg.activation_delay;
        let end = start + duration;
        let id = pool.next_policy_id;
        pool.next_policy_id += 1;
        pool.capital += q.premium;
        pool.locked += q.exposure;
        set_persistent(
            &env,
            &DataKey::Policy(id),
            &Policy {
                owner: buyer.clone(),
                covered,
                exposure: q.exposure,
                premium: q.premium,
                start,
                end,
                status: PolicyStatus::Active,
                paid: 0,
            },
        );
        save_pool(&env, &pool);
        CoverBought {
            owner: buyer,
            policy_id: id,
            covered,
            premium: q.premium,
            start,
            end,
        }
        .publish(&env);
        id
    }

    // ---- depeg detection ----

    /// Ask the price guard and advance Normal → Watch → Triggered.
    /// Anyone can call; at most once per `observe_interval`. Returns the phase.
    pub fn observe(env: Env) -> Phase {
        let cfg = config(&env);
        let mut pool = load_pool(&env);
        if pool.phase == Phase::Triggered {
            return Phase::Triggered;
        }
        let now = env.ledger().timestamp();
        if pool.last_observe != 0 && now < pool.last_observe + cfg.observe_interval {
            panic_with_error!(&env, PoolError::TooSoon);
        }
        pool.last_observe = now;

        let guard = PegOracleClient::new(&env, &oracle(&env));
        let check = match guard.try_check(&cfg.strike, &cfg.min_agree) {
            Ok(Ok(c)) => c,
            _ => {
                // A broken guard is "no observation", never a trigger or a reset.
                save_pool(&env, &pool);
                ObservationSkipped { fresh: 0, below: 0 }.publish(&env);
                return pool.phase;
            }
        };

        if check.depegged {
            let mut watch = if pool.phase == Phase::Watch {
                load_watch(&env)
            } else {
                pool.phase = Phase::Watch;
                WatchStarted { start: now, price: check.median_below, below: check.below }.publish(&env);
                Watch { start: now, observations: 0, price_sum: 0 }
            };
            watch.observations += 1;
            watch.price_sum += check.median_below;
            WatchObserved {
                observations: watch.observations,
                price: check.median_below,
                below: check.below,
            }
            .publish(&env);

            if now - watch.start >= cfg.trigger_window && watch.observations >= cfg.min_observations {
                let trigger = Trigger {
                    at: now,
                    watch_start: watch.start,
                    settle_price: watch.price_sum / watch.observations as i128,
                };
                pool.phase = Phase::Triggered;
                env.storage().instance().set(&DataKey::Trigger, &trigger);
                Triggered {
                    watch_start: trigger.watch_start,
                    settle_price: trigger.settle_price,
                    observations: watch.observations,
                }
                .publish(&env);
            }
            env.storage().instance().set(&DataKey::Watch, &watch);
        } else if pool.phase == Phase::Watch && check.fresh >= cfg.min_agree {
            // Enough fresh oracles say the price is fine: the scare is over.
            pool.phase = Phase::Normal;
            env.storage().instance().remove(&DataKey::Watch);
            WatchReset { fresh: check.fresh, below: check.below }.publish(&env);
        } else if check.fresh < cfg.min_agree {
            ObservationSkipped { fresh: check.fresh, below: check.below }.publish(&env);
        }
        save_pool(&env, &pool);
        pool.phase
    }

    // ---- settlement ----

    /// Settle one policy: pay it, refund it, or expire it, whichever the state
    /// allows. Anyone can call it; money only ever goes to the policy owner.
    pub fn settle(env: Env, policy_id: u64) -> PolicyStatus {
        match settle_one(&env, policy_id) {
            Ok(status) => status,
            Err(e) => panic_with_error!(&env, e),
        }
    }

    /// Settle several policies, skipping any that can't be settled yet.
    /// Returns how many were settled.
    pub fn settle_many(env: Env, policy_ids: Vec<u64>) -> u32 {
        if policy_ids.len() > MAX_BATCH {
            panic_with_error!(&env, PoolError::BatchTooLarge);
        }
        let mut settled = 0;
        for id in policy_ids.iter() {
            if settle_one(&env, id).is_ok() {
                settled += 1;
            }
        }
        settled
    }

    // ---- views ----

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    pub fn pool(env: Env) -> Pool {
        load_pool(&env)
    }

    pub fn watch(env: Env) -> Option<Watch> {
        env.storage().instance().get(&DataKey::Watch)
    }

    pub fn trigger(env: Env) -> Option<Trigger> {
        env.storage().instance().get(&DataKey::Trigger)
    }

    pub fn policy(env: Env, policy_id: u64) -> Policy {
        load_policy(&env, policy_id).unwrap_or_else(|| panic_with_error!(&env, PoolError::PolicyNotFound))
    }

    pub fn position(env: Env, lp: Address) -> Position {
        let pool = load_pool(&env);
        let shares = shares_of(&env, &lp);
        let value = if pool.shares == 0 { 0 } else { shares * pool.capital / pool.shares };
        let request: Option<WithdrawRequest> = env.storage().persistent().get(&DataKey::Request(lp));
        let (requested_shares, ready_at) = match request {
            Some(r) => (r.shares, r.ready_at),
            None => (0, 0),
        };
        Position {
            shares,
            value,
            requested_shares,
            ready_at,
        }
    }

    pub fn asset(env: Env) -> Address {
        asset(&env)
    }

    pub fn oracle(env: Env) -> Address {
        oracle(&env)
    }

    pub fn admin(env: Env) -> Address {
        admin(&env)
    }

    // ---- admin ----
    // The admin can't change the config, move funds or settle policies. Only
    // upgrades and handing over the admin role.

    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        admin(&env).require_auth();
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }

    pub fn set_admin(env: Env, new_admin: Address) {
        admin(&env).require_auth();
        new_admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &new_admin);
    }
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

fn settle_one(env: &Env, policy_id: u64) -> Result<PolicyStatus, PoolError> {
    let mut policy = load_policy(env, policy_id).ok_or(PoolError::PolicyNotFound)?;
    if policy.status != PolicyStatus::Active {
        return Err(PoolError::AlreadySettled);
    }
    let cfg = config(env);
    let mut pool = load_pool(env);
    let now = env.ledger().timestamp();

    let (status, amount) = match pool.phase {
        Phase::Normal => {
            if now < policy.end {
                return Err(PoolError::NotSettleable);
            }
            (PolicyStatus::Expired, 0)
        }
        Phase::Watch => {
            // A policy still running when the watch began might pay later.
            let watch = load_watch(env);
            if now < policy.end || policy.end > watch.start {
                return Err(PoolError::NotSettleable);
            }
            (PolicyStatus::Expired, 0)
        }
        Phase::Triggered => {
            let t: Trigger = env.storage().instance().get(&DataKey::Trigger).unwrap();
            if policy.start <= t.watch_start && t.watch_start < policy.end {
                (PolicyStatus::Paid, payout(&cfg, &policy, t.settle_price))
            } else if policy.start > t.watch_start {
                // Bought before the depeg but not yet started: give the premium back.
                (PolicyStatus::Refunded, policy.premium.min(pool.capital))
            } else {
                (PolicyStatus::Expired, 0)
            }
        }
    };

    pool.capital -= amount;
    pool.locked -= policy.exposure;
    policy.status = status;
    policy.paid = amount;
    set_persistent(env, &DataKey::Policy(policy_id), &policy);
    save_pool(env, &pool);
    if amount > 0 {
        token::Client::new(env, &asset(env)).transfer(
            &env.current_contract_address(),
            &policy.owner,
            &amount,
        );
    }
    PolicySettled {
        owner: policy.owner,
        policy_id,
        status,
        amount,
    }
    .publish(env);
    Ok(status)
}

/// `covered × min(1 − settle_price, max_loss)`, never more than the locked exposure.
pub fn payout(cfg: &Config, policy: &Policy, settle_price: i128) -> i128 {
    let loss = (PRICE_SCALE - settle_price).max(0);
    let cap = cfg.max_loss_bps as i128 * (PRICE_SCALE / BPS);
    let amount = policy.covered * loss.min(cap) / PRICE_SCALE;
    amount.min(policy.exposure)
}

fn quote_for(env: &Env, cfg: &Config, pool: &Pool, covered: i128, duration: u64) -> Quote {
    if covered < cfg.min_cover {
        panic_with_error!(env, PoolError::InvalidAmount);
    }
    if duration < cfg.min_duration || duration > cfg.max_duration {
        panic_with_error!(env, PoolError::InvalidDuration);
    }
    let exposure = ceil_div(covered * cfg.max_loss_bps as i128, BPS);
    if pool.capital <= 0 || pool.locked + exposure > pool.capital {
        panic_with_error!(env, PoolError::InsufficientCapacity);
    }
    let utilization_bps = ((pool.locked + exposure) * BPS / pool.capital) as u32;
    let apr_bps = apr_for(cfg, utilization_bps);
    let premium = ceil_div(covered * apr_bps as i128 * duration as i128, BPS * YEAR).max(1);
    Quote {
        premium,
        exposure,
        apr_bps,
        utilization_bps,
    }
}

/// Piecewise-linear premium curve: base → kink APR up to the kink, then → max APR at 100%.
pub fn apr_for(cfg: &Config, utilization_bps: u32) -> u32 {
    let u = utilization_bps.min(BPS as u32) as u64;
    let (base, kink_u, kink, max) = (
        cfg.base_apr_bps as u64,
        cfg.kink_util_bps as u64,
        cfg.kink_apr_bps as u64,
        cfg.max_apr_bps as u64,
    );
    let apr = if u <= kink_u {
        base + (kink - base) * u / kink_u
    } else {
        kink + (max - kink) * (u - kink_u) / (BPS as u64 - kink_u)
    };
    apr as u32
}

pub fn valid_config(c: &Config) -> bool {
    c.strike > 0
        && c.strike < PRICE_SCALE
        && c.min_agree >= 1
        && c.observe_interval >= 1
        && c.min_observations >= 1
        && c.min_duration >= 1
        && c.min_duration <= c.max_duration
        && c.min_cover > 0
        && c.max_loss_bps >= 1
        && c.max_loss_bps <= BPS as u32
        && c.kink_util_bps >= 1
        && c.kink_util_bps < BPS as u32
        && c.base_apr_bps <= c.kink_apr_bps
        && c.kink_apr_bps <= c.max_apr_bps
        // A premium can never exceed the exposure it buys, so refunds stay covered.
        && (c.max_apr_bps as i128) * (c.max_duration as i128) <= (c.max_loss_bps as i128) * YEAR
}

fn ceil_div(a: i128, b: i128) -> i128 {
    (a + b - 1) / b
}

fn config(env: &Env) -> Config {
    env.storage().instance().get(&DataKey::Config).unwrap()
}

fn asset(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Asset).unwrap()
}

fn oracle(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Oracle).unwrap()
}

fn admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

fn load_pool(env: &Env) -> Pool {
    env.storage().instance().get(&DataKey::Pool).unwrap()
}

fn save_pool(env: &Env, pool: &Pool) {
    env.storage().instance().set(&DataKey::Pool, pool);
    bump_instance(env);
}

fn load_watch(env: &Env) -> Watch {
    env.storage().instance().get(&DataKey::Watch).unwrap()
}

fn load_policy(env: &Env, id: u64) -> Option<Policy> {
    env.storage().persistent().get(&DataKey::Policy(id))
}

fn shares_of(env: &Env, lp: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::Shares(lp.clone()))
        .unwrap_or(0)
}

fn set_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, value: &V) {
    let store = env.storage().persistent();
    store.set(key, value);
    store.extend_ttl(key, TTL_THRESHOLD, env.storage().max_ttl());
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

#[cfg(test)]
mod test;
