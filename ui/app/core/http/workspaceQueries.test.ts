import { afterEach, expect, it, vi } from "vitest";
import { clearWorkspaceQueries, workspaceMutationSucceeded, workspaceQuery } from "./workspaceQueries";

const response = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });

afterEach(() => {
    clearWorkspaceQueries();
    vi.unstubAllGlobals();
});

it("coalesces page-list readers and ignores a pre-mutation response", async () => {
    const pending: Array<(result: Response) => void> = [];
    const fetcher = vi.fn(() => new Promise<Response>(resolve => pending.push(resolve)));
    vi.stubGlobal("fetch", fetcher);
    const tree = workspaceQuery("space/refresh-test/page/list");
    const unsubscribe = tree.subscribe(() => {});
    try {
        const original = tree.load();
        void tree.load();
        expect(fetcher).toHaveBeenCalledTimes(1);

        workspaceMutationSucceeded("DELETE", "editor/space/refresh-test/page/10/delete");
        expect(fetcher).toHaveBeenCalledTimes(2);

        pending[1](response([{ pageId: 11 }]));
        await vi.waitFor(() => expect(tree.getSnapshot().data).toEqual({ data: [{ pageId: 11 }] }));
        pending[0](response([{ pageId: 10 }, { pageId: 11 }]));
        await original;
        await tree.load();
        expect(tree.getSnapshot().data).toEqual({ data: [{ pageId: 11 }] });
        expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
        unsubscribe();
    }
});

it("preserves a tree during a transient failure and clears it when access is revoked", async () => {
    const fetcher = vi.fn()
        .mockResolvedValueOnce(response([{ pageId: 10 }]))
        .mockResolvedValueOnce(response(null, 503))
        .mockResolvedValueOnce(response(null, 403));
    vi.stubGlobal("fetch", fetcher);
    const tree = workspaceQuery("space/permissions-test/page/list");
    await tree.load();
    await tree.load(true);
    expect(tree.getSnapshot()).toMatchObject({ data: { data: [{ pageId: 10 }] }, response: 503 });
    await tree.load(true);
    expect(tree.getSnapshot().data).toBeUndefined();
    expect(tree.getSnapshot().response).toBe(403);
});

it("revalidates a shared unread count and the visible feed together", async () => {
    const fetcher = vi.fn(async (_url: string) => response({ unread: 0 }));
    vi.stubGlobal("fetch", fetcher);
    const count = workspaceQuery("notifications/unread-count");
    const feed = workspaceQuery("notifications?filter=unread");
    const stops = [count.subscribe(() => {}), count.subscribe(() => {}), feed.subscribe(() => {})];
    try {
        await Promise.all([count.load(), count.load(), feed.load()]);
        expect(fetcher).toHaveBeenCalledTimes(2);
        workspaceMutationSucceeded("POST", "notifications/read-all");
        expect(fetcher.mock.calls.map(args => args[0])).toEqual([
            "/api/v1/notifications/unread-count", "/api/v1/notifications?filter=unread",
            "/api/v1/notifications/unread-count", "/api/v1/notifications?filter=unread",
        ]);
    } finally {
        for (const stop of stops) stop();
    }
});
