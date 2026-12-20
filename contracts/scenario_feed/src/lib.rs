//! # Scenario feed (testnet demo only)
//!
//! A SEP-40 price feed whose prices are **set by hand** by its admin. PegShield's
//! demo uses two of these next to a real Reflector feed. That lets a crash
//! replay move prices on testnet, where no stablecoin is actually depegging.
//!
//! It implements the same interface as Reflector and RedStone, so the
//! `peg_oracle` contract reads it exactly like a real oracle. It is labelled
//! as scripted in its contract metadata and must never back real money.
#![no_std]

use pegshield_sep40::{usd, Asset, PriceData};
use soroban_sdk::{
    contract, contracterror, contractimpl, contractmeta, contracttype, panic_with_error, Address,
    BytesN, ContractExecutable, Env, Vec,
};

contractmeta!(
    key = "desc",
    val = "PegShield scenario feed: SCRIPTED prices for testnet demos only. Not a real oracle."
);

/// Same precision as Reflector, so the demo exercises real-world scaling.
pub const DECIMALS: u32 = 14;
/// Nominal tick period in seconds (SEP-40 `resolution`).
pub const RESOLUTION: u32 = 300;
/// Price records kept per asset.
pub const HISTORY: u32 = 32;

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 7 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 30 * DAY_LEDGERS;

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Assets,
    History(Asset),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FeedError {
    UnknownAsset = 1,
    InvalidPrice = 2,
    AssetExists = 3,
}

#[contract]
pub struct ScenarioFeed;

#[contractimpl]
impl ScenarioFeed {
    pub fn __constructor(env: Env, admin: Address, assets: Vec<Asset>) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Assets, &assets);
    }

    /// Record `price` (scaled by `10^DECIMALS`) for `asset` at the current ledger time.
    pub fn set_price(env: Env, asset: Asset, price: i128) {
        Self::admin(env.clone()).require_auth();
        if price <= 0 {
            panic_with_error!(&env, FeedError::InvalidPrice);
        }
        if !Self::assets(env.clone()).contains(&asset) {
            panic_with_error!(&env, FeedError::UnknownAsset);
        }
        let key = DataKey::History(asset);
        let mut history: Vec<PriceData> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env));
        history.push_back(PriceData {
            price,
            timestamp: env.ledger().timestamp(),
        });
        while history.len() > HISTORY {
            history.pop_front();
        }
        env.storage().persistent().set(&key, &history);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    pub fn add_asset(env: Env, asset: Asset) {
        Self::admin(env.clone()).require_auth();
        let mut assets = Self::assets(env.clone());
        if assets.contains(&asset) {
            panic_with_error!(&env, FeedError::AssetExists);
        }
        assets.push_back(asset);
        env.storage().instance().set(&DataKey::Assets, &assets);
    }

    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        Self::admin(env.clone()).require_auth();
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }

    // ---- SEP-40 ----

    pub fn base(env: Env) -> Asset {
        usd(&env)
    }

    pub fn assets(env: Env) -> Vec<Asset> {
        env.storage()
            .instance()
            .get(&DataKey::Assets)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn decimals(_env: Env) -> u32 {
        DECIMALS
    }

    pub fn resolution(_env: Env) -> u32 {
        RESOLUTION
    }

    /// Newest record at or before `timestamp`.
    pub fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        let history = Self::history(&env, asset)?;
        history.iter().rev().find(|p| p.timestamp <= timestamp)
    }

    /// Up to `records` most recent records, newest first.
    pub fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        let history = Self::history(&env, asset)?;
        let mut out = Vec::new(&env);
        for p in history.iter().rev().take(records as usize) {
            out.push_back(p);
        }
        Some(out)
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        Self::history(&env, asset)?.last()
    }
}

impl ScenarioFeed {
    fn history(env: &Env, asset: Asset) -> Option<Vec<PriceData>> {
        let history: Vec<PriceData> = env
            .storage()
            .persistent()
            .get(&DataKey::History(asset))?;
        if history.is_empty() {
            None
        } else {
            Some(history)
        }
    }
}

#[cfg(test)]
mod test;
