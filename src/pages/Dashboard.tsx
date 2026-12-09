import Tiers from '@components/Tiers';
import { Button } from '@heroui/button';
import { environment, getCurrentEpoch, getDevAddress, getNextEpochTimestamp, isUsingDevAddress } from '@lib/config';
import { AuthenticationContextType, useAuthenticationContext } from '@lib/contexts/authentication';
import { BlockchainContextType, useBlockchainContext } from '@lib/contexts/blockchain';
import { routePath } from '@lib/routes/route-paths';
import useAwait from '@lib/useAwait';
import { useRewardsRetry } from '@lib/useRewardsRetry';
import { fBI, getVerificationTypeLabel } from '@lib/utils';
import { BigCard } from '@shared/BigCard';
import SyncingOraclesTag from '@shared/SyncingOraclesTag';
import { ApplicationStatus } from '@typedefs/profile';
import { formatDistanceToNow } from 'date-fns';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RiArrowRightUpLine, RiErrorWarningLine, RiTimeLine } from 'react-icons/ri';
import { Link } from 'react-router-dom';
import { formatUnits } from 'viem';
import { useAccount, usePublicClient } from 'wagmi';

function Dashboard() {
    const {
        licenses,
        licensesEpoch,
        isLoadingLicenses,
        fetchLicenses,
        r1Balance,
        fetchR1Balance,
        currentPriceTier,
        priceTiers,
        isLoadingPriceTiers,
        fetchPriceTiers,
        onBuyDrawerOpen,
    } = useBlockchainContext() as BlockchainContextType;

    const { account, authenticated } = useAuthenticationContext() as AuthenticationContextType;

    const { address } = isUsingDevAddress ? getDevAddress() : useAccount();
    const publicClient = usePublicClient();

    const [epoch, setEpoch] = useState(getCurrentEpoch);
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout>;
        const updateEpoch = () => {
            clearTimeout(timer);
            const nextBoundary = getNextEpochTimestamp().getTime();
            setEpoch(getCurrentEpoch()); // A wake after multiple boundaries reads the current epoch directly.
            timer = setTimeout(updateEpoch, Math.max(1, nextBoundary - Date.now()));
        };
        const onVisible = () => {
            if (document.visibilityState === 'visible') updateEpoch();
        };
        updateEpoch();
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', updateEpoch);
        return () => {
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', updateEpoch);
        };
    }, []);

    const scope = authenticated && address && publicClient ? JSON.stringify([address.toLowerCase(), publicClient.chain?.id, epoch]) : undefined;
    const fetchCurrentLicenses = useRef(fetchLicenses);
    useEffect(() => { fetchCurrentLicenses.current = fetchLicenses; }, [fetchLicenses]);
    const inFlight = useRef<{ scope: string; promise: Promise<unknown> }>();
    // The shared loading flag also follows other callers' silent refreshes, so the dashboard tracks its own read.
    const [readScope, setReadScope] = useState<string>();
    const refreshRewards = useCallback(async () => {
        // A retry scheduled before rollover must leave the new epoch to its own refresh.
        if (!scope || getCurrentEpoch() !== epoch) return;
        if (inFlight.current?.scope === scope) return inFlight.current.promise;

        const promise = fetchCurrentLicenses.current();
        inFlight.current = { scope, promise }; // Share a chain refresh for the same wallet, chain and epoch.
        try {
            await promise;
        } finally {
            if (inFlight.current?.promise === promise) inFlight.current = undefined;
            setReadScope(scope);
        }
    }, [epoch, scope]);

    const rewardsPoAPromise = useMemo(() =>
        Promise.all(licenses.filter((license) => license.isLinked).map((license) => license.rewards)).then((amounts) =>
            amounts.some((amount) => amount === undefined) ? undefined : amounts.reduce<bigint>((sum, amount) => sum + (amount ?? 0n), 0n)),
        [licenses],
    );
    const [observed, awaitingRewards, observedError] = useAwait(rewardsPoAPromise);
    // A previous wallet or epoch must never contribute an amount, including an empty pre-load list.
    const currentBatch = Boolean(scope && licensesEpoch === epoch &&
        licenses.every((license) => !license.isLinked || license.rewardsEpoch === epoch));
    // Until the chain read for this wallet and epoch completes, the amount is loading, not waiting for oracles.
    const isLoadingRewardsPoA = currentBatch ? awaitingRewards : Boolean(scope && (isLoadingLicenses || readScope !== scope));
    const rewardsPoA = currentBatch ? observed : undefined;
    // A completed read that left no licenses for this epoch failed; fetchLicenses reports that only with a toast.
    const isRewardsUnavailable = currentBatch ? Boolean(observedError) : Boolean(scope && !isLoadingRewardsPoA);
    useRewardsRetry(Boolean(scope && !isLoadingRewardsPoA && rewardsPoA === undefined), scope ?? '', refreshRewards);

    // Proof of AI
    const rewardsPoAI = useMemo(
        () => licenses.filter((license) => license.type === 'ND').reduce((acc, license) => acc + license.r1PoaiRewards, 0n),
        [licenses],
    );

    // Init
    useEffect(() => {
        fetchPriceTiers();
        fetchR1Balance();
    }, []);

    useEffect(() => {
        // Load on connection and each actual epoch change. The existing retry handles incomplete rewards.
        void refreshRewards().catch((error: unknown) => console.error('[Rewards] Refresh failed', error));
    }, [refreshRewards]);

    const isBuyingDisabled = (): boolean =>
        !authenticated ||
        isLoadingPriceTiers ||
        !account ||
        (account.kycStatus !== ApplicationStatus.Approved && environment === 'mainnet');

    const verificationType = getVerificationTypeLabel(account?.applicantType);

    const getKycNotCompletedAlert = () => (
        <>
            {!!authenticated && (
                <div className="row justify-between gap-2 rounded-lg bg-red-100 px-4 py-3 text-sm text-red-700">
                    <div className="row gap-1.5">
                        <RiErrorWarningLine className="hidden text-[20px] lg:block" />

                        <div className="md:font-medium">Buying licenses is available after completing {verificationType}.</div>
                    </div>

                    <div className="flex">
                        <Button
                            className="bg-red-600"
                            color="danger"
                            size="sm"
                            variant="solid"
                            as={Link}
                            to={routePath.profile}
                        >
                            <div className="text-sm">Go to {verificationType}</div>
                        </Button>
                    </div>
                </div>
            )}
        </>
    );

    return (
        <>
            <div className="flex w-full flex-col gap-4">
                <div className="grid grid-cols-2 gap-4 larger:grid-cols-3">
                    <BigCard>
                        <div className="col h-full justify-between gap-1.5">
                            <div className="text-base font-semibold leading-6 lg:text-lg">Claimable $R1</div>

                            <div className="row gap-2.5">
                                <div className="text-xl font-semibold leading-6 text-primary">
                                    {!scope ? (
                                        // Without a signed-in, connected wallet there are no licenses to read, so the balance is zero.
                                        0
                                    ) : isLoadingRewardsPoA ? (
                                        <div>...</div>
                                    ) : isRewardsUnavailable ? (
                                        <span>Unavailable</span>
                                    ) : rewardsPoA === undefined ? (
                                        <SyncingOraclesTag />
                                    ) : (
                                        parseFloat(Number(formatUnits((rewardsPoA ?? 0n) + (rewardsPoAI ?? 0n), 18)).toFixed(2))
                                    )}
                                </div>
                            </div>
                        </div>
                    </BigCard>

                    <BigCard>
                        <div className="col h-full justify-between gap-1.5">
                            <div className="text-base font-semibold leading-6 lg:text-lg">$R1 Balance</div>

                            <div className="min-h-[28px]">
                                <div className="text-xl font-semibold leading-6 text-primary">
                                    {r1Balance < 1000000000000000000000n
                                        ? parseFloat(Number(formatUnits(r1Balance ?? 0n, 18)).toFixed(2))
                                        : fBI(r1Balance, 18)}
                                </div>
                            </div>
                        </div>
                    </BigCard>

                    <BigCard>
                        <div className="col h-full justify-between gap-1.5">
                            <div className="text-base font-semibold leading-6 lg:text-lg">Current Epoch</div>

                            <div className="row gap-2.5">
                                <div className="text-xl font-semibold leading-6">{epoch}</div>

                                <div className="web-only-block rounded-md bg-orange-100 px-2 py-1 text-sm font-medium tracking-wider text-orange-600">
                                    <div className="row gap-1">
                                        <div className="text-[18px]">
                                            <RiTimeLine />
                                        </div>
                                        <div>{formatDistanceToNow(getNextEpochTimestamp())}</div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </BigCard>
                </div>

                <BigCard fullWidth>
                    <div className="row justify-between gap-3">
                        <div className="text-xl font-semibold lg:text-[22px]">Licenses & Tiers</div>

                        <Button color="primary" onPress={onBuyDrawerOpen} isDisabled={isBuyingDisabled()}>
                            <div className="row gap-1.5">
                                <div className="text-sm font-medium lg:text-base">Buy License</div>
                                <RiArrowRightUpLine className="text-[18px]" />
                            </div>
                        </Button>
                    </div>

                    {!!account && !isLoadingPriceTiers && isBuyingDisabled() && <>{getKycNotCompletedAlert()}</>}

                    <div className="col gap-4 rounded-2xl border border-[#e3e4e8] bg-light p-5">
                        <Tiers currentStage={currentPriceTier} stages={priceTiers} />
                    </div>
                </BigCard>
            </div>
        </>
    );
}

export default Dashboard;
