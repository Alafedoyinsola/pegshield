//! Types and a client for SEP-40 price feeds.
//!
//! The definitions follow the trait in
//! <https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0040.md>
//! so that values encode the same way as in Reflector and RedStone. That makes
//! these contracts and our scenario feed interchangeable.
#![no_std]

use soroban_sdk::{contractclient, contracttype, Address, Env, Symbol, Vec};

/// An asset as SEP-40 identifies it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    /// A Stellar token, by its contract address (for example a Stellar Asset Contract).
    Stellar(Address),
    /// Any other asset, by ticker (for example `USD`, `USDT`).
    Other(Symbol),
}

/// One price record. `price` is scaled by `10^decimals()` of the feed.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// The SEP-40 interface (a subset is enough for callers; feeds implement all of it).
#[contractclient(name = "Sep40Client")]
pub trait Sep40 {
    fn base(env: Env) -> Asset;
    fn assets(env: Env) -> Vec<Asset>;
    fn decimals(env: Env) -> u32;
    fn resolution(env: Env) -> u32;
    fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData>;
    fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>>;
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
}

/// `Asset::Other("USD")`, the base every PegShield source must quote in.
pub fn usd(env: &Env) -> Asset {
    Asset::Other(Symbol::new(env, "USD"))
}

/// The interface between the cover pool and the price guard (`peg_oracle`).
///
/// It lives here, not in the `peg-oracle` crate, so the pool can call the guard
/// without depending on its crate. A crate dependency would compile the guard's
/// exported functions into the pool's wasm.
pub mod peg {
    use soroban_sdk::{contractclient, contracttype, Env};

    /// $1.00 in the normalized unit (micro-USD).
    pub const PRICE_SCALE: i128 = 1_000_000;

    /// Answer to `check`.
    #[contracttype]
    #[derive(Clone, Debug, Eq, PartialEq)]
    pub struct PegCheck {
        /// Sources with a fresh reading.
        pub fresh: u32,
        /// Fresh sources reporting a price below the strike.
        pub below: u32,
        /// `below >= min_agree`.
        pub depegged: bool,
        /// Median of all fresh prices (0 if none).
        pub median: i128,
        /// Median of the fresh prices below the strike (0 if none). Used to settle.
        pub median_below: i128,
        /// Ledger time of the check.
        pub timestamp: u64,
    }

    #[contractclient(name = "PegOracleClient")]
    pub trait PegOracleInterface {
        /// Do at least `min_agree` fresh sources report a price below `strike` (micro-USD)?
        fn check(env: Env, strike: i128, min_agree: u32) -> PegCheck;
    }
}
