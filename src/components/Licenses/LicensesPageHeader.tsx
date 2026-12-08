import { MNDContractAbi } from '@blockchain/MNDContract';
import { NDContractAbi } from '@blockchain/NDContract';
import { PoAIContractAbi } from '@blockchain/PoAIContract';
import { Button } from '@heroui/button';
import { useDisclosure } from '@heroui/modal';
import { getContractErrorMessage, simulateAndWriteContract } from '@lib/blockchain/contract-write';
import { config, environment, getCurrentEpoch, getNextEpochTimestamp } from '@lib/config';
import { AuthenticationContextType, useAuthenticationContext } from '@lib/contexts/authentication';
import { BlockchainContextType, useBlockchainContext } from '@lib/contexts/blockchain';
import useAwait from '@lib/useAwait';
import { useRewardsRetry } from '@lib/useRewardsRetry';
import { fBI, fN, getValueWithLabel } from '@lib/utils';
import { BorderedCard } from '@shared/cards/BorderedCard';
import CustomTabs from '@shared/CustomTabs';
import { DualTxsModal } from '@shared/DualTxsModal';
import { SmallTag } from '@shared/SmallTag';
import { Timer } from '@shared/Timer';
import { ApplicationStatus } from '@typedefs/profile';
import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { RiArrowRightUpLine, RiLink, RiLinkUnlink, RiTimeLine } from 'react-icons/ri';
import { ComputeParam, License } from 'typedefs/blockchain';
import { formatUnits } from 'viem';
import { usePublicClient, useWalletClient } from 'wagmi';

const ND_POA_CLAIM_MAX_NODES_PER_TX = 100;
const ND_POA_CLAIM_MAX_EPOCH_NODE_UNITS = 5_000;
const POAI_CLAIM_MAX_NODES_PER_TX = 25;

const chunkArray = <T,>(items: T[], chunkSize: number): T[][] => {
    if (chunkSize <= 0) {
        return [items];
    }

    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += chunkSize) {
        chunks.push(items.slice(i, i + chunkSize));
    }

    return chunks;
};

type ClaimTxParam = {
    computeParam: ComputeParam;
    eth_signatures: `0x${string}`[];
};

const getClaimEpochs = ({ computeParam }: ClaimTxParam): number => Number(computeParam.toEpoch - computeParam.fromEpoch + 1n);

const chunkNdClaimTxParams = (items: ClaimTxParam[]): ClaimTxParam[][] => {
    const chunks: ClaimTxParam[][] = [];
    let current: ClaimTxParam[] = [];
    let currentEpochNodeUnits = 0;

    for (const item of items) {
        const itemEpochs = getClaimEpochs(item);
        const shouldStartNewChunk =
            current.length > 0 &&
            (current.length >= ND_POA_CLAIM_MAX_NODES_PER_TX ||
                currentEpochNodeUnits + itemEpochs > ND_POA_CLAIM_MAX_EPOCH_NODE_UNITS);

        if (shouldStartNewChunk) {
            chunks.push(current);
            current = [];
            currentEpochNodeUnits = 0;
        }

        current.push(item);
        currentEpochNodeUnits += itemEpochs;
    }

    if (current.length) {
        chunks.push(current);
    }

    return chunks;
};

