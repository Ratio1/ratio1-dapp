// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Dashboard from './Dashboard';
import RelinkNodes from './RelinkNodes';
import type { License } from '@typedefs/blockchain';

const fixture = vi.hoisted(() => ({ licenses: [] as License[], fetch: vi.fn(), client: { chain: { id: 1 } }, epoch: 100, authenticated: true,
    licensesEpoch: 100 as number | undefined, isLoadingLicenses: false, address: '0x123' as string | undefined }));
vi.mock('wagmi', () => ({ usePublicClient: () => fixture.client, useAccount: () => ({ address: fixture.address }),
    useWalletClient: () => ({ data: { account: { address: '0x123' } } }) }));
vi.mock('@lib/config', async (original) => ({ ...(await original<typeof import('@lib/config')>()), getCurrentEpoch: () => fixture.epoch }));
vi.mock('@lib/contexts/authentication', () => ({ useAuthenticationContext: () => ({ authenticated: fixture.authenticated }) }));
vi.mock('@lib/contexts/blockchain', () => ({ useBlockchainContext: () => ({ licenses: fixture.licenses, licensesEpoch: fixture.licensesEpoch,
    isLoadingLicenses: fixture.isLoadingLicenses, fetchLicenses: fixture.fetch,
    r1Balance: 0n, fetchPriceTiers: vi.fn(), fetchR1Balance: vi.fn(), priceTiers: [] }) }));
vi.mock('@components/Tiers', () => ({ default: () => null }));
vi.mock('connectkit', () => ({ ConnectKitButton: () => null }));
vi.mock('@lib/useNodeKeyRotations', async () => {
    const { useMemo } = await import('react');
    return { default: (licenses: License[]) => useMemo(() => licenses.map((license) => ({ license,
        newNodeAddress: '0x' + (license.licenseId + 10n).toString().padStart(40, '0') })), [licenses]) };
});
const row = (id: bigint, rewards: Promise<bigint | undefined>): License => ({
    type: 'ND', licenseId: id, isLinked: true, nodeAddress: '0x' + id.toString().padStart(40, '0'), lastClaimEpoch: 100n,
    rewards, rewardsEpoch: 100, r1PoaiRewards: 0n, usdcPoaiRewards: 0n,
} as License);
afterEach(() => { cleanup(); vi.useRealTimers(); fixture.fetch.mockReset(); Object.assign(fixture, { authenticated: true, licensesEpoch: 100, isLoadingLicenses: false, address: '0x123' }); });

it('retries a rejected dashboard batch through a failed refresh and displays the recovered current epoch', async () => {
    vi.useFakeTimers();
    fixture.licenses = [row(1n, Promise.reject(new Error('offline')))];
    fixture.fetch.mockResolvedValue([]).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('temporary error'));
    const element = () => <MemoryRouter><Dashboard /></MemoryRouter>;
    const page = render(element());
    await act(async () => {});
    expect(screen.getByText('Unavailable')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(fixture.fetch).toHaveBeenCalledTimes(3);
    fixture.licenses = [row(1n, Promise.resolve(12n * 10n ** 18n))];
    page.rerender(element());
    await act(async () => {});
    expect(screen.getByText('12')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fixture.fetch).toHaveBeenCalledTimes(3);
});

it('shows zero claimable rewards instead of syncing oracles when no wallet is signed in', async () => {
    fixture.authenticated = false;
    fixture.licenses = [];
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    await act(async () => {});
    expect(screen.queryByText('Syncing oracles')).toBeNull();
    expect(screen.getByText('Claimable $R1').parentElement?.textContent).toContain('0');
    expect(fixture.fetch).not.toHaveBeenCalled();
});

it('shows loading rather than syncing oracles while the wallet licenses are being read', async () => {
    fixture.licenses = [];
    fixture.licensesEpoch = undefined;
    fixture.isLoadingLicenses = true;
    fixture.fetch.mockReturnValue(new Promise(() => {}));
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    await act(async () => {});
    expect(screen.queryByText('Syncing oracles')).toBeNull();
    expect(screen.getByText('...')).toBeTruthy();
});

it('shows zero claimable rewards for a restored session whose wallet is not connected', async () => {
    fixture.address = undefined; // The stored sign-in is valid, but the wallet has not reconnected.
    fixture.licenses = [];
    fixture.licensesEpoch = undefined;
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    await act(async () => {});
    expect(screen.queryByText('Syncing oracles')).toBeNull();
    expect(screen.getByText('Claimable $R1').parentElement?.textContent).toContain('0');
});

it('shows loading until its own chain read for the epoch completes, whatever the shared loading flag says', async () => {
    fixture.licenses = [];
    fixture.licensesEpoch = 99; // A snapshot from the previous epoch; another caller's silent refresh leaves the flag off.
    fixture.fetch.mockReturnValue(new Promise(() => {}));
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    await act(async () => {});
    expect(screen.queryByText('Syncing oracles')).toBeNull();
    expect(screen.getByText('...')).toBeTruthy();
});

it('shows unavailable and retries when the chain read completes without licenses for the epoch', async () => {
    vi.useFakeTimers();
    fixture.licenses = [];
    fixture.licensesEpoch = undefined;
    fixture.fetch.mockResolvedValue([]); // fetchLicenses reports a failed chain read only through a toast.
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    await act(async () => {});
    expect(screen.queryByText('Syncing oracles')).toBeNull();
    expect(screen.getByText('Unavailable')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
});

it('settles relink rows separately and permits selection of the confirmed healthy license', async () => {
    fixture.licenses = [row(1n, Promise.resolve(0n)), row(2n, Promise.reject(new Error('bad row')))];
    render(<MemoryRouter><RelinkNodes /></MemoryRouter>);
    await act(async () => {});
    expect(screen.getByText(/Rewards unavailable/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Relink 2 licenses' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('New node address for ND #2'), { target: { value: '' } });
    expect((screen.getByRole('button', { name: 'Relink 1 license' }) as HTMLButtonElement).disabled).toBe(false);
});
