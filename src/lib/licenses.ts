import { isEmpty } from 'lodash';
import * as types from 'typedefs/blockchain';
import { getMultiNodeEpochsRange } from './api/oracles';
import { config, getCurrentEpoch } from './config';
import { encodePacked, keccak256, recoverMessageAddress, type PublicClient } from 'viem';
import { MNDContractAbi } from '@blockchain/MNDContract';
import { ReaderAbi } from '@blockchain/Reader';

type BaseNDLicense = types.BaseLicense & {
    type: 'ND';
    isBanned: boolean;
    usdcPoaiRewards: bigint;
    r1PoaiRewards: bigint;
};

type BaseMNDLicense = types.BaseLicense & {
    type: 'MND';
    isBanned: false;
    firstMiningEpoch: bigint;
    awbBalance: bigint;
};

type BaseGNDLicense = types.BaseLicense & {
    type: 'GND';
    isBanned: false;
    firstMiningEpoch: bigint;
    awbBalance: bigint;
};

export type { BaseGNDLicense, BaseMNDLicense, BaseNDLicense };

// Claim details are often consumed only after the owner opens a card. Keep their original
// rejection available to that caller while avoiding unhandled rejections during an oracle outage.
const observeDeferred = <T>(promise: Promise<T>): Promise<T> => {
    void promise.catch(() => undefined);
    return promise;
};

// Signed claim fields can be unavailable even when the HTTP response and other nodes are valid.
const requireSignedAvailability = async (
    row: types.OraclesAvailabilityResult,
    address: types.EthAddress,
    [from, to]: [number, number],
    authorizedOracles: () => Promise<Set<string>>,
): Promise<types.OraclesAvailabilityResult> => {
    // Unknown locators require Edge's complete signed-zero envelope even when the diagnostic is missing.
    const locator = typeof row.node === 'string' ? row.node.toLowerCase() : undefined;
    const isUnknownNode = locator?.startsWith('unknown:');
    if (isUnknownNode) {
        const expectedLocator = `unknown:${address.toLowerCase()}`;
        const diagnostic = `[no internal node address found]:  ${expectedLocator}`;
        if (locator !== expectedLocator || typeof row.error !== 'string' || row.error.toLowerCase() !== diagnostic) {
            throw new Error('Oracle returned an incomplete unknown-node response');
        }
    } else if (row.error) {
        throw new Error(row.error);
    }
    if (row.node_eth_address?.toLowerCase() !== address.toLowerCase() || row.from_epoch !== from || row.to_epoch !== to) {
        throw new Error('Oracle returned a different node or epoch range');
    }
    // Preserve the exact signed range. A partial answer must never look like a confirmed zero.
    if (!Array.isArray(row.epochs) || !Array.isArray(row.epochs_vals) || to < from ||
        row.epochs.length !== to - from + 1 || row.epochs_vals.length !== row.epochs.length ||
        row.epochs.some((epoch, i) => epoch !== from + i)) {
        throw new Error('Oracle returned incomplete epoch data');
    }
    if (!Array.isArray(row.eth_signatures) || !row.eth_signatures.length ||
        row.eth_signatures.some((sig) => typeof sig !== 'string' || !/^0x[0-9a-f]{130}$/i.test(sig)) ||
        row.packed_availabilities?.toLowerCase() !== packedAvailabilitiesFromValues(row.epochs_vals)) {
        throw new Error('Oracle returned incomplete claim data');
    }
    if (isUnknownNode) {
        // Verify the exact zero range against the same EIP-191 message and oracle registry used for claims.
        if (row.epochs_vals.some((value) => value !== 0)) throw new Error('Oracle returned nonzero data for an unknown node');
        const hash = keccak256(encodePacked(
            ['address', 'uint256', 'uint256', 'bytes'], [address, BigInt(from), BigInt(to), row.packed_availabilities],
        ));
        const signers = await Promise.all(row.eth_signatures.map((signature) => recoverMessageAddress({ message: { raw: hash }, signature })));
        const authorized = await authorizedOracles();
        if (signers.some((signer) => !authorized.has(signer.toLowerCase()))) {
            throw new Error('Unknown node availability was signed by an unauthorized oracle');
        }
    }
    return row;
};

