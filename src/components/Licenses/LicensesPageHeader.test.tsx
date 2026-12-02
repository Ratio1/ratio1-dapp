// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { License } from '@typedefs/blockchain';
import LicensesPageHeader from './LicensesPageHeader';

const clock = vi.hoisted(() => ({ epoch: 100, fetch: vi.fn() }));
vi.mock('@lib/config', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@lib/config')>()),
    getCurrentEpoch: () => clock.epoch,
    getNextEpochTimestamp: () => new Date(clock.epoch * 1000),
}));
vi.mock('@lib/contexts/authentication', () => ({ useAuthenticationContext: () => ({ authenticated: true }) }));
vi.mock('@lib/contexts/blockchain', () => ({
    useBlockchainContext: () => ({ fetchLicenses: clock.fetch, fetchR1Price: () => undefined }),
}));
vi.mock('@shared/Timer', () => ({
    Timer: ({ callback }: { callback: () => void }) => <button onClick={callback}>Advance test epoch</button>,
}));
vi.mock('wagmi', () => ({
    usePublicClient: () => ({ chain: { id: 1 } }),
    useWalletClient: () => ({ data: { account: { address: '0x123' } } }),
}));

afterEach(cleanup);

it('keeps a delayed prior-epoch result out of the header and lets a current batch enable claims', async () => {
    let complete!: (amount: bigint) => void;
    const old = new Promise<bigint>((resolve) => { complete = resolve; });
    const row = (rewards: Promise<bigint>, rewardsEpoch: number): License => ({
        isLinked: true, type: 'ND', rewards, rewardsEpoch, rewardsCheckedAt: Date.now(), licenseId: 1n,
        nodeAddress: '0x123', totalAssignedAmount: 100n, totalClaimedAmount: 0n, remainingAmount: 100n, lastClaimEpoch: 99n,
        r1PoaiRewards: 0n, usdcPoaiRewards: 0n, isBanned: false, claimableEpochs: 1n, assignTimestamp: 1n,
        lastClaimOracle: '0x456', alias: Promise.resolve('fixture'), isOnline: Promise.resolve(true),
        epochs: Promise.resolve([99]), epochsAvailabilities: Promise.resolve([0]),
        fromEpoch: Promise.resolve(99), toEpoch: Promise.resolve(99),
        packedAvailabilities: Promise.resolve('0x00'), ethSignatures: Promise.resolve([]),
    });
    const view = (license: License) => <LicensesPageHeader
        licenses={[license]} unlinkedNdCount={0} isClaimingAllRewardsPoA={false} isClaimingAllRewardsPoAI={false}
        onFilterChange={() => {}} onBulkLink={() => {}} setClaimingAllRewardsPoA={() => {}} setClaimingAllRewardsPoAI={() => {}}
    />;

    const screenView = render(view(row(old, 100)));
    const claim = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Claim rewards (PoA)' });
    const displayedAmount = () => screen.getAllByText('Claimable ($R1)', { exact: true })[0].nextElementSibling?.textContent;
    expect(claim().disabled).toBe(true);

    // Let the original promise complete after the timer renders the next epoch.
    clock.epoch = 101;
    fireEvent.click(screen.getByRole('button', { name: 'Advance test epoch' }));
    await act(async () => complete(10n ** 18n));
    expect(clock.fetch).toHaveBeenCalledOnce();
    expect(claim().disabled).toBe(true);
    expect(displayedAmount()).toBe('Syncing oracles');

    await act(async () => screenView.rerender(view(row(Promise.resolve(2n * 10n ** 18n), 101))));
    expect(claim().disabled).toBe(false);
    expect(displayedAmount()).toBe('2');
});
