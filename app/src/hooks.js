import { useCallback, useEffect, useRef, useState } from "react";
import { tokenBalance, view } from "./stellar.js";

/** Run `load` now and every `ms` milliseconds; `reload()` refreshes at once. */
export function usePolling(load, deps, ms = 10_000) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const data = await load();
      if (mine === seq.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (mine === seq.current) setState((s) => ({ ...s, error, loading: false }));
    }
  }, deps);
  useEffect(() => {
    run();
    const t = setInterval(run, ms);
    return () => clearInterval(t);
  }, [run, ms]);
  return { ...state, reload: run };
}

/** Everything the screens need about one market, refreshed together. */
export function useMarket(market) {
  return usePolling(
    async () => {
      const [config, pool, watch, trigger, sources, readings] = await Promise.all([
        view(market.pool, "config"),
        view(market.pool, "pool"),
        view(market.pool, "watch"),
        view(market.pool, "trigger"),
        view(market.guard, "sources"),
        view(market.guard, "readings"),
      ]);
      const guard = await view(market.guard, "check", { strike: config.strike, min_agree: config.min_agree });
      return { config, pool, watch: watch ?? null, trigger: trigger ?? null, guard, sources, readings };
    },
    [market.pool, market.guard],
    10_000,
  );
}

export function useBalance(tokenId, address) {
  return usePolling(async () => (address ? tokenBalance(tokenId, address) : 0n), [tokenId, address], 15_000);
}
