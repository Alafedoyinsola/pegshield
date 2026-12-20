//! # Peg oracle (PegShield price guard)
//!
//! Reads one stablecoin's USD price from several SEP-40 feeds (Reflector,
//! RedStone, scenario feeds) and answers one question for the cover pool:
//! **do at least `k` fresh, independent sources see the price below the strike?**
//!
//! Design choices, from checking the live feeds on day 0:
//! - **Freshness is per source.** Reflector updates every 5 minutes. RedStone
//!   pushes only when the price moves or on a 12-hour heartbeat, so a RedStone
//!   reading can be hours old and still valid.
//! - **k-of-n instead of median + spread guard.** With a spread guard, one
//!   lagging oracle could block a real payout. With k-of-n (k >= 2), one bad
//!   oracle can't trigger a payout and, with n > k, one stale oracle can't
//!   block one.
//! - **A broken source can't brick the guard.** Calls use `try_lastprice`, so a
//!   source that traps or returns garbage is reported as `Failed` and skipped.
//!
//! Prices are normalized to micro-USD (`1_000_000` = $1.00).
#![no_std]

pub use pegshield_sep40::peg::{PegCheck, PRICE_SCALE};
use pegshield_sep40::{usd, Asset, PriceData, Sep40Client};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, Address, BytesN,
    ContractExecutable, Env, Symbol, Vec,
};
/// Upper bound on sources, to keep `check` cheap and predictable.
pub const MAX_SOURCES: u32 = 5;
/// Highest `decimals()` we accept from a feed.
pub const MAX_DECIMALS: u32 = 18;
/// A source's `max_age` must be between 1 second and this (7 days).
pub const MAX_MAX_AGE: u64 = 7 * 24 * 3600;
/// Readings stamped further than this in the future are rejected.
pub const MAX_FUTURE_SKEW: u64 = 60;

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 7 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 30 * DAY_LEDGERS;

/// One configured price source.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Source {
    /// SEP-40 feed contract.
    pub oracle: Address,
    /// Key of the covered coin in that feed (`Other("USDT")`, `Stellar(C...)`, ...).
    pub asset: Asset,
    /// Oldest reading still accepted, in seconds.
    pub max_age: u64,
    /// The feed's `decimals()`, cached when the source was added.
    pub decimals: u32,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    /// Recent enough and well-formed: counts toward the check.
    Fresh,
    /// Well-formed but older than the source's `max_age`.
    Stale,
    /// The feed has no price for this asset.
    Missing,
    /// Non-positive price, timestamp in the future, or overflow when scaling.
    Invalid,
    /// The call to the feed failed.
    Failed,
}

/// What one source reported. `price` is in micro-USD and is 0 when unknown.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reading {
    pub oracle: Address,
    pub status: Status,
    pub price: i128,
    pub timestamp: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum OracleError {
    TooManySources = 1,
    BaseNotUsd = 2,
    DuplicateSource = 3,
    SourceNotFound = 4,
    InvalidMaxAge = 5,
    InvalidDecimals = 6,
    InvalidParams = 7,
    SourceUnreachable = 8,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Label,
    Sources,
}

#[contract]
pub struct PegOracle;

#[contractimpl]
impl PegOracle {
    /// `label` names the covered coin, for display (for example `USDC`).
    pub fn __constructor(env: Env, admin: Address, label: Symbol) {
        let store = env.storage().instance();
        store.set(&DataKey::Admin, &admin);
        store.set(&DataKey::Label, &label);
        store.set(&DataKey::Sources, &Vec::<Source>::new(&env));
    }

    // ---- admin ----

    /// Add a SEP-40 feed. The feed must quote in USD; its decimals are cached.
    pub fn add_source(env: Env, oracle: Address, asset: Asset, max_age: u64) {
        Self::admin(env.clone()).require_auth();
        let mut sources = Self::sources(env.clone());
        if sources.len() >= MAX_SOURCES {
            panic_with_error!(&env, OracleError::TooManySources);
        }
        if max_age == 0 || max_age > MAX_MAX_AGE {
            panic_with_error!(&env, OracleError::InvalidMaxAge);
        }
        if sources
            .iter()
            .any(|s| s.oracle == oracle && s.asset == asset)
        {
            panic_with_error!(&env, OracleError::DuplicateSource);
        }
        let feed = Sep40Client::new(&env, &oracle);
        match feed.try_base() {
            Ok(Ok(base)) if base == usd(&env) => {}
            Ok(Ok(_)) => panic_with_error!(&env, OracleError::BaseNotUsd),
            _ => panic_with_error!(&env, OracleError::SourceUnreachable),
        }
        let decimals = match feed.try_decimals() {
            Ok(Ok(d)) if d <= MAX_DECIMALS => d,
            Ok(Ok(_)) => panic_with_error!(&env, OracleError::InvalidDecimals),
            _ => panic_with_error!(&env, OracleError::SourceUnreachable),
        };
        sources.push_back(Source {
            oracle,
            asset,
            max_age,
            decimals,
        });
        Self::save_sources(&env, &sources);
    }

