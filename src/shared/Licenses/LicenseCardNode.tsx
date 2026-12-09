import { Skeleton } from '@heroui/skeleton';
import { getNodeInfo } from '@lib/api/oracles';
import useAwait from '@lib/useAwait';
import { getR1ExplorerUrl } from '@lib/config';
import { getShortAddressOrHash } from '@lib/utils';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Link } from 'react-router-dom';
import { License } from 'typedefs/blockchain';
import { LicenseSmallCard } from './LicenseSmallCard';

// The oracles answer with this alias until they first see a newly linked node.
const UNKNOWN_NODE_ALIAS = 'missing_id';
const UNKNOWN_NODE_ATTEMPTS = 8;

class UnknownNodeError extends Error {}

export const LicenseCardNode = ({ license }: { license: License }) => {
    // Every card observes the same wallet batch. The page refresh or explicit Retry supplies the next sample.
    const [batchAlias, loadingAlias] = useAwait(license.isLinked ? license.alias : undefined);
    const [batchOnline, loadingStatus] = useAwait(license.isLinked ? license.isOnline : undefined);

    // A successful batch that does not know the node yet is polled briefly for this node only. Outages
    // reject the batch instead, so they never reach this path and do not fan out by card.
    const isUnknownNode = license.isLinked && batchAlias === UNKNOWN_NODE_ALIAS;
    // Each probe is a single request; the interval below repeats it. Unanswered probes are counted in the
    // query cache, so the budget survives wallet refreshes, outages and the card leaving the page.
    const { data: polledNode, status, error, errorUpdateCount, isPending, isFetching } = useQuery({
        queryKey: ['nodeInfo', license.nodeAddress],
        queryFn: async () => {
            const node = await getNodeInfo(license.nodeAddress);
            if (node.node_alias === UNKNOWN_NODE_ALIAS) throw new UnknownNodeError('Node not yet known to the oracles');
            return node;
        },
        // Polling stops as soon as the batch knows the node, fails or is replaced, and once the budget is spent.
        enabled: (query) => isUnknownNode && query.state.errorUpdateCount < UNKNOWN_NODE_ATTEMPTS,
        // Only an unknown node is worth asking again soon; any other failure waits for the next wallet refresh.
        refetchInterval: (query) => (query.state.status === 'error' && query.state.error instanceof UnknownNodeError ? 5000 : false),
        retry: false,
        refetchOnWindowFocus: false,
    });
    const isPolling = isUnknownNode && (isPending || (error instanceof UnknownNodeError && errorUpdateCount < UNKNOWN_NODE_ATTEMPTS));

    const probed = isUnknownNode && status === 'success' ? polledNode : undefined;
    const alias = probed ? probed.node_alias : batchAlias;
    // A probe running for a newer batch must not keep showing the online state an earlier one found.
    const online = probed && !isFetching ? probed.node_is_online : batchOnline;

    if (!license.isLinked) {
        return null;
    }

    return (
        <LicenseSmallCard>
            <div className="row gap-2.5">
                {loadingAlias || loadingStatus || isPolling ? (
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
