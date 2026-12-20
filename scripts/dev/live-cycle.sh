#!/usr/bin/env bash
# Day-2 live cycle on testnet: deposit → buy → crash → trigger → payout → LP exit.
set -u
export PATH="/c/Users/user/bin:$PATH"
N="--network testnet"
USDC_KEY='{"Other":"USDC"}'
ONE=100000000000000
pk() { stellar keys public-key "$1"; }
tx() { # invoke with signing; print result + explorer link
  local src=$1; shift
  local out; out=$(stellar contract invoke --source "$src" $N --id "$@" 2>&1)
  local link; link=$(echo "$out" | grep -o "https://stellar.expert[^ ]*tx/[a-f0-9]*" | tail -1)
  local res; res=$(echo "$out" | grep -v "^ℹ️\|Signing\|Submitting\|Simulat\|Transaction hash\|🌎\|🔗\|^$" | tail -1)
  echo "    result: $res"
  echo "    tx: $link"
}
view() { stellar contract invoke --source pegshield-deployer $N --send=no --id "$@" 2>&1 | tail -1; }
bal() { view pegshield-tusdc -- balance --id "$(pk "$1")"; }
feeds() { for f in pegshield-feed-a:$1 pegshield-feed-b:$2; do tx pegshield-deployer "${f%%:*}" -- set_price --asset "$USDC_KEY" --price "${f##*:}" >/dev/null; done; }
stamp() { date -u +%H:%M:%S; }

echo "[$(stamp)] 0. Refresh scripted feeds to \$1.00 (they went stale overnight)"
feeds $ONE $ONE
echo "    guard: $(view pegshield-oracle-usdc -- check --strike 970000 --min_agree 2)"

echo "[$(stamp)] 1. LP deposits 100,000 TUSDC"
tx pegshield-lp pegshield-pool-usdc -- deposit --lp "$(pk pegshield-lp)" --amount 1000000000000

echo "[$(stamp)] 2. Buyer quotes and buys 20,000 cover for 7 days"
echo "    quote: $(view pegshield-pool-usdc -- quote --covered 200000000000 --duration 604800)"
B0=$(bal pegshield-buyer)
tx pegshield-buyer pegshield-pool-usdc -- buy --buyer "$(pk pegshield-buyer)" --covered 200000000000 --duration 604800
echo "    buyer balance before/after: $B0 → $(bal pegshield-buyer)"
echo "    policy: $(view pegshield-pool-usdc -- policy --policy_id 1)"

echo "[$(stamp)] 3. First observe (all fine)"
tx pegshield-keeper pegshield-pool-usdc -- observe
echo "    waiting 130 s for the cover to activate..."
sleep 130

echo "[$(stamp)] 4. Crash: scripted feeds A=\$0.93, B=\$0.92; real Reflector unchanged"
for i in 1 2 3 4 5 6 7; do
  feeds $((ONE*93/100)) $((ONE*92/100))
  echo "  [$(stamp)] observe #$i — guard: $(view pegshield-oracle-usdc -- check --strike 970000 --min_agree 2)"
  tx pegshield-keeper pegshield-pool-usdc -- observe
  phase=$(view pegshield-pool-usdc -- pool | grep -o '"phase":"[A-Za-z]*"')
  echo "    $phase"
  [ "$phase" = '"phase":"Triggered"' ] && break
  sleep 62
done
echo "    trigger: $(view pegshield-pool-usdc -- trigger)"

echo "[$(stamp)] 5. Keeper settles policy 1 (payout goes to the buyer)"
B1=$(bal pegshield-buyer)
tx pegshield-keeper pegshield-pool-usdc -- settle --policy_id 1
echo "    buyer balance: $B1 → $(bal pegshield-buyer)"
echo "    policy: $(view pegshield-pool-usdc -- policy --policy_id 1)"
echo "    pool: $(view pegshield-pool-usdc -- pool)"

echo "[$(stamp)] 6. LP requests full withdrawal, waits out the 180 s cooldown, withdraws"
SH=$(view pegshield-pool-usdc -- position --lp "$(pk pegshield-lp)" | grep -o '"shares":"[0-9]*"' | grep -o '[0-9]*')
tx pegshield-lp pegshield-pool-usdc -- request_withdraw --lp "$(pk pegshield-lp)" --shares "$SH"
sleep 185
L0=$(bal pegshield-lp)
tx pegshield-lp pegshield-pool-usdc -- withdraw --lp "$(pk pegshield-lp)"
echo "    LP balance: $L0 → $(bal pegshield-lp)"
echo "    pool: $(view pegshield-pool-usdc -- pool)"

echo "[$(stamp)] 7. Reset scripted feeds to \$1.00"
feeds $ONE $ONE
echo "[$(stamp)] done"