    pub fn remove_source(env: Env, index: u32) {
        Self::admin(env.clone()).require_auth();
        let mut sources = Self::sources(env.clone());
        if index >= sources.len() {
            panic_with_error!(&env, OracleError::SourceNotFound);
        }
        sources.remove(index);
        Self::save_sources(&env, &sources);
    }

    /// Hand over admin rights. Both the current and the new admin must sign.
    pub fn set_admin(env: Env, new_admin: Address) {
        Self::admin(env.clone()).require_auth();
        new_admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &new_admin);
    }

    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        Self::admin(env.clone()).require_auth();
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }

    // ---- views ----

    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    pub fn label(env: Env) -> Symbol {
        env.storage().instance().get(&DataKey::Label).unwrap()
    }

    pub fn sources(env: Env) -> Vec<Source> {
        env.storage()
            .instance()
            .get(&DataKey::Sources)
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Every source's latest reading, classified. For UIs and keepers.
    pub fn readings(env: Env) -> Vec<Reading> {
        let now = env.ledger().timestamp();
        let mut out = Vec::new(&env);
        for source in Self::sources(env.clone()).iter() {
            out.push_back(read_source(&env, &source, now));
        }
        out
    }

    /// Do at least `min_agree` fresh sources report a price below `strike`
    /// (micro-USD)? Never fails because of a source: bad sources are skipped.
    pub fn check(env: Env, strike: i128, min_agree: u32) -> PegCheck {
        if strike <= 0 || min_agree == 0 {
            panic_with_error!(&env, OracleError::InvalidParams);
        }
        let now = env.ledger().timestamp();
        let mut fresh = Vec::new(&env);
        let mut below = Vec::new(&env);
        for source in Self::sources(env.clone()).iter() {
            let reading = read_source(&env, &source, now);
            if reading.status == Status::Fresh {
                fresh.push_back(reading.price);
                if reading.price < strike {
                    below.push_back(reading.price);
                }
            }
        }
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        PegCheck {
            fresh: fresh.len(),
            below: below.len(),
            depegged: below.len() >= min_agree,
            median: median(&env, &fresh),
            median_below: median(&env, &below),
            timestamp: now,
        }
    }
}

impl PegOracle {
    fn save_sources(env: &Env, sources: &Vec<Source>) {
        env.storage().instance().set(&DataKey::Sources, sources);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }
}

/// Query one feed and classify the answer. Never panics because of the feed.
fn read_source(env: &Env, source: &Source, now: u64) -> Reading {
    let feed = Sep40Client::new(env, &source.oracle);
    let result = feed.try_lastprice(&source.asset);
    let reading = |status, price, timestamp| Reading {
        oracle: source.oracle.clone(),
        status,
        price,
        timestamp,
    };
    let data: PriceData = match result {
        Ok(Ok(Some(data))) => data,
        Ok(Ok(None)) => return reading(Status::Missing, 0, 0),
        _ => return reading(Status::Failed, 0, 0),
    };
    if data.price <= 0 || data.timestamp > now.saturating_add(MAX_FUTURE_SKEW) {
        return reading(Status::Invalid, 0, data.timestamp);
    }
    let price = match normalize(data.price, source.decimals) {
        Some(p) if p > 0 => p,
        _ => return reading(Status::Invalid, 0, data.timestamp),
    };
    let age = now.saturating_sub(data.timestamp);
    let status = if age > source.max_age {
        Status::Stale
    } else {
        Status::Fresh
    };
    reading(status, price, data.timestamp)
}

/// Scale a feed price with `decimals` to micro-USD, rounding down.
pub fn normalize(price: i128, decimals: u32) -> Option<i128> {
    const TARGET: u32 = 6;
    if decimals >= TARGET {
        Some(price / 10i128.checked_pow(decimals - TARGET)?)
    } else {
        price.checked_mul(10i128.checked_pow(TARGET - decimals)?)
    }
}

/// Median of a small list (lower-middle average for even counts); 0 if empty.
fn median(env: &Env, values: &Vec<i128>) -> i128 {
    let n = values.len();
    if n == 0 {
        return 0;
    }
    // Insertion sort: at most MAX_SOURCES elements.
    let mut sorted: Vec<i128> = Vec::new(env);
    for v in values.iter() {
        let mut i = 0;
        while i < sorted.len() && sorted.get_unchecked(i) <= v {
            i += 1;
        }
        sorted.insert(i, v);
    }
    let mid = n / 2;
    if n % 2 == 1 {
        sorted.get_unchecked(mid)
    } else {
        (sorted.get_unchecked(mid - 1) + sorted.get_unchecked(mid)) / 2
    }
}

#[cfg(test)]
mod test;