export const getLicensesWithNodesAndRewards = (
    licenses: (BaseGNDLicense | BaseMNDLicense | BaseNDLicense)[],
    publicClient: PublicClient,
) => {
    console.log('[Licenses] getLicensesWithNodesAndRewards start', { licenses: licenses.length });
    const currentEpoch = getCurrentEpoch();  // One epoch governs the request, its signed range and its calculation.
    const lastClosedEpoch = Math.max(0, currentEpoch - 1);
    const nodesWithRanges = licenses.reduce(
        (acc, license) => {
            // A settled or pre-mining license still requests a closed epoch for metadata and signed details.
            acc[license.nodeAddress] = [Math.min(firstEpochToClaim(license), lastClosedEpoch), lastClosedEpoch];
            return acc;
        },
        {} as Record<types.EthAddress, [number, number]>,
    );

    if (isEmpty(nodesWithRanges)) {
        console.log('[getLicensesWithNodesAndRewards] No licenses linked');

        return licenses.map((license) => ({
            ...license,
            isLinked: false as const,
        }));
    }

    console.log('[Licenses] getMultiNodeEpochsRange request', { nodes: Object.keys(nodesWithRanges).length });
    const rewardsCheckedAt = Date.now();
    // Share one registry lookup per batch and only when an unknown node supplies a valid signature envelope.
    let oracleRegistry: Promise<Set<string>> | undefined;
    const authorizedOracles = () => oracleRegistry ??= publicClient.readContract({
        address: config.readerContractAddress,
        abi: ReaderAbi,
        functionName: 'getOraclesDetails',
    }).then((oracles) => new Set(oracles.map(({ oracleAddress }) => oracleAddress.toLowerCase())));
    const result = getMultiNodeEpochsRange(nodesWithRanges)
        .then((response) => {
            console.log('[Licenses] getMultiNodeEpochsRange success', { nodes: Object.keys(nodesWithRanges).length });
            return response;
        })
        .catch((error) => {
            console.error('[Licenses] getMultiNodeEpochsRange failed', { nodes: Object.keys(nodesWithRanges).length, error });
            throw error;
        });

    const licensesWithNodesWithRewards: types.License[] = licenses.map((license) => {
        const availability = result.then((batch) => {
            const row = batch[license.nodeAddress];
            if (!row) throw new Error('Oracle did not return the requested node');
            return row;
        });
        const rewardsAvailability = observeDeferred(result.then((batch) => {
            const row = batch[license.nodeAddress];
            if (!row) throw new Error('Oracle did not return the requested node');
            if (Number(license.lastClaimEpoch) > currentEpoch) {
                throw new Error('The on-chain claim is ahead of the wallet epoch');  // Wait for a consistent signing range.
            }
            const range = nodesWithRanges[license.nodeAddress];
            const synced = batch.server_last_synced_epoch;
            // Edge's no-history row also occurs after sync. Only the matching known node and a pending closed epoch explain rollover.
            if (row.error === 'No epochs found for the given node' && row.node_eth_address?.toLowerCase() === license.nodeAddress.toLowerCase() &&
                typeof row.node === 'string' && /^(?:0xai_|aixp_)/i.test(row.node) && row.epochs === undefined &&
                row.epochs_vals === undefined && row.eth_signatures === undefined &&
                typeof synced === 'number' && Number.isSafeInteger(synced) && synced >= 0 && synced < range[1] &&
                Number.isSafeInteger(batch.server_current_epoch) && range[1] < batch.server_current_epoch) return undefined;
            return requireSignedAvailability(row, license.nodeAddress, range, authorizedOracles);
        }));
        const signedAvailability = observeDeferred(rewardsAvailability.then((row) => {
            if (!row) throw new Error('The oracles are still syncing the requested epochs.'); // Claims always need a complete signed range.
            return row;
        }));
        // Metadata can still describe the node when its requested claim range is unavailable.
        const field = <K extends keyof types.OraclesAvailabilityResult>(key: K, source = signedAvailability) =>
            observeDeferred(source.then((row) => row[key]));
        let rewards: Promise<bigint | undefined>;
        let rewardsBreakdown: Promise<types.MndRewardsBreakdown | undefined> | undefined;

        switch (license.type) {
            case 'ND':
                rewards = getNdRewards(license, rewardsAvailability, config.ndVestingEpochs, currentEpoch);
                break;

            case 'GND':
            case 'MND': {
                rewardsBreakdown = getMndOrGndRewardsBreakdown(license, rewardsAvailability, publicClient, currentEpoch);
                rewards = rewardsBreakdown.then((breakdown) =>
                    breakdown ? breakdown.rewardsAmount + breakdown.carryoverAmount : undefined,
                );
                break;
            }

            default:
                rewards = Promise.resolve(undefined);
        }

        return {
            ...license,
            isLinked: true as const,
            rewardsCheckedAt,
            rewardsEpoch: currentEpoch, // Keep asynchronous results tied to the epoch that produced them.
            rewards: observeDeferred(rewards),
            rewardsBreakdown: rewardsBreakdown && observeDeferred(rewardsBreakdown),
            alias: field('node_alias', availability),
            isOnline: field('node_is_online', availability),
            epochs: field('epochs'),
            epochsAvailabilities: field('epochs_vals'),
            fromEpoch: field('from_epoch'),
            toEpoch: field('to_epoch'),
            packedAvailabilities: field('packed_availabilities'),
            ethSignatures: field('eth_signatures'),
        };
    });

    console.log('[Licenses] getLicensesWithNodesAndRewards ready', { linked: licensesWithNodesWithRewards.length });
    return licensesWithNodesWithRewards;
};

