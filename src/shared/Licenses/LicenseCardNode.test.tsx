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
const view = (row: License) => (
    <QueryClientProvider client={new QueryClient()}><MemoryRouter><LicenseCardNode license={row} /></MemoryRouter></QueryClientProvider>
);

it('observes each new wallet batch, shows unavailable on failure, and retries only with the next batch', async () => {
    const el = render(view(license(Promise.resolve('first node'), Promise.resolve(false))));
    await screen.findByText('first node');
    el.rerender(view(license(Promise.reject(new Error('offline')), Promise.reject(new Error('offline')))));
    await screen.findByText('Node name unavailable');
    el.rerender(view(license(Promise.resolve('recovered'), Promise.resolve(true))));
    await screen.findByText('recovered');
    expect(getNodeInfo).not.toHaveBeenCalled();
});

it('polls a newly linked node that the oracles do not know yet until it has a name', async () => {
    vi.useFakeTimers();
    vi.mocked(getNodeInfo)
        .mockResolvedValueOnce({ node_alias: 'missing_id', node_is_online: false })
        .mockResolvedValueOnce({ node_alias: 'new node', node_is_online: true });
    render(view(license(Promise.resolve('missing_id'), Promise.resolve(false))));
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
    render(view(license(Promise.resolve('missing_id'), Promise.resolve(false))));
    await advance(60_000);
    expect(getNodeInfo).toHaveBeenCalledTimes(8);
    expect(screen.getByText('Node name unavailable')).toBeTruthy();
});
