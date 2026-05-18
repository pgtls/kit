import { Slot, SolanaRpcResponse } from '@solana/rpc-types';
import { ReactiveStreamSource } from '@solana/subscribable';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import { disabledStreamStore } from './staticStores';
import { useIsomorphicLayoutEffect } from './useIsomorphicLayoutEffect';
import { useSubscriptionResult } from './useSubscriptionResult';

/**
 * Unwraps `SolanaRpcResponse<U>` → `U` at the type level so subscriptions that emit slot-stamped
 * envelopes (`accountNotifications`, `programNotifications`, `signatureNotifications`, …)
 * surface the inner value as `data`. Non-envelope subscriptions (`slotNotifications`,
 * `logsNotifications`, `rootNotifications`, …) pass through unchanged.
 *
 * @typeParam T - The raw notification shape emitted by the source.
 */
export type UnwrapRpcResponse<T> = T extends SolanaRpcResponse<infer U> ? U : T;

/**
 * Reactive state for a subscription managed by {@link useSubscription} (and other stream-store
 * hooks built on top of it).
 *
 * @typeParam T - The unwrapped value type of the subscription notification.
 */
export type LiveQueryResult<T> = {
    /**
     * The latest value. `undefined` while loading or when disabled. On `error` and `retrying`
     * holds the last known value (if one ever arrived) so UIs can show stale data with an
     * overlay rather than flashing to blank.
     */
    data: T | undefined;
    /** Error from the subscription, or `undefined`. */
    error: unknown;
    /**
     * `true` only on the very first `loading` state — `false` during `retrying` (because `data`
     * still holds the stale value) and `false` when `disabled`. Use `status` directly when you
     * need to distinguish loading from retrying.
     */
    isLoading: boolean;
    /**
     * Re-open the stream. Stable reference. Safe to put in `onClick` handlers or effect deps —
     * typically wired up to a "Retry" button when `status === 'error'`. Calls
     * `store.connect()` under the hood, so it always (re)opens the stream regardless of current
     * status; the bridge transitions through `retrying` while preserving stale data.
     */
    retry: () => void;
    /**
     * The slot `data` was observed at. `undefined` while loading, disabled, on the server, or
     * when only an error has arrived. Populated when the subscription emits
     * `SolanaRpcResponse`-shaped notifications and lifted from `context.slot`; `undefined` for
     * subscriptions that emit raw values.
     */
    slot: Slot | undefined;
    /**
     * Lifecycle status as a discriminated string:
     * - `loading`: connection in progress, no notification has arrived.
     * - `loaded`: at least one notification has arrived.
     * - `error`: the subscription failed; `data` holds the last known value (if any).
     * - `retrying`: `retry()` was called after an error; `data` still holds the stale value
     *   while a fresh connection is being established.
     * - `disabled`: source was `null` — no subscription was opened.
     */
    status: 'disabled' | 'error' | 'loaded' | 'loading' | 'retrying';
};

/** Options accepted by {@link useSubscription}. */
export type UseSubscriptionOptions = {
    /**
     * Factory invoked on every connection (initial subscribe + every `retry()`). The returned
     * signal is attached to that connection via the underlying store's
     * `withSignal(signal).connect()`, so aborting it tears down that connection.
     *
     * The most common use is per-connection timeouts:
     * `getAbortSignal: () => AbortSignal.timeout(30_000)` gives every connection its own
     * 30-second clock that resets on `retry()`.
     *
     * Held in a ref synced to the latest render's closure — there is no need to memoize an inline
     * factory.
     */
    getAbortSignal?: () => AbortSignal;
};

/**
 * Subscribe to a stream-store source and surface the latest notification as reactive state. The
 * subscription opens on mount, re-opens whenever `source` changes identity, and tears down on
 * unmount.
 *
 * Accepts any {@link ReactiveStreamSource} — the `{ reactiveStore() }` duck-type satisfied by
 * `PendingRpcSubscriptionsRequest` (e.g. `client.rpcSubscriptions.accountNotifications(addr)`)
 * and any plugin-authored stream object that follows the same convention. Pass `null` to
 * disable; the result reports `status: 'disabled'`.
 *
 * Notifications shaped as `SolanaRpcResponse<U>` (account/program/signature notifications) are
 * unwrapped: `data` is the inner value `U` and `slot` is lifted from `context.slot`. Raw
 * notifications (slot/logs/root) pass through with `slot: undefined`.
 *
 * Memoize the source with `useMemo` keyed on whatever inputs it depends on; stable identity is
 * how the hook knows when to tear down and re-open.
 *
 * SSR-safe — on the server the connect effect doesn't run, so the store stays `idle` and the
 * hook reports `status: 'loading'`. The first client render hydrates from that same `loading`
 * paint, then commits the connect effect.
 *
 * @typeParam T - The raw notification type emitted by the source.
 *
 * @example
 * ```tsx
 * function SlotIndicator() {
 *     const client = useClientCapability<ClientWithRpcSubscriptions<SlotNotificationsApi>>({
 *         capability: 'rpcSubscriptions',
 *         hookName: 'useSlot',
 *         providerHint: 'Install `solanaRpcSubscriptions()` on the client.',
 *     });
 *     const source = useMemo(() => client.rpcSubscriptions.slotNotifications(), [client]);
 *     const { data, error, retry } = useSubscription(source, {
 *         getAbortSignal: () => AbortSignal.timeout(30_000),
 *     });
 *     if (error) return <button onClick={retry}>Reconnect</button>;
 *     return <p>{data ? `Slot ${data.slot}` : 'Connecting…'}</p>;
 * }
 * ```
 *
 * @see {@link LiveQueryResult}
 * @see {@link UseSubscriptionOptions}
 */
export function useSubscription<T>(
    source: ReactiveStreamSource<T> | null,
    options?: UseSubscriptionOptions,
): LiveQueryResult<UnwrapRpcResponse<T>> {
    // Ref-sync the per-connection factory so inline closures don't churn the memo below. Each
    // connection invokes the latest factory at connect time.
    const getAbortSignalRef = useRef(options?.getAbortSignal);
    useIsomorphicLayoutEffect(() => {
        getAbortSignalRef.current = options?.getAbortSignal;
    });

    // One store per `source`. Both creation paths return an `idle` store; the initial connect
    // lives in the effect below so the memo body stays pure (StrictMode's dev double-render, and
    // any future render-discard, won't open a subscription from a discarded render).
    const store = useMemo(() => {
        if (source == null) return disabledStreamStore<T>();
        return source.reactiveStore();
    }, [source]);

    // Initial connect on commit + teardown on store change / unmount. `disabledStreamStore`
    // returns a store whose `connect` and `reset` are no-ops, so this branch handles the null
    // source case without an explicit gate. `store.reset()` aborts the active connection via
    // the action store's internal controller — so under StrictMode's mount → cleanup → mount
    // sequence, the first connect is properly aborted before the second one fires.
    useEffect(() => {
        const signal = getAbortSignalRef.current?.();
        if (signal) store.withSignal(signal).connect();
        else store.connect();
        return () => store.reset();
    }, [store]);

    const retry = useCallback(() => {
        const signal = getAbortSignalRef.current?.();
        if (signal) store.withSignal(signal).connect();
        else store.connect();
    }, [store]);

    return useSubscriptionResult<T>(store, retry, source == null);
}
