import { getApiV1Base } from "./apiBase";

type QuerySnapshot = {
    data?: unknown;
    errors?: Error;
    isLoading: boolean;
    response?: number;
};

const emptySnapshot: QuerySnapshot = { isLoading: true };
const freshFor = 60_000;
const queries = new Map<string, WorkspaceQuery>();
const pageListeners = new Set<(spaceId?: string) => void>();

export function subscribeToPageChanges(spaceId: string, listener: () => void) {
    const notify = (changedSpace?: string) => {
        if (!changedSpace || changedSpace === encodeURIComponent(spaceId)) listener();
    };
    pageListeners.add(notify);
    return () => { pageListeners.delete(notify); };
}

function notifyPageChanges(spaceId?: string) {
    for (const listener of pageListeners) listener(spaceId);
}

class WorkspaceQuery {
    private listeners = new Set<() => void>();
    private snapshot = emptySnapshot;
    private updatedAt = 0;
    private request?: AbortController;
    private eviction?: ReturnType<typeof setTimeout>;

    constructor(readonly path: string) {}

    getSnapshot = () => this.snapshot;

    subscribe = (listener: () => void) => {
        clearTimeout(this.eviction);
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
            if (this.listeners.size) return;
            this.eviction = setTimeout(() => {
                this.invalidate(true, false);
                queries.delete(this.path);
            }, freshFor);
        };
    };

    private set(snapshot: QuerySnapshot) {
        this.snapshot = snapshot;
        for (const listener of this.listeners) listener();
    }

    async load(force = false) {
        if (this.request || (!force && this.updatedAt && Date.now() - this.updatedAt < freshFor)) return;
        const request = new AbortController();
        this.request = request;
        const previous = this.snapshot;
        this.set({ data: previous.data, isLoading: previous.data === undefined });

        try {
            const base = getApiV1Base({ fallbackBase: import.meta.env.VITE_USER_SERVER_URL });
            const response = await fetch(`${base}/${this.path}`, {
                credentials: "include", cache: "no-store", signal: request.signal,
                headers: { "Content-Type": "application/json" },
            });
            const body = response.ok ? await response.json() : await response.json().catch(() => null);
            if (this.request !== request) return;
            if (!response.ok) {
                const errors = new Error(body?.error?.detail || body?.error?.message || `Request failed (${response.status})`);
                const accessLost = [401, 403, 404, 410].includes(response.status);
                this.set({ data: accessLost ? undefined : previous.data, errors, response: response.status, isLoading: false });
                return;
            }
            this.updatedAt = Date.now();
            this.set({ data: body, response: response.status, isLoading: false });
        } catch (error) {
            if (this.request === request) this.set({ data: previous.data, errors: error as Error, isLoading: false });
        } finally {
            if (this.request === request) this.request = undefined;
        }
    }

    revalidate() {
        this.updatedAt = 0;
        if (this.listeners.size) void this.load();
    }

    invalidate(clear = false, reload = true) {
        const pending = this.request;
        this.request = undefined;
        pending?.abort();
        this.updatedAt = 0;
        if (clear) this.set(emptySnapshot);
        if (reload && this.listeners.size) void this.load();
    }
}

export function workspaceQuery(path: string) {
    let query = queries.get(path);
    if (!query) {
        query = new WorkspaceQuery(path);
        queries.set(path, query);
    }
    return query;
}

export function revalidateWorkspaceQueries() {
    for (const query of queries.values()) query.revalidate();
    notifyPageChanges();
}

export function clearWorkspaceQueries(reload = false) {
    for (const query of queries.values()) query.invalidate(true, reload);
}

const notification = (path: string) => path === "notifications/unread-count" || path.startsWith("notifications?");
const spacePage = (path: string) => /^space\/[^/]+\/page\/list$/.test(path);
const spaceMember = (path: string) => /^space\/[^/]+\/(users|settings)$|^quota\/space\/|^invite\/space\//.test(path);
const quota = (path: string) => path.startsWith("quota/");
const publishedPage = (path: string) => /^editor\/space\/[^/]+\/page\/[^/]+(?:\/metadata)?$/.test(path);

/** Invalidate shared views after the server accepts a write. GET requests keep their own lifetimes. */
export function workspaceMutationSucceeded(method: string, path: string, payload?: Record<string, unknown>) {
    const payloadSpace = payload?.spaceId ?? payload?.entityId;
    const scope = path.match(/^(?:editor\/)?space\/([^/]+)(?:\/|$)/)?.[1]
        ?? (typeof payloadSpace === "string" ? encodeURIComponent(payloadSpace) : undefined);
    const belongsToSpace = (key: string) => !scope || key.split("/").includes(scope);
    const invalidate = (matches: (key: string) => boolean) => {
        for (const [key, query] of queries) if (matches(key)) query.invalidate();
    };

    if (path.startsWith("notifications/")) {
        invalidate(notification);
    } else if (/^invite\/user\/(create|remove|decision)$/.test(path) || /^space\/[^/]+\/(members\/(add|role|remove)|ownership\/transfer)$/.test(path)) {
        invalidate(key => notification(key) || key === "space/list" || ((spaceMember(key) || spacePage(key) || publishedPage(key) || key.endsWith("/details")) && belongsToSpace(key)));
        notifyPageChanges(scope);
    } else if (path === "space/create") {
        invalidate(key => key === "space/list" || key === "quota/account");
    } else if (/^space\/[^/]+(?:\/(?:archive|unarchive|delete))?$/.test(path)) {
        invalidate(key => key === "space/list" || key === "quota/account" || (belongsToSpace(key) && (key.endsWith("/details") || spaceMember(key) || spacePage(key) || publishedPage(key))));
        notifyPageChanges(scope);
    } else if (/^space\/[^/]+\/page\/[^/]+\/(parent|order)$/.test(path)) {
        invalidate(key => belongsToSpace(key) && (spacePage(key) || (path.endsWith("/parent") && publishedPage(key))));
        notifyPageChanges(scope);
    } else if (/^editor\/space\/[^/]+\/whiteboard\/[^/]+\/versions\/[^/]+\/restore$/.test(path)) {
        invalidate(key => spacePage(key) && belongsToSpace(key));
        notifyPageChanges(scope);
    } else if (path === "editor/publish" || /^editor\/space\/[^/]+\/(?:page|whiteboard)\/(?:create|[^/]+\/(?:delete|publish|migrate))$/.test(path)
        || (method === "DELETE" && /^editor\/space\/[^/]+\/whiteboard\/[^/]+$/.test(path))) {
        const changesStorage = method === "DELETE" || path === "editor/publish";
        invalidate(key => key === "space/list" || (changesStorage && key === "quota/account")
            || (belongsToSpace(key) && (spacePage(key) || key.endsWith("/details") || (changesStorage && quota(key))
                || (!path.endsWith("/create") && publishedPage(key)))));
        notifyPageChanges(scope);
    } else if (/^editor\/space\/[^/]+\/whiteboard\/[^/]+\/checkpoint$/.test(path) && typeof payload?.title === "string") {
        invalidate(key => spacePage(key) && belongsToSpace(key));
        notifyPageChanges(scope);
    } else if (/^attachments\/(?:upload|[^/]+)$|^media\/upload$|^media\/whiteboard-asset\/|\/assets\/uploads\/[^/]+(?:\/commit)?$/.test(path)) {
        invalidate(key => key === "quota/account" || (quota(key) && belongsToSpace(key)));
    }
}
