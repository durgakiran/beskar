import { useCallback, useEffect, useSyncExternalStore } from "react";
import { workspaceQuery } from "../workspaceQueries";

const skipSubscription = () => () => {};

export function useWorkspaceGet<T>(path: string, query?: Record<string, string>, enabled = true) {
    const key = query ? `${path}?${new URLSearchParams(query)}` : path;
    const resource = workspaceQuery(key);
    const snapshot = useSyncExternalStore(enabled ? resource.subscribe : skipSubscription, resource.getSnapshot);
    const refresh = useCallback(() => { void resource.load(true); }, [resource]);

    useEffect(() => { if (enabled) void resource.load(); }, [enabled, resource]);

    return [{ ...snapshot, data: snapshot.data as T | undefined }, refresh] as const;
}