// The mining contract records each license's own start, including the genesis license at epoch one.
const firstEpochToClaim = (license: BaseGNDLicense | BaseMNDLicense | BaseNDLicense): number =>
    license.type === 'ND' ? Number(license.lastClaimEpoch) : Math.max(Number(license.lastClaimEpoch), Number(license.firstMiningEpoch));

const getNdRewards = async (
    license: BaseNDLicense,
    availability: Promise<types.OraclesAvailabilityResult | undefined>,
    vestingEpochs: number,
    currentEpoch: number,
): Promise<bigint | undefined> => {
    const epochsToClaim = currentEpoch - Number(license.lastClaimEpoch);

    // The current on-chain claim epoch or a fully exhausted ND allocation establishes a zero balance.
    if (epochsToClaim === 0 || license.totalClaimedAmount === license.totalAssignedAmount) {
        return 0n;
    }
    if (epochsToClaim < 0) return undefined;  // A lagging wallet clock cannot establish the outstanding amount.

    const row = await availability;
    if (!row) return undefined; // A pending sync cannot establish a monetary amount.
    const { epochs, epochs_vals } = row;
    if (epochsToClaim !== epochs?.length || epochsToClaim !== epochs_vals?.length) {
        // Oracles are still syncing
        return undefined;
    }

    let rewards_amount = 0n;
    const maxRewardsPerEpoch = license.totalAssignedAmount / BigInt(vestingEpochs);

    for (let i = 0; i < epochsToClaim; i++) {
        rewards_amount += (maxRewardsPerEpoch * BigInt(epochs_vals[i])) / 255n;
    }

    const maxRemainingClaimAmount = license.totalAssignedAmount - license.totalClaimedAmount;

    if (rewards_amount > maxRemainingClaimAmount) {
        return maxRemainingClaimAmount;
    }

    return rewards_amount;
};

const getMndOrGndRewardsBreakdown = async (
    license: BaseMNDLicense | BaseGNDLicense,
    availability: Promise<types.OraclesAvailabilityResult | undefined>,
    publicClient: PublicClient,
    currentEpoch: number,
): Promise<types.MndRewardsBreakdown | undefined> => {
    const epochsToClaim = currentEpoch - firstEpochToClaim(license);

    // MND/GND carryover and withholding require the contract once there are epochs to claim.
    const fullySettled = license.totalClaimedAmount === license.totalAssignedAmount && license.awbBalance === 0n;
    if (Number(license.lastClaimEpoch) > currentEpoch && !fullySettled) return undefined;
    if (currentEpoch < Number(license.firstMiningEpoch) || epochsToClaim === 0 || fullySettled) {
        return {
            rewardsAmount: 0n,
            carryoverAmount: 0n,
            withheldAmount: 0n,
        };
    }

    const row = await availability;
    if (!row) return undefined; // A pending sync cannot establish a monetary amount.
    const { epochs, epochs_vals } = row;
    if (epochsToClaim !== epochs?.length || epochsToClaim !== epochs_vals?.length) {
        // Oracles are still syncing
        return undefined;
    }

    //TODO rewards calculation and claiming will fail if there are more than ~1000 epochs to claim
    const result = await publicClient.readContract({
        address: config.mndContractAddress,
        abi: MNDContractAbi,
        functionName: 'calculateRewards',
        args: [
            [
                {
                    licenseId: license.licenseId,
                    nodeAddress: license.nodeAddress,
                    fromEpoch: BigInt(epochs[0]),
                    toEpoch: BigInt(epochs[epochs.length - 1]),
                    packedAvailabilities: packedAvailabilitiesFromValues(epochs_vals),
                },
            ],
        ],
    });
    if (result.length !== 1) {
        throw new Error('Invalid rewards calculation result');
    }
    return {
        rewardsAmount: result[0].rewardsAmount,
        carryoverAmount: result[0].carryoverAmount,
        withheldAmount: result[0].withheldAmount,
    };
};

const packedAvailabilitiesFromValues = (availabilities: number[]): `0x${string}` => {
    const bytes = availabilities.map((availability) => {
        if (!Number.isInteger(availability) || availability < 0 || availability > 255) {
            throw new Error(`Invalid availability value ${availability}`);
        }
        return availability.toString(16).padStart(2, '0');
    });
    return `0x${bytes.join('')}`;
};
