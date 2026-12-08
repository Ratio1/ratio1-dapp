import { useEffect, useRef } from 'react';

// Retry once per minute while the current wallet is missing rewards, including after a failed refresh.
export function useRewardsRetry(enabled: boolean, scope: string, fetchLicenses: () => Promise<unknown>) {
    const refresh = useRef(fetchLicenses);
    useEffect(() => { refresh.current = fetchLicenses; }, [fetchLicenses]); // Context callbacks change between renders.
    useEffect(() => {
        if (!enabled) return;
        let active = true;
        let timer: ReturnType<typeof setTimeout>;
        const schedule = () => {
            timer = setTimeout(async () => {
                try { await refresh.current(); }
                catch (error) { console.error('[Rewards] Refresh failed', error); }
                finally { if (active) schedule(); } // Retry even if the request produced no new license state.
            }, 60_000);
        };
        schedule();
        return () => { active = false; clearTimeout(timer); }; // Cancel old-wallet timers and late completions.
    }, [enabled, scope]);
}
