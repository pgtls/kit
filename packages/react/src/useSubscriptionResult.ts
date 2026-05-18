import { Slot, SolanaRpcResponse } from '@solana/rpc-types';
import { ReactiveStreamStore } from '@solana/subscribable';
import { useMemo, useSyncExternalStore } from 'react';

import { LiveQueryResult, UnwrapRpcResponse } from './useSubscription';

/**
 * Duck-type the `SolanaRpcResponse<U>` envelope (`{ context: { slot }, value }`) and split it
 * into `{ data, slot }`. Raw notifications without the envelope pass through unchanged with
 * `slot: undefined`.
 *
 * @internal
 */
function splitRpcResponse<T>(notification: T | undefined): {
    data: UnwrapRpcResponse<T> | undefined;
    slot: Slot | undefined;
} {
    if (
        notification != null &&
        typeof notification === 'object' &&
        'context' in notification &&
        'value' in notification
    ) {
        const envelope = notification as SolanaRpcResponse<unknown>;
        return { data: envelope.value as UnwrapRpcResponse<T>, slot: envelope.context.slot };
    }
    return { data: notification as UnwrapRpcResponse<T> | undefined, slot: undefined };
}

/**
 * Subscribes to a {@link ReactiveStreamStore} and maps its
 * `idle | loading | loaded | error | retrying` lifecycle onto the {@link LiveQueryResult} shape
 * consumed by `useSubscription`. Runtime-detects `SolanaRpcResponse`-shaped notifications and
 * unwraps the envelope so `data` is the inner value and `slot` is lifted from `context.slot`.
 *
 * `idle` is ambiguous on its own: it covers both "no source — store is disabled" and "real
 * source, connect effect hasn't fired yet on the current render." The `disabled` flag
 * disambiguates: disabled → `status: 'disabled'`, enabled → `status: 'loading'` (the connect
 * is about to fire on commit; consumers see a single `loading` paint rather than briefly
 * flashing `disabled`).
 *
 * @param store - The store to subscribe to.
 * @param retry - A stable callback that re-opens the stream. Forwarded to the result so call
 *   sites have a single, hook-owned recovery affordance.
 * @param disabled - When `true`, the result reports `status: 'disabled'`. Used by
 *   `useSubscription` to signal the null-source case.
 *
 * @internal
 */
export function useSubscriptionResult<T>(
    store: ReactiveStreamStore<T>,
    retry: () => void,
    disabled: boolean,
): LiveQueryResult<UnwrapRpcResponse<T>> {
    const state = useSyncExternalStore(store.subscribe, store.getUnifiedState, store.getUnifiedState);
    return useMemo(() => {
        if (disabled) {
            return {
                data: undefined,
                error: undefined,
                isLoading: false,
                retry,
                slot: undefined,
                status: 'disabled',
            };
        }
        const { data, slot } = splitRpcResponse(state.data);
        switch (state.status) {
            case 'idle':
            case 'loading':
                return {
                    data: undefined,
                    error: undefined,
                    isLoading: true,
                    retry,
                    slot: undefined,
                    status: 'loading',
                };
            case 'loaded':
                return { data, error: undefined, isLoading: false, retry, slot, status: 'loaded' };
            case 'retrying':
                return { data, error: undefined, isLoading: false, retry, slot, status: 'retrying' };
            case 'error':
                return { data, error: state.error, isLoading: false, retry, slot, status: 'error' };
        }
    }, [state, retry, disabled]);
}
