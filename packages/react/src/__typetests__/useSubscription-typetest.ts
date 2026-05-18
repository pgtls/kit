/* eslint-disable react-hooks/rules-of-hooks */

import { SolanaRpcResponse } from '@solana/rpc-types';
import { ReactiveStreamSource } from '@solana/subscribable';

import { LiveQueryResult, useSubscription } from '../useSubscription';

const accountSource = null as unknown as ReactiveStreamSource<SolanaRpcResponse<{ lamports: bigint }>>;
const slotSource = null as unknown as ReactiveStreamSource<{ slot: bigint }>;

// [DESCRIBE] useSubscription
{
    // Unwraps `SolanaRpcResponse<U>` envelopes so `data` is the inner value
    useSubscription(accountSource) satisfies LiveQueryResult<{ lamports: bigint }>;

    // Raw notifications pass through unchanged
    useSubscription(slotSource) satisfies LiveQueryResult<{ slot: bigint }>;

    // Source argument accepts null
    useSubscription<{ slot: bigint }>(null) satisfies LiveQueryResult<{ slot: bigint }>;

    // Options accept a `getAbortSignal` factory
    useSubscription(slotSource, { getAbortSignal: () => AbortSignal.timeout(30_000) });

    // Status is a discriminated string, not a generic string
    const { status } = useSubscription(slotSource);
    status satisfies 'disabled' | 'error' | 'loaded' | 'loading' | 'retrying';
    // @ts-expect-error - 'success' is the action-store vocabulary, not stream
    status satisfies 'success';
}
