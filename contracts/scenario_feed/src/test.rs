#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{testutils::Address as _, testutils::Ledger, vec, Symbol};

fn setup() -> (Env, ScenarioFeedClient<'static>, Asset) {
    let env = Env::default();
    let admin = Address::generate(&env);
    let usdc = Asset::Other(Symbol::new(&env, "USDC"));
    let id = env.register(ScenarioFeed, (admin, vec![&env, usdc.clone()]));
    let client = ScenarioFeedClient::new(&env, &id);
    (env, client, usdc)
}

const ONE: i128 = 100_000_000_000_000; // $1 at 14 decimals

#[test]
fn reports_sep40_metadata() {
    let (env, feed, usdc) = setup();
    assert_eq!(feed.base(), usd(&env));
    assert_eq!(feed.decimals(), 14);
    assert_eq!(feed.resolution(), 300);
    assert_eq!(feed.assets(), vec![&env, usdc]);
}

#[test]
fn empty_asset_has_no_price() {
    let (_env, feed, usdc) = setup();
    assert_eq!(feed.lastprice(&usdc), None);
    assert_eq!(feed.prices(&usdc, &3), None);
}

#[test]
fn set_and_read_prices() {
    let (env, feed, usdc) = setup();
    env.mock_all_auths();

    env.ledger().set_timestamp(1_000);
    feed.set_price(&usdc, &ONE);
    env.ledger().set_timestamp(1_300);
    feed.set_price(&usdc, &(ONE * 95 / 100));

    assert_eq!(
        feed.lastprice(&usdc),
        Some(PriceData { price: ONE * 95 / 100, timestamp: 1_300 })
    );
    // Newest first.
    let last_two = feed.prices(&usdc, &2).unwrap();
    assert_eq!(last_two.get(0).unwrap().timestamp, 1_300);
    assert_eq!(last_two.get(1).unwrap().timestamp, 1_000);
    // Asking for more than exists returns what exists.
    assert_eq!(feed.prices(&usdc, &10).unwrap().len(), 2);
    // Historical lookup returns the record in force at that time.
    assert_eq!(feed.price(&usdc, &1_299).unwrap().price, ONE);
    assert_eq!(feed.price(&usdc, &999), None);
}

#[test]
fn history_is_capped() {
    let (env, feed, usdc) = setup();
    env.mock_all_auths();
    for i in 0..(HISTORY + 5) {
        env.ledger().set_timestamp(1_000 + i as u64);
        feed.set_price(&usdc, &(ONE + i as i128));
    }
    let all = feed.prices(&usdc, &100).unwrap();
    assert_eq!(all.len(), HISTORY);
    assert_eq!(all.get(0).unwrap().price, ONE + (HISTORY + 4) as i128);
}

#[test]
fn rejects_bad_input() {
    let (env, feed, usdc) = setup();
    env.mock_all_auths();
    assert_eq!(
        feed.try_set_price(&usdc, &0),
        Err(Ok(FeedError::InvalidPrice.into()))
    );
    let dai = Asset::Other(Symbol::new(&env, "DAI"));
    assert_eq!(
        feed.try_set_price(&dai, &ONE),
        Err(Ok(FeedError::UnknownAsset.into()))
    );
    assert_eq!(
        feed.try_add_asset(&usdc),
        Err(Ok(FeedError::AssetExists.into()))
    );
    feed.add_asset(&dai);
    feed.set_price(&dai, &ONE);
    assert_eq!(feed.lastprice(&dai).unwrap().price, ONE);
}

#[test]
fn only_admin_can_set_prices() {
    let (_env, feed, usdc) = setup();
    // No auths mocked: the admin signature is missing.
    assert!(feed.try_set_price(&usdc, &ONE).is_err());
}
