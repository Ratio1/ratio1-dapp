import { ApplicationStatus } from './profile';

type R1Address = `0xai${string}`;
type EthAddress = `0x${string}`;

type MndRewardsBreakdown = {
    rewardsAmount: bigint;
    carryoverAmount: bigint;
    withheldAmount: bigint;
};

type BaseLicense = {
    readonly licenseId: bigint;
    nodeAddress: EthAddress;
    totalClaimedAmount: bigint;
    remainingAmount: bigint;
    lastClaimEpoch: bigint;
    claimableEpochs: bigint;
    assignTimestamp: bigint;
    lastClaimOracle: EthAddress;
    totalAssignedAmount: bigint;
};

type LicenseWithNodeInfo = BaseLicense & {
    isClaimingRewardsPoA?: boolean;
    isClaimingRewardsPoAI?: boolean;
} & (
        | {
              isLinked: true;
              // Time of the batch for the display snapshot. Claim data always comes from its promises.
              rewardsCheckedAt?: number;
              rewardsEpoch?: number;
              alias: Promise<string | undefined>;
              rewards: Promise<bigint | undefined>;
              rewardsBreakdown?: Promise<MndRewardsBreakdown | undefined>;
              isOnline: Promise<boolean>;
              epochs: Promise<number[]>;
              epochsAvailabilities: Promise<number[]>;
              fromEpoch: Promise<number>;
              toEpoch: Promise<number>;
              packedAvailabilities: Promise<`0x${string}`>;
              ethSignatures: Promise<`0x${string}`[]>;
          }
        | {
              isLinked: false;
          }
    );

type NDLicense = LicenseWithNodeInfo & {
    type: 'ND';
    isBanned: boolean;
    usdcPoaiRewards: bigint;
    r1PoaiRewards: bigint;
};

type MNDLicense = LicenseWithNodeInfo & {
    type: 'MND';
    isBanned: false;
    firstMiningEpoch: bigint;
    awbBalance: bigint;
};

type GNDLicense = LicenseWithNodeInfo & {
    type: 'GND';
    isBanned: false;
    firstMiningEpoch: bigint;
    awbBalance: bigint;
};

type License = NDLicense | MNDLicense | GNDLicense;

type ComputeParam = {
    licenseId: bigint;
    nodeAddress: `0x${string}`;
    fromEpoch: bigint;
    toEpoch: bigint;
    packedAvailabilities: `0x${string}`;
};

type OraclesAvailabilityResult = {
    // A batch may contain an error for one node alongside successful signed siblings.
    error?: string;
    node: string;
    node_alias: string;
    node_eth_address: EthAddress;
    epochs: number[];
    epochs_vals: number[];
    from_epoch: number;
    to_epoch: number;
    packed_availabilities: `0x${string}`;
    eth_signed_data: EthSignedData;
    eth_signatures: `0x${string}`[];
    eth_addresses: EthAddress[];
    node_is_online: boolean;
};

type EthSignedData = {
    input: string[];
    signature_field: string;
};

type OraclesDefaultResult = {
    server_alias: string;
    server_version: string;
    server_time: string;
    server_current_epoch: number;
    server_last_synced_epoch?: number; // Older oracle responses can omit their last completed sync.
    server_uptime: string;
    query_time?: number;
    EE_SIGN: string;
    EE_SENDER: R1Address;
    EE_ETH_SENDER: EthAddress;
    EE_ETH_SIGN: string;
    EE_HASH: string;
};

type ApiAccount = {
    email: string;
    emailConfirmed: boolean;
    pendingEmail: string;
    address: string;
    applicantType: 'individual' | 'company';
    uuid: string;
    kycStatus: ApplicationStatus;
    isActive: boolean;
    isBlacklisted: boolean;
    blacklistedReason: string | null;
    receiveUpdates: boolean;
    referral: string | null;
    usdBuyLimit: number;
    vatPercentage: number;
    viesRegistered: boolean;
};

type PriceTier = {
    index: number;
    usdPrice: number;
    totalUnits: number;
    soldUnits: number;
};

type SwapTokenDetails = {
    name: string;
    address?: EthAddress;
    decimals: number;
    displayDecimals: number;
    fromAmount: string;
    logo: string;
    swapPath: EthAddress[];
};

export type {
    ApiAccount,
    BaseLicense,
    ComputeParam,
    EthAddress,
    GNDLicense,
    License,
    MNDLicense,
    MndRewardsBreakdown,
    NDLicense,
    OraclesAvailabilityResult,
    OraclesDefaultResult,
    PriceTier,
    R1Address,
    SwapTokenDetails,
};
