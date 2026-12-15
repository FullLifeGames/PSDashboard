/** One memo per fetcher: the global map without a fetcher, a map held weakly by the fetcher object otherwise. */
export function fetcherMemo<V>(): (fetcher: object | undefined) => Map<string, V> {
  const global = new Map<string, V>();
  const perFetcher = new WeakMap<object, Map<string, V>>();
  return fetcher => {
    if (!fetcher) return global;
    let memo = perFetcher.get(fetcher);
    if (!memo) {
      memo = new Map();
      perFetcher.set(fetcher, memo);
    }
    return memo;
  };
}
