// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { License } from 'typedefs/blockchain';
import { LicenseCardNode } from './LicenseCardNode';

vi.mock('@lib/config', () => ({ getR1ExplorerUrl: () => 'https://explorer.invalid' }));
vi.mock('@lib/utils', () => ({ getShortAddressOrHash: (value: string) => value }));
vi.mock('@lib/api/oracles', () => ({ getNodeInfo: vi.fn() }));
import { getNodeInfo } from '@lib/api/oracles';

afterEach(() => { cleanup(); vi.useRealTimers(); vi.mocked(getNodeInfo).mockReset(); });

const license = (alias: Promise<string>, online: Promise<boolean>): License => ({
    type: 'ND', isLinked: true, alias, isOnline: online, nodeAddress: '0x123', licenseId: 1n, isBanned: false,
    totalAssignedAmount: 10n, totalClaimedAmount: 10n, remainingAmount: 0n, lastClaimEpoch: 10n,
    claimableEpochs: 0n, assignTimestamp: 1n, lastClaimOracle: '0x456', usdcPoaiRewards: 0n, r1PoaiRewards: 0n,
    rewards: Promise.resolve(0n), epochs: Promise.resolve([9]), epochsAvailabilities: Promise.resolve([255]),
    fromEpoch: Promise.resolve(9), toEpoch: Promise.resolve(9), packedAvailabilities: Promise.resolve('0xff'),
    ethSignatures: Promise.resolve([]),
});
// React applies the card's state updates when each act() ends, so time advances one retry delay at a time.
const advance = async (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 5_000) await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
};
// One query cache per test, kept across rerenders the way the app keeps it across wallet refreshes.
const renderCard = (row: License, client = new QueryClient()) => {
    const view = (next: License) => (
        <QueryClientProvider client={client}><MemoryRouter><LicenseCardNode license={next} /></MemoryRouter></QueryClientProvider>
    );
    const el = render(view(row));
    return { ...el, client, rerender: (next: License) => el.rerender(view(next)) };
};
const unknown = () => license(Promise.resolve('missing_id'), Promise.resolve(false));
const offline = () => license(Promise.reject(new Error('offline')), Promise.reject(new Error('offline')));

it('observes each new wallet batch, shows unavailable on failure, and retries only with the next batch', async () => {
    const el = renderCard(license(Promise.resolve('first node'), Promise.resolve(false)));
    await screen.findByText('first node');
    el.rerender(offline());
    await screen.findByText('Node name unavailable');
    el.rerender(license(Promise.resolve('recovered'), Promise.resolve(true)));
    await screen.findByText('recovered');
    expect(getNodeInfo).not.toHaveBeenCalled();
});

it('polls a newly linked node that the oracles do not know yet until it has a name', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo)
        .mockResolvedValueOnce({ node_alias: 'missing_id', node_is_online: false })
        .mockResolvedValueOnce({ node_alias: 'new node', node_is_online: true });
    renderCard(unknown());
    await act(async () => {});
    await act(async () => {});
    expect(getNodeInfo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Node name unavailable')).toBeNull(); // Still waiting, not a final state.
    await advance(10_000); // One retry delay, then the query's batched notification reaches the card.
    expect(screen.getByText('new node')).toBeTruthy();
    expect(getNodeInfo).toHaveBeenCalledTimes(2);
    await advance(60_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(2); // Stops once the node is known.
});

it('gives up on an unknown node after a bounded number of attempts', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo).mockResolvedValue({ node_alias: 'missing_id', node_is_online: false });
    renderCard(unknown());
    await advance(60_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(8);
    expect(screen.getByText('Node name unavailable')).toBeTruthy();
});

it('keeps the attempt limit across wallet refreshes that still report the node as unknown', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo).mockResolvedValue({ node_alias: 'missing_id', node_is_online: false });
    const el = renderCard(unknown());
    await advance(60_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(8);
    el.rerender(unknown()); // The one-minute wallet refresh.
    await advance(60_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(8);
    expect(screen.getByText('Node name unavailable')).toBeTruthy();
});

it('does not retry the per-node request when it fails for a reason other than an unknown node', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo).mockRejectedValue(new Error('Request failed with status code 502'));
    renderCard(unknown());
    await advance(60_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Node name unavailable')).toBeTruthy();
});

it('stops polling an unknown node when the next wallet batch fails', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo).mockResolvedValue({ node_alias: 'missing_id', node_is_online: false });
    const el = renderCard(unknown());
    await act(async () => {});
    await act(async () => {});
    expect(getNodeInfo).toHaveBeenCalledTimes(1);
    el.rerender(offline());
    await act(async () => {}); // The failed batch renders long before the 5 s retry delay ends.
    await advance(60_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(1);
});

it('falls back to the wallet batch when a later per-node request fails', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo)
        .mockResolvedValueOnce({ node_alias: 'new node', node_is_online: true })
        .mockRejectedValue(new Error('Request failed with status code 502'));
    const el = renderCard(unknown());
    await advance(10_000);
    expect(screen.getByText('new node')).toBeTruthy();
    expect(el.container.querySelector('.bg-teal-500')).not.toBeNull();
    el.rerender(unknown()); // The next refresh refetches the node, which now fails.
    await advance(10_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Node name unavailable')).toBeTruthy();
    expect(el.container.querySelector('.bg-teal-500')).toBeNull();
});

it('stops polling once a newer wallet batch recognizes the node', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo).mockResolvedValue({ node_alias: 'missing_id', node_is_online: false });
    const el = renderCard(unknown());
    await act(async () => {});
    await act(async () => {});
    expect(getNodeInfo).toHaveBeenCalledTimes(1);
    el.rerender(license(Promise.resolve('known node'), Promise.resolve(true)));
    await advance(60_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(1);
    expect(screen.getByText('known node')).toBeTruthy();
});

it('keeps the attempts spent before an outage', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo).mockResolvedValue({ node_alias: 'missing_id', node_is_online: false });
    const el = renderCard(unknown());
    await advance(10_000);
    el.rerender(offline());
    await advance(5_000);
    el.rerender(unknown());
    await advance(120_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(8);
});

it('resumes polling when a card that left the page during a retry delay comes back', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo)
        .mockResolvedValueOnce({ node_alias: 'missing_id', node_is_online: false })
        .mockResolvedValueOnce({ node_alias: 'new node', node_is_online: true });
    const first = renderCard(unknown());
    await act(async () => {});
    await act(async () => {});
    expect(getNodeInfo).toHaveBeenCalledTimes(1);
    first.unmount(); // Pagination or a filter hides the card.
    renderCard(unknown(), first.client);
    await advance(10_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(2);
    expect(screen.getByText('new node')).toBeTruthy();
});

it('shows the batch status rather than an earlier probe while a newer probe is pending', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo)
        .mockResolvedValueOnce({ node_alias: 'new node', node_is_online: true })
        .mockReturnValue(new Promise(() => {}));
    const el = renderCard(unknown());
    await advance(10_000);
    expect(el.container.querySelector('.bg-teal-500')).not.toBeNull();
    el.rerender(unknown());
    await advance(5_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(2);
    expect(el.container.querySelector('.bg-teal-500')).toBeNull();
});
