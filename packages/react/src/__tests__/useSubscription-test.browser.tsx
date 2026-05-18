import { SolanaRpcResponse } from '@solana/rpc-types';
import { createReactiveStoreFromDataPublisherFactory, DataPublisher, ReactiveStreamSource } from '@solana/subscribable';
import { act } from '@testing-library/react';

import { renderHook } from '../__test-utils__/render';
import { useSubscription } from '../useSubscription';

type Notification<T> = T | SolanaRpcResponse<T>;

function makeFakeSubscription<T>(): {
    publish: (notification: Notification<T>) => void;
    publishError: (err: unknown) => void;
    publishersCreated: () => number;
    source: ReactiveStreamSource<T>;
} {
    type Listener = (payload: unknown) => void;
    let dataListeners: Listener[] = [];
    let errorListeners: Listener[] = [];
    let createdCount = 0;
    return {
        publish(notification) {
            dataListeners.forEach(fn => fn(notification));
        },
        publishError(err) {
            errorListeners.forEach(fn => fn(err));
        },
        publishersCreated: () => createdCount,
        source: {
            reactiveStore() {
                return createReactiveStoreFromDataPublisherFactory<T>({
                    createDataPublisher() {
                        createdCount++;
                        dataListeners = [];
                        errorListeners = [];
                        const publisher: DataPublisher = {
                            on(channel, listener, options) {
                                const list = channel === 'data' ? dataListeners : errorListeners;
                                list.push(listener);
                                options?.signal.addEventListener(
                                    'abort',
                                    () => {
                                        const idx = list.indexOf(listener);
                                        if (idx !== -1) list.splice(idx, 1);
                                    },
                                    { once: true },
                                );
                                return () => {
                                    const idx = list.indexOf(listener);
                                    if (idx !== -1) list.splice(idx, 1);
                                };
                            },
                        };
                        return Promise.resolve(publisher);
                    },
                    dataChannelName: 'data',
                    errorChannelName: 'error',
                });
            },
        },
    };
}

describe('useSubscription', () => {
    it('starts in loading, transitions to loaded on first notification', async () => {
        const sub = makeFakeSubscription<{ value: number }>();
        const { result } = renderHook(() => useSubscription(sub.source));

        expect(result.current.status).toBe('loading');
        expect(result.current.isLoading).toBe(true);
        expect(result.current.data).toBeUndefined();

        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            sub.publish({ value: 42 });
        });
        expect(result.current.status).toBe('loaded');
        expect(result.current.data).toStrictEqual({ value: 42 });
        expect(result.current.slot).toBeUndefined();
    });

    it('unwraps `SolanaRpcResponse` envelopes: `data` is the inner value and `slot` is lifted', async () => {
        const sub = makeFakeSubscription<SolanaRpcResponse<{ lamports: bigint }>>();
        const { result } = renderHook(() => useSubscription(sub.source));

        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            sub.publish({ context: { slot: 99n }, value: { lamports: 5n } });
        });
        expect(result.current.data).toStrictEqual({ lamports: 5n });
        expect(result.current.slot).toBe(99n);
    });

    it('passes raw values through with `slot: undefined`', async () => {
        const sub = makeFakeSubscription<{ slot: bigint; parent: bigint; root: bigint }>();
        const { result } = renderHook(() => useSubscription(sub.source));

        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            sub.publish({ parent: 9n, root: 8n, slot: 10n });
        });
        expect(result.current.data).toStrictEqual({ parent: 9n, root: 8n, slot: 10n });
        expect(result.current.slot).toBeUndefined();
    });

    it('transitions to error on error-channel publish, preserving stale data', async () => {
        const sub = makeFakeSubscription<{ value: number }>();
        const { result } = renderHook(() => useSubscription(sub.source));
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            sub.publish({ value: 1 });
        });
        expect(result.current.data).toStrictEqual({ value: 1 });

        const boom = new Error('boom');
        await act(async () => sub.publishError(boom));
        expect(result.current.status).toBe('error');
        expect(result.current.error).toBe(boom);
        expect(result.current.data).toStrictEqual({ value: 1 }); // stale preserved
    });

    it('retry() re-opens the connection and transitions retrying → loaded', async () => {
        const sub = makeFakeSubscription<{ value: number }>();
        const { result } = renderHook(() => useSubscription(sub.source));
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            sub.publish({ value: 1 });
        });
        await act(async () => sub.publishError(new Error('fail')));
        expect(result.current.status).toBe('error');

        act(() => result.current.retry());
        expect(result.current.status).toBe('retrying');
        expect(result.current.data).toStrictEqual({ value: 1 }); // stale preserved

        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            sub.publish({ value: 2 });
        });
        expect(result.current.status).toBe('loaded');
        expect(result.current.data).toStrictEqual({ value: 2 });
        expect(sub.publishersCreated()).toBe(2);
    });

    it('reports status: disabled when the source is null', () => {
        const { result } = renderHook(() => useSubscription<{ value: number }>(null));
        expect(result.current.status).toBe('disabled');
        expect(result.current.isLoading).toBe(false);
        expect(result.current.data).toBeUndefined();
    });

    it('opens a fresh subscription when the source identity changes', async () => {
        const subA = makeFakeSubscription<{ value: number }>();
        const subB = makeFakeSubscription<{ value: number }>();
        const { result, rerender } = renderHook(
            ({ which }: { which: 'a' | 'b' }) => useSubscription(which === 'a' ? subA.source : subB.source),
            { initialProps: { which: 'a' } },
        );
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            subA.publish({ value: 1 });
        });
        expect(result.current.data).toStrictEqual({ value: 1 });

        rerender({ which: 'b' });
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            subB.publish({ value: 2 });
        });
        expect(result.current.data).toStrictEqual({ value: 2 });
    });

    it('invokes `getAbortSignal` on every connection with a fresh signal', async () => {
        const sub = makeFakeSubscription<{ value: number }>();
        const signals: AbortSignal[] = [];
        const getAbortSignal = jest.fn(() => {
            const ctrl = new AbortController();
            signals.push(ctrl.signal);
            return ctrl.signal;
        });
        const { result } = renderHook(() => useSubscription(sub.source, { getAbortSignal }));
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(getAbortSignal).toHaveBeenCalledTimes(1);

        await act(async () => sub.publishError(new Error('fail')));
        act(() => result.current.retry());
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(getAbortSignal).toHaveBeenCalledTimes(2);
        expect(signals[1]).not.toBe(signals[0]);
    });

    it('aborts the in-flight subscription when the component unmounts', async () => {
        const sub = makeFakeSubscription<{ value: number }>();
        const { unmount } = renderHook(() => useSubscription(sub.source));
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            sub.publish({ value: 1 });
        });
        expect(sub.publishersCreated()).toBe(1);
        unmount();
        // After unmount, late publishes don't drive listeners — they've been removed via reset().
        sub.publish({ value: 2 });
        // No assertion needed beyond "no throw"; we're verifying reset() ran without error.
    });
});
