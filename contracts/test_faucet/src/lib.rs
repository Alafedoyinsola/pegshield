//! # Test faucet (testnet demo only)
//!
//! Becomes the admin of PegShield's test collateral (a Stellar Asset Contract),
//! so anyone can get a fixed amount of test USDC once per cooldown, and the web
//! app never needs an admin key. The amount and cooldown are fixed at deploy time.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contractmeta, contracttype, panic_with_error,
    token::StellarAssetClient, Address, Env,
};

contractmeta!(
    key = "desc",
    val = "PegShield test faucet: mints TEST collateral on testnet. Not real money."
);

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum FaucetError {
    TooSoon = 1,
    InvalidParams = 2,
}

#[contracttype]
enum DataKey {
    Token,
    Amount,
    Cooldown,
    Last(Address),
}

#[contract]
pub struct TestFaucet;

#[contractimpl]
impl TestFaucet {
    pub fn __constructor(env: Env, token: Address, amount: i128, cooldown: u64) {
        if amount <= 0 {
            panic_with_error!(&env, FaucetError::InvalidParams);
        }
        let s = env.storage().instance();
        s.set(&DataKey::Token, &token);
        s.set(&DataKey::Amount, &amount);
        s.set(&DataKey::Cooldown, &cooldown);
    }

    /// Mint `amount` test tokens to `to` (who must sign). Returns the amount.
    pub fn drip(env: Env, to: Address) -> i128 {
        to.require_auth();
        let s = env.storage().instance();
        let token: Address = s.get(&DataKey::Token).unwrap();
        let amount: i128 = s.get(&DataKey::Amount).unwrap();
        let cooldown: u64 = s.get(&DataKey::Cooldown).unwrap();
        let now = env.ledger().timestamp();
        let key = DataKey::Last(to.clone());
        if let Some(last) = env.storage().temporary().get::<_, u64>(&key) {
            if now < last + cooldown {
                panic_with_error!(&env, FaucetError::TooSoon);
            }
        }
        env.storage().temporary().set(&key, &now);
        let max = env.storage().max_ttl();
        env.storage().instance().extend_ttl(max / 2, max);
        StellarAssetClient::new(&env, &token).mint(&to, &amount);
        amount
    }

    /// Seconds until `who` can drip again (0 = now).
    pub fn wait_for(env: Env, who: Address) -> u64 {
        let cooldown: u64 = env.storage().instance().get(&DataKey::Cooldown).unwrap();
        let now = env.ledger().timestamp();
        match env.storage().temporary().get::<_, u64>(&DataKey::Last(who)) {
            Some(last) if now < last + cooldown => last + cooldown - now,
            _ => 0,
        }
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }

    pub fn amount(env: Env) -> i128 {
        env.storage().instance().get(&DataKey::Amount).unwrap()
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::{Address as _, Ledger}, token::TokenClient};

    #[test]
    fn drips_once_per_cooldown() {
        let env = Env::default();
        env.mock_all_auths();
        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer);
        let faucet = env.register(TestFaucet, (sac.address(), 1_000_0000000i128, 3600u64));
        StellarAssetClient::new(&env, &sac.address()).set_admin(&faucet);

        let f = TestFaucetClient::new(&env, &faucet);
        let user = Address::generate(&env);
        assert_eq!(f.drip(&user), 1_000_0000000);
        assert_eq!(TokenClient::new(&env, &sac.address()).balance(&user), 1_000_0000000);
        assert_eq!(f.wait_for(&user), 3600);
        let too_soon = soroban_sdk::Error::from_contract_error(FaucetError::TooSoon as u32);
        assert_eq!(f.try_drip(&user), Err(Ok(too_soon)));

        env.ledger().with_mut(|l| l.timestamp += 3600);
        assert_eq!(f.wait_for(&user), 0);
        f.drip(&user);
        assert_eq!(TokenClient::new(&env, &sac.address()).balance(&user), 2_000_0000000);
    }
}