function LicensesPageHeader({
    onFilterChange,
    onBulkLink,
    licenses,
    unlinkedNdCount,
    isClaimingAllRewardsPoA,
    setClaimingAllRewardsPoA,
    isClaimingAllRewardsPoAI,
    setClaimingAllRewardsPoAI,
}: {
    onFilterChange: (key: 'all' | 'linked' | 'unlinked') => void;
    onBulkLink: () => void;
    licenses: Array<License>;
    unlinkedNdCount: number;
    isClaimingAllRewardsPoA: boolean;
    setClaimingAllRewardsPoA: React.Dispatch<React.SetStateAction<boolean>>;
    isClaimingAllRewardsPoAI: boolean;
    setClaimingAllRewardsPoAI: React.Dispatch<React.SetStateAction<boolean>>;
}) {
    const {
        watchTx,
        fetchLicenses,
        r1Price,
        fetchR1Price,
        fetchPriceTiers,
        isLoadingPriceTiers,
        isLoadingLicenses,
        onBuyDrawerOpen,
    } = useBlockchainContext() as BlockchainContextType;
    const { authenticated, account } = useAuthenticationContext() as AuthenticationContextType;

    const [r1PriceUsd, setR1PriceUsd] = useState<number>();
    const [timestamp, setTimestamp] = useState<Date>(getNextEpochTimestamp());

    const { isOpen, onOpen, onClose, onOpenChange } = useDisclosure();

    const publicClient = usePublicClient();
    const { data: walletClient } = useWalletClient();

    // Proof of Availability
    const rewardsPoAPromise: Promise<bigint | undefined> = useMemo(
        () =>
            Promise.all(licenses.filter((license) => license.isLinked).map((license) => license.rewards)).then(
                (rewardsArray) => {
                    const isError = rewardsArray.some((amount) => amount === undefined);

                    if (isError) {
                        return undefined;
                    } else {
                        return rewardsArray.reduce((acc, val) => (acc as bigint) + (val ?? 0n), 0n);
                    }
                },
            ),
        [licenses],
    );
    const [observedPoA, isLoadingRewardsPoA, observedPoAError] = useAwait(rewardsPoAPromise);
    const epoch = getCurrentEpoch();
    const walletScope = JSON.stringify([walletClient?.account.address, publicClient?.chain?.id]);
    const activeWalletScope = useRef(walletScope);
    useEffect(() => { activeWalletScope.current = walletScope; }, [walletScope]);
    // A timer render can occur while the current wallet still holds the previous batch's promises.
    const isCurrentBatch = licenses.every((license) => !license.isLinked || license.rewardsEpoch === epoch);
    const rewardsPoA = isCurrentBatch ? observedPoA : undefined;
    const rewardsPoAError = isCurrentBatch ? observedPoAError : undefined;
    useRewardsRetry(Boolean(authenticated && walletClient?.account.address && !isLoadingRewardsPoA && rewardsPoA === undefined),
        walletScope, fetchLicenses);

    // Cache only a display total, scoped to the wallet, chain, epoch and the chain state which produced it.
    const lastGoodScope = JSON.stringify([
        walletScope, epoch,
        licenses.map((license) => [
            license.type, String(license.licenseId), license.nodeAddress, String(license.lastClaimEpoch),
            String(license.totalClaimedAmount), String(license.totalAssignedAmount),
            ...(license.type === 'ND' ? [] : [String(license.firstMiningEpoch), String(license.awbBalance)]),
        ]),
    ]);
    const [lastGoodPoA, setLastGoodPoA] = useState<{ scope: string; amount: bigint; at: Date }>();
    useEffect(() => {
        if (!walletClient?.account.address || isLoadingRewardsPoA || rewardsPoA === undefined || rewardsPoAError) return;
        const times = licenses.filter((license) => license.isLinked).map((license) => license.rewardsCheckedAt ?? 0);
        // Local UI state changes can re-use the original promises. Keep the original observation time.
        if (times.length && times.every((at) => at > 0)) {
            setLastGoodPoA({ scope: lastGoodScope, amount: rewardsPoA, at: new Date(Math.min(...times)) });
        }
    }, [lastGoodScope, walletClient?.account.address, licenses, rewardsPoA, rewardsPoAError, isLoadingRewardsPoA]);
    const previousPoA = lastGoodPoA?.scope === lastGoodScope ? lastGoodPoA : undefined;

    const releasedAmountPoA = useMemo(
        () => licenses.reduce((acc, license) => acc + license.totalClaimedAmount, 0n),
        [licenses],
    );
    const awbAmountPoA = useMemo(
        () => licenses.reduce((acc, license) => acc + (license.type === 'ND' ? 0n : license.awbBalance), 0n),
        [licenses],
    );
    const earnedAmountPoA = useMemo(
        // Actual amount claimed in wallet
        () => (releasedAmountPoA > awbAmountPoA ? releasedAmountPoA - awbAmountPoA : 0n),
        [releasedAmountPoA, awbAmountPoA],
    );
    const futureClaimableR1AmountPoA: bigint = useMemo(
        () => licenses.reduce((acc, license) => acc + license.remainingAmount, 0n),
        [licenses],
    );
    const hasMndOrGndLicense = useMemo(
        () => licenses.some((license) => license.type === 'MND' || license.type === 'GND'),
        [licenses],
    );

    const futureClaimableUsdPoA: number = useMemo(() => {
        if (!r1PriceUsd) return 0;
        return Number(formatUnits(futureClaimableR1AmountPoA, 18)) * r1PriceUsd;
    }, [futureClaimableR1AmountPoA, r1PriceUsd]);

    // Proof of AI
    const rewardsPoAI = useMemo(
        () => licenses.filter((license) => license.type === 'ND').reduce((acc, license) => acc + license.r1PoaiRewards, 0n),
        [licenses],
    );

    // Init
    useEffect(() => {
        fetchR1Price();
    }, []);

    useEffect(() => {
        if (r1Price) {
            const divisor = 10n ** BigInt(18);
            const scale = 1000000n;
            setR1PriceUsd(Number((r1Price * scale) / divisor) / Number(scale));
        }
    }, [r1Price]);

    const claimAllRewardsPoA = async () => {
        if (!walletClient || !publicClient) {
            toast.error('Unexpected error, please try again.');
            return;
        }

        if (!isCurrentBatch || getCurrentEpoch() !== epoch) return;
        try {
            setClaimingAllRewardsPoA(true);

            const [txParamsND, txParamsMND, txParamsGND] = await Promise.all([
                getClaimTxParams('ND'),
                getClaimTxParams('MND'),
                getClaimTxParams('GND'),
            ]);
            // A wallet switch or epoch rollover during proof resolution invalidates this submission.
            if (getCurrentEpoch() !== epoch || activeWalletScope.current !== walletScope) return;
            const txParamsMndAndGnd = [...txParamsMND, ...txParamsGND];

            if (!txParamsND.length && !txParamsMndAndGnd.length) {
                toast.error('No rewards to claim at the moment.');
                return;
            }

            if (txParamsND.length && txParamsMndAndGnd.length) {
                onOpen();
            }

            const claimND = async () => {
                if (txParamsND.length) {
                    const txParamsChunks = chunkNdClaimTxParams(txParamsND);
                    const txHashesND = await Promise.all(
                        txParamsChunks.map((chunk) =>
                            simulateAndWriteContract({
                                publicClient,
                                walletClient,
                                parameters: {
                                    address: config.ndContractAddress,
                                    abi: NDContractAbi,
                                    functionName: 'claimRewards',
                                    args: [
                                        [...chunk.map(({ computeParam }) => computeParam)],
                                        [...chunk.map(({ eth_signatures }) => eth_signatures)],
                                    ],
                                },
                            }),
                        ),
                    );

                    await Promise.all(txHashesND.map((txHashND) => watchTx(txHashND, publicClient)));
                }
            };

            const claimMND = async () => {
                if (txParamsMndAndGnd.length) {
                    const txHashMND = await simulateAndWriteContract({
                        publicClient,
                        walletClient,
                        parameters: {
                            address: config.mndContractAddress,
                            abi: MNDContractAbi,
                            functionName: 'claimRewards',
                            args: [
                                [...txParamsMndAndGnd.map(({ computeParam }) => computeParam)],
                                [...txParamsMndAndGnd.map(({ eth_signatures }) => eth_signatures)],
                            ],
                        },
                    });

                    await watchTx(txHashMND, publicClient);
                }
            };

            await Promise.all([claimND(), claimMND()]);
        } catch (err: any) {
            console.error(err.message);
            toast.error(getContractErrorMessage(err, 'Could not claim all PoA rewards. Please try again.'));
        } finally {
            onClose();
            setClaimingAllRewardsPoA(false);
            // Using a timeout here to make sure fetchLicenses returns the updated smart contract data
            setTimeout(() => {
                fetchLicenses();
            }, 250);
        }
    };

    const claimAllRewardsPoAI = async () => {
        if (!walletClient || !publicClient) {
            toast.error('Unexpected error, please try again.');
            return;
        }

        try {
            setClaimingAllRewardsPoAI(true);

            const licensesWithPoaiRewards = licenses.filter((license) => license.type === 'ND' && license.r1PoaiRewards > 0n);
            if (licensesWithPoaiRewards.length === 0) {
                toast.error('No rewards to claim at the moment.');
                return;
            }

            const nodeAddressChunks = chunkArray(
                licensesWithPoaiRewards.map((license) => license.nodeAddress),
                POAI_CLAIM_MAX_NODES_PER_TX,
            );
            const txHashes = await Promise.all(
                nodeAddressChunks.map((nodeAddresses) =>
                    simulateAndWriteContract({
                        publicClient,
                        walletClient,
                        parameters: {
                            address: config.poaiManagerContractAddress,
                            abi: PoAIContractAbi,
                            functionName: 'claimRewardsForNodes',
                            args: [nodeAddresses],
                        },
                    }),
                ),
            );
            await Promise.all(txHashes.map((txHash) => watchTx(txHash, publicClient)));
        } catch (err: any) {
            console.error(err.message);
            toast.error(getContractErrorMessage(err, 'Could not claim all PoAI rewards. Please try again.'));
        } finally {
            onClose();
            setClaimingAllRewardsPoAI(false);
            // Using a timeout here to make sure fetchLicenses returns the updated smart contract data
            setTimeout(() => {
                fetchLicenses();
            }, 250);
        }
    };

    const buyLicense = async () => {
        await fetchPriceTiers();
        onBuyDrawerOpen();
    };

    const getClaimTxParams = async (
        type: License['type'],
    ): Promise<
        {
            computeParam: ComputeParam;
            eth_signatures: `0x${string}`[];
        }[]
    > =>
        await Promise.all(
            licenses
                .filter((license) => license.type === type)
                .map(async (license) => {
                    if (!license.isLinked || !(await license.rewards)) {
                        return;
                    }
                    const [fromEpoch, toEpoch, packedAvailabilities, eth_signatures] = await Promise.all([
                        license.fromEpoch,
                        license.toEpoch,
                        license.packedAvailabilities,
                        license.ethSignatures,
                    ]);
                    const computeParam = {
                        licenseId: license.licenseId,
                        nodeAddress: license.nodeAddress,
                        fromEpoch: BigInt(fromEpoch),
                        toEpoch: BigInt(toEpoch),
                        packedAvailabilities,
                    };
                    return { computeParam, eth_signatures };
                }),
        ).then((a) => a.filter((x): x is { computeParam: ComputeParam; eth_signatures: `0x${string}`[] } => !!x));

    const isBuyingDisabled = (): boolean =>
        !authenticated ||
        isLoadingPriceTiers ||
        !account ||
        (account.kycStatus !== ApplicationStatus.Approved && environment === 'mainnet');

    const isBulkLinkDisabled = (): boolean =>
        !authenticated ||
        !account ||
        unlinkedNdCount === 0 ||
        (account.kycStatus !== ApplicationStatus.Approved && environment === 'mainnet');

    const getSectionTitle = (title: string, variant: 'ND' | 'MND' = 'ND') => <SmallTag variant={variant}>{title}</SmallTag>;

    return (
        <>
            <div className="col gap-4">
                <BorderedCard
                    footer={
                        <div className="flex justify-end bg-slate-50 px-3.5 py-2.5">
                            <div className="row gap-[5px]">
                                <RiTimeLine className="text-lg text-slate-500" />

                                <div className="text-sm font-medium text-slate-500">Next rewards in</div>

                                <Timer
                                    variant="compact"
                                    timestamp={timestamp}
                                    callback={() => {
                                        setTimestamp(getNextEpochTimestamp());
                                        fetchLicenses();
                                    }}
                                />
                            </div>
                        </div>
                    }
                    isRoundedDouble
                    disableWrapper
                >
                    <div className="col gap-6 p-4 sm:gap-4">
                        {/* Top row */}
                        <div className="flex flex-col gap-3 md:flex-row">
                            <div className="row flex-1 justify-between">
                                <div className="text-xl font-semibold">Rewards</div>

                                <Button
                                    className="h-9"
                                    color="primary"
                                    size="sm"
                                    variant="solid"
                                    isLoading={isLoadingPriceTiers}
                                    onPress={buyLicense}
                                    isDisabled={isBuyingDisabled()}
                                >
                                    <div className="row gap-1">
                                        <div className="text-sm">Buy License</div>
                                        <RiArrowRightUpLine className="text-base" />
                                    </div>
                                </Button>
                            </div>

                            <div className="row justify-between gap-2.5 md:justify-end">
                                <Button
                                    className="h-9 border-2 border-slate-200 bg-white data-[hover=true]:opacity-65!"
                                    color="primary"
                                    size="sm"
                                    variant="flat"
                                    isLoading={isClaimingAllRewardsPoA}
                                    onPress={claimAllRewardsPoA}
                                    isDisabled={!authenticated || isLoadingRewardsPoA || !rewardsPoA}
                                >
                                    <div className="text-sm">Claim rewards (PoA)</div>
                                </Button>

                                <Button
                                    className="h-9 border-2 border-slate-200 bg-white data-[hover=true]:opacity-65!"
                                    color="primary"
                                    size="sm"
                                    variant="flat"
                                    isLoading={isClaimingAllRewardsPoAI}
                                    onPress={claimAllRewardsPoAI}
                                    isDisabled={!authenticated || !rewardsPoAI}
                                >
                                    <div className="text-sm">Claim rewards (PoAI)</div>
                                </Button>
                            </div>
                        </div>

                        {rewardsPoAError && (
                            <div
                                role="alert"
                                className="flex flex-wrap items-center justify-between gap-2 text-sm text-red-600"
                            >
                                <span>
                                    Current oracle availability is unavailable. Your on-chain claims are unaffected.
                                    {previousPoA && ` Last confirmed: ${fBI(previousPoA.amount, 18)} R1 at ${previousPoA.at.toLocaleTimeString()}.`}
                                </span>
                                <Button size="sm" variant="light" onPress={() => fetchLicenses()} isLoading={isLoadingLicenses}>
                                    Retry rewards
                                </Button>
                            </div>
                        )}

                        {/* PoA and PoAI */}
                        <div className="col gap-6 xl:gap-8">
                            <div className="col gap-2">
                                <div className="row w-full gap-3">
                                    {getSectionTitle('Proof of Availability', 'ND')}

                                    <div className="w-full border-b-2 border-slate-100"></div>
                                </div>

                                <div className="grid grid-cols-2 gap-4 lg:flex lg:flex-row lg:justify-between">
                                    {getValueWithLabel(
                                        'Claimable ($R1)',
                                        isLoadingRewardsPoA
                                            ? '...'
                                            : rewardsPoAError
                                              ? 'Unavailable'
                                              : rewardsPoA === undefined
                                                ? 'Syncing oracles'
                                                : parseFloat(Number(formatUnits(rewardsPoA, 18)).toFixed(2)),
                                        'text-primary',
                                    )}

                                    {getValueWithLabel(
                                        'Earned ($R1)',
                                        earnedAmountPoA < 1000000000000000000000n
                                            ? parseFloat(Number(formatUnits(earnedAmountPoA ?? 0n, 18)).toFixed(2))
                                            : fBI(earnedAmountPoA, 18),
                                    )}

                                    {hasMndOrGndLicense &&
                                        getValueWithLabel(
                                            'In AWB ($R1)',
                                            awbAmountPoA < 1000000000000000000000n
                                                ? parseFloat(Number(formatUnits(awbAmountPoA ?? 0n, 18)).toFixed(2))
                                                : fBI(awbAmountPoA, 18),
                                            awbAmountPoA > 0n ? 'text-orange-500' : undefined,
                                        )}

                                    {getValueWithLabel('Future Max Claimable ($R1)', fBI(futureClaimableR1AmountPoA, 18))}

                                    {getValueWithLabel('Max Potential Value ($)', fN(futureClaimableUsdPoA))}
                                </div>
                            </div>

                            <div className="col gap-2">
                                <div className="row w-full gap-3">
                                    {getSectionTitle('Proof of AI', 'MND')}

                                    <div className="w-full border-b-2 border-slate-100"></div>
                                </div>

                                <div className="grid grid-cols-2 gap-4 lg:flex lg:flex-row lg:justify-between">
                                    {getValueWithLabel(
                                        'Claimable ($R1)',
                                        parseFloat(Number(formatUnits(rewardsPoAI ?? 0n, 18)).toFixed(2)),
                                        'text-purple-600',
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </BorderedCard>

                <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                    <div className="center-all md:justify-start">
                        <CustomTabs
                            tabs={[
                                {
                                    key: 'all',
                                    title: 'All',
                                    icon: <></>,
                                    count: licenses.length,
                                },
                                {
                                    key: 'linked',
                                    title: 'Linked',
                                    icon: <RiLink />,
                                    count: licenses.filter((license) => license.isLinked).length,
                                },
                                {
                                    key: 'unlinked',
                                    title: 'Unlinked',
                                    icon: <RiLinkUnlink />,
                                    count: licenses.filter((license) => !license.isLinked).length,
                                },
                            ]}
                            onSelectionChange={(key) => {
                                onFilterChange(key as 'all' | 'linked' | 'unlinked');
                            }}
                        />
                    </div>

                    <div className="flex justify-center md:justify-end">
                        <Button
                            className="h-9 border-2 border-slate-200 bg-white"
                            color="primary"
                            size="sm"
                            variant="flat"
                            onPress={onBulkLink}
                            isDisabled={isBulkLinkDisabled()}
                        >
                            <div className="row gap-1.5">
                                <RiLink className="text-base" />
                                <div className="text-sm">Bulk Link Nodes</div>
                            </div>
                        </Button>
                    </div>
                </div>
            </div>

            <DualTxsModal isOpen={isOpen} onOpenChange={onOpenChange} text="claim both ND and MND/GND rewards" />
        </>
    );
}

export default LicensesPageHeader;
