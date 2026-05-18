---
'@solana/react': minor
---

Add `useSubscription` — a React hook for subscription-based live data. Pass a `ReactiveStreamSource<T>` (satisfied by `PendingRpcSubscriptionsRequest`) and the hook opens the subscription on mount, re-opens whenever the source identity changes, and tears it down on unmount.

```tsx
function SlotIndicator() {
    const client = useClient<ClientWithRpcSubscriptions<SlotNotificationsApi>>();
    const source = useMemo(() => client.rpcSubscriptions.slotNotifications(), [client]);
    const { data, error, retry } = useSubscription(source);
    if (error) return <button onClick={retry}>Reconnect</button>;
    return <p>{data ? `Slot ${data.slot}` : 'Connecting…'}</p>;
}
```

The result reports `status` as one of `loading | loaded | error | retrying | disabled`. Notifications shaped as `SolanaRpcResponse<U>` (account/program/signature) are unwrapped automatically: `data` is the inner value and `slot` is lifted from `context.slot`. Raw notifications (slot/logs/root) pass through with `slot: undefined`. Pass `null` for the source to gate the subscription off — useful while inputs aren't yet known. The result then reports `status: 'disabled'`.

Optional `getAbortSignal: () => AbortSignal` is a factory invoked on every connection (initial subscribe + every `retry()`). Each connection gets a fresh signal that the underlying store composes with its per-connection controller via `AbortSignal.any`. The natural use is per-connection timeouts: `getAbortSignal: () => AbortSignal.timeout(30_000)` gives every connection its own 30-second clock that resets on retry. The factory is held in a ref synced to the latest render, so inline closures are fine — no `useCallback` needed.

The hook mirrors `useRequest`'s structure exactly: construct the lazy store via `useMemo`, fire `store.connect()` in a `useEffect`, tear down via `store.reset()` in cleanup. Same StrictMode-safe lifecycle, same vocabulary, same per-call signal API. SSR-safe — on the server the connect effect doesn't run, so the store stays `idle` and the hook reports `status: 'loading'`; first client render hydrates from the same paint and commits the connect.

The new `LiveQueryResult<T>`, `UnwrapRpcResponse<T>`, and `UseSubscriptionOptions` types are exported alongside the hook so plugin hooks built on top can declare their return shape against them.
