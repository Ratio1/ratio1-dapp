import { Skeleton } from '@heroui/skeleton';
import { getNodeInfo } from '@lib/api/oracles';
import useAwait from '@lib/useAwait';
import { getR1ExplorerUrl } from '@lib/config';
import { getShortAddressOrHash } from '@lib/utils';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { License } from 'typedefs/blockchain';
import { LicenseSmallCard } from './LicenseSmallCard';

// The oracles answer with this alias until they first see a newly linked node.
const UNKNOWN_NODE_ALIAS = 'missing_id';
const UNKNOWN_NODE_ATTEMPTS = 8;

class UnknownNodeError extends Error {}

export const LicenseCardNode = ({ license }: { license: License }) => {
    // Every card observes the same wallet batch. The page refresh or explicit Retry supplies the next sample.
    const [batchAlias, loadingAlias, batchError] = useAwait(license.isLinked ? license.alias : undefined);
    const [batchOnline, loadingStatus] = useAwait(license.isLinked ? license.isOnline : undefined);

    // A successful batch that does not know the node yet is polled briefly for this node only. Outages
    // reject the batch instead, so they never reach this path and do not fan out by card.
    const isUnknownNode = license.isLinked && batchAlias === UNKNOWN_NODE_ALIAS;
    const queryClient = useQueryClient();
    const { data: polledNode, status, isPending: isPolling } = useQuery({
        queryKey: ['nodeInfo', license.nodeAddress],
        queryFn: async () => {
            const node = await getNodeInfo(license.nodeAddress);
            if (node.node_alias === UNKNOWN_NODE_ALIAS) throw new UnknownNodeError('Node not yet known to the oracles');
            return node;
        },
        // Once the attempts are spent, the minute refreshes that still report the node unknown do not start over.
        enabled: (query) => isUnknownNode && query.state.status !== 'error',
        // Only an unknown node is worth waiting for; a failed request ends the polling.
        retry: (failureCount, error) => error instanceof UnknownNodeError && failureCount < UNKNOWN_NODE_ATTEMPTS - 1,
        retryDelay: 5000,
        refetchOnWindowFocus: false,
    });

    // Disabling a query leaves its running retries in place, so an outage cancels them explicitly.
    useEffect(() => {
        if (batchError) queryClient.cancelQueries({ queryKey: ['nodeInfo', license.nodeAddress] });
    }, [batchError, queryClient, license.nodeAddress]);

    const node = isUnknownNode && status === 'success' ? polledNode : undefined;
    const alias = node ? node.node_alias : batchAlias;
    const online = node ? node.node_is_online : batchOnline;

    if (!license.isLinked) {
        return null;
    }

    return (
        <LicenseSmallCard>
            <div className="row gap-2.5">
                {loadingAlias || loadingStatus || (isUnknownNode && isPolling) ? (
                    <div className="col gap-1.5 py-1.5">
                        <Skeleton className="h-4 w-24 rounded-lg" />
                        <Skeleton className="h-4 w-28 rounded-lg" />
                    </div>
                ) : (
                    <>
                        <div
                            className={clsx('h-9 w-1 rounded-full', {
                                'bg-teal-500': online === true,
                                'bg-red-500': online === false,
                                'bg-slate-300': online === undefined,
                            })}
                        ></div>

                        <div className="col font-medium">
                            <div className="max-w-[176px] overflow-hidden text-sm leading-5 text-ellipsis whitespace-nowrap">
                                {alias && alias !== UNKNOWN_NODE_ALIAS ? alias : 'Node name unavailable'}
                            </div>

                            <Link
                                to={`${getR1ExplorerUrl()}/node/${license.nodeAddress}`}
                                target="_blank"
                                onClick={(e) => e.stopPropagation()}
                                className="cursor-pointer text-sm text-slate-400 transition-all hover:opacity-60"
                            >
                                <div className="leading-5">{getShortAddressOrHash(license.nodeAddress)}</div>
                            </Link>
                        </div>
                    </>
                )}
            </div>
        </LicenseSmallCard>
    );
};
