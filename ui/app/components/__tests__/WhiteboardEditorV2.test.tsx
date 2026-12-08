import React from 'react';
import { createHash } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import WhiteboardEditorV2 from '../WhiteboardEditorV2';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { whiteboardTitle, WHITEBOARD_TITLE_KEY } from 'app/core/whiteboard/v2/collaborativeTitle';
import { base64ToUint8Array } from 'app/core/utils/base64';

const mocks = vi.hoisted(() => ({
    prepareForCapture: vi.fn(),
    getPendingAssetCount: vi.fn(),
    settleActiveEdit: vi.fn(),
    captureProjectionTarget: vi.fn(),
    createPublishPreview: vi.fn(),
    flush: vi.fn(),
    getCapturedState: vi.fn(),
    loadDraft: vi.fn(),
    syncDraft: vi.fn(),
    jsonRequest: vi.fn(),
    post: vi.fn(),
    navigate: vi.fn(),
    release: vi.fn(),
    assetConstruct: vi.fn(),
    assetDispose: vi.fn(),
    glideboardProps: vi.fn(),
    digest: vi.fn(),
    providerConstruct: vi.fn(),
    durabilityConstruct: vi.fn(),
    durabilitySnapshot: vi.fn(),
    readRecovery: vi.fn(),
    awarenessSet: vi.fn(),
    awarenessStates: new Map<number, Record<string, unknown>>(),
    awarenessChange: undefined as undefined | (() => void),
}));

vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('../WhiteboardHistoryV2', () => ({ default: () => null }));
vi.mock('@durgakiran/glideboard', async (importOriginal) => ({
    safeAwarenessEntries: (await importOriginal<typeof import('@durgakiran/glideboard')>()).safeAwarenessEntries,
    createPublishPreview: mocks.createPublishPreview,
    Glideboard: React.forwardRef(function MockGlideboard(props: { readOnly: boolean; assetStorage: unknown; assetResolutionContext: { documentId: string } }, ref) {
        mocks.glideboardProps(props);
        const handle = React.useMemo(() => ({
            prepareForCapture: mocks.prepareForCapture,
            getPendingAssetCount: mocks.getPendingAssetCount,
            settleActiveEdit: mocks.settleActiveEdit,
            captureProjectionTarget: mocks.captureProjectionTarget,
            checkpoints: {},
        }), []);
        React.useImperativeHandle(ref, () => handle, [handle]);
        return <div data-testid="glideboard" data-readonly={String(props.readOnly)} data-asset-context={props.assetResolutionContext.documentId} />;
    }),
}));
vi.mock('app/core/whiteboard/v2/WhiteboardAssetHttpAdapterV2', () => ({
    WhiteboardAssetHttpAdapterV2: class {
        readonly commitOrder = 'before-document';
        constructor(readonly options: { spaceId: string; pageId: string; signal: AbortSignal }) { mocks.assetConstruct(options); }
        dispose = mocks.assetDispose;
    },
}));
vi.mock('y-webrtc', async () => {
    const { Awareness } = await import('y-protocols/awareness');
    return { WebrtcProvider: class {
        awareness: InstanceType<typeof Awareness>;
        constructor(_room: string, doc: Y.Doc) {
            this.awareness = new Awareness(doc);
            mocks.awarenessStates = this.awareness.getStates();
            const set = this.awareness.setLocalStateField.bind(this.awareness);
            this.awareness.setLocalStateField = (field, value) => { mocks.awarenessSet(field, value); set(field, value); };
            mocks.awarenessChange = () => this.awareness.emit('change', [{ added: [], updated: [], removed: [] }, 'test']);
            mocks.providerConstruct(this);
        }
        destroy() {}
        disconnect() {}
        connect() {}
    } };
});
vi.mock('app/core/whiteboard/v2/replay', () => ({ loadDraft: mocks.loadDraft, syncDraft: mocks.syncDraft }));
vi.mock('app/core/whiteboard/v2/api', async importOriginal => ({
    ...await importOriginal<Record<string, unknown>>(),
    digest: mocks.digest,
    jsonRequest: mocks.jsonRequest,
    post: mocks.post,
}));
vi.mock('app/core/whiteboard/durability/IndexedDbYjsRecoveryAdapter', () => ({
    IndexedDbYjsRecoveryAdapter: class {
        async hydrate() {}
        async dispose() {}
    },
}));
vi.mock('app/core/whiteboard/v2/IncrementalRecoveryJournal', () => ({
    IncrementalRecoveryJournal: class {
        read = mocks.readRecovery;
        async close() {}
    },
}));
vi.mock('app/core/whiteboard/v2/IncrementalCheckpointSession', () => ({
    SERVER_REPLAY_ORIGIN: Symbol(),
    IncrementalCheckpointSession: class {
        constructor(options: unknown) { mocks.durabilityConstruct(options); }
        flush = mocks.flush;
        getCapturedState = mocks.getCapturedState;
        getSnapshot = mocks.durabilitySnapshot;
        subscribeStatus() { return () => {}; }
        attach() { return () => {}; }
        async retryPending() {}
        async dispose() {}
    },
}));

const target = { storeRevision: 1, yjs: { transactionSequence: 1, stateDigest: 'sha256:state' } };

async function renderEditor() {
    const result = render(<WhiteboardEditorV2 slug={['space-1', 'page-1']} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Publish' }).hasAttribute('disabled')).toBe(false));
    return result;
}

describe('WhiteboardEditorV2 capture preparation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.awarenessStates.clear();
        mocks.awarenessChange = undefined;
        mocks.awarenessSet.mockReset();
        sessionStorage.clear();
        localStorage.clear();
        const doc = new Y.Doc();
        const state = Y.encodeStateAsUpdate(doc);
        doc.destroy();
        mocks.loadDraft.mockResolvedValue({ state, cache: {}, manifest: { title: 'Board', headSequence: '1', restoreGeneration: '0' } });
        mocks.syncDraft.mockImplementation(async (_base, previous) => ({ ...previous, readOnly: false }));
        mocks.jsonRequest.mockImplementation(async (url: string) => url.endsWith('/profile/details') ? { id: 'user-1', name: 'Asha' } : {});
        mocks.prepareForCapture.mockResolvedValue({ reason: 'publish', release: mocks.release });
        mocks.getPendingAssetCount.mockReturnValue(0);
        mocks.settleActiveEdit.mockResolvedValue(undefined);
        mocks.captureProjectionTarget.mockResolvedValue(target);
        mocks.createPublishPreview.mockResolvedValue({ svg: '<svg />' });
        mocks.flush.mockResolvedValue(undefined);
        mocks.durabilitySnapshot.mockReturnValue({ phase: 'clean' });
        mocks.readRecovery.mockResolvedValue([]);
        mocks.getCapturedState.mockResolvedValue(state);
        mocks.post.mockResolvedValue({});
        mocks.assetDispose.mockResolvedValue(undefined);
        mocks.digest.mockResolvedValue('sha256:state');
    });

    afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

    it('checks status every minute instead of replaying every ten seconds', async () => {
        vi.useFakeTimers();
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
        await act(async () => { render(<WhiteboardEditorV2 slug={['space-1', 'page-1']} />); });
        await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
        expect(mocks.syncDraft).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(50000); });
        expect(mocks.syncDraft).toHaveBeenCalledTimes(1);
        expect(mocks.loadDraft).toHaveBeenCalledTimes(1);
    });

    it.each(['hidden', 'offline'])('skips periodic fallback checks while %s', async condition => {
        vi.useFakeTimers();
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(condition === 'hidden' ? 'hidden' : 'visible');
        vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(condition !== 'offline');
        await act(async () => { render(<WhiteboardEditorV2 slug={['space-1', 'page-1']} />); });
        await act(async () => { await vi.advanceTimersByTimeAsync(120000); });
        expect(mocks.syncDraft).not.toHaveBeenCalled();
    });

    it('checks when a tab becomes visible, but skips focus checks while offline', async () => {
        await renderEditor();
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
        await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
            window.dispatchEvent(new Event('focus'));
        });
        expect(mocks.syncDraft).not.toHaveBeenCalled();
        online.mockReturnValue(true);
        visibility.mockReturnValue('visible');
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(mocks.syncDraft).toHaveBeenCalledTimes(1);
    });

    it('removes fallback listeners and timers when the editor closes', async () => {
        vi.useFakeTimers();
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
        let editor!: ReturnType<typeof render>;
        await act(async () => { editor = render(<WhiteboardEditorV2 slug={['space-1', 'page-1']} />); });
        await act(async () => { editor.unmount(); });
        await act(async () => {
            window.dispatchEvent(new Event('online'));
            window.dispatchEvent(new Event('focus'));
            document.dispatchEvent(new Event('visibilitychange'));
            await vi.advanceTimersByTimeAsync(120000);
        });
        expect(mocks.syncDraft).not.toHaveBeenCalled();
    });

    it('shows collaborator avatars, deduplicates tabs, and skips cursor-only rerenders', async () => {
        await renderEditor();
        const { awareness } = mocks.providerConstruct.mock.lastCall![0] as { awareness: Awareness };
        const remote = new Y.Doc();
        const remoteAwareness = new Awareness(remote);
        const receiveRemotePresence = () =>
            applyAwarenessUpdate(awareness, encodeAwarenessUpdate(remoteAwareness, [remote.clientID]), 'remote');
        try {
            expect(screen.getByLabelText('Asha profile')).toBeTruthy();
            expect(screen.getByText('1 editing')).toBeTruthy();
            act(() => {
                remoteAwareness.setLocalStateField('user', { id: 'user-1', name: 'Asha', color: '#aabbcc' });
                receiveRemotePresence();
            });
            expect(screen.getAllByLabelText('Asha profile')).toHaveLength(1);
            expect(screen.getByText('1 editing')).toBeTruthy();

            act(() => {
                remoteAwareness.setLocalStateField('user', { id: 'user-2', name: 'Alex', color: '#aabbcc' });
                receiveRemotePresence();
            });
            expect(screen.getByText('2 editing').title).toBe('Asha, Alex');
            expect(screen.getByLabelText('Alex profile')).toBeTruthy();
            mocks.glideboardProps.mockClear();

            for (let x = 1; x <= 3; x++) {
                act(() => { awareness.setLocalStateField('canvasCursor', { x, y: 10 }); });
                act(() => {
                    remoteAwareness.setLocalStateField('canvasCursor', { x, y: 20 });
                    receiveRemotePresence();
                });
            }
            expect(mocks.glideboardProps).not.toHaveBeenCalled();

            act(() => {
                remoteAwareness.setLocalState(null);
                receiveRemotePresence();
            });
            expect(screen.getByText('1 editing').title).toBe('Asha');
            expect(screen.queryByLabelText('Alex profile')).toBeNull();
        } finally {
            remoteAwareness.destroy();
            remote.destroy();
        }
    });

    it('debounces newer peer save notifications and ignores already applied sequences', async () => {
        await renderEditor();
        vi.useFakeTimers();
        mocks.syncDraft.mockImplementationOnce(async (_base, previous) => ({ ...previous, manifest: { ...previous.manifest, headSequence: '3' }, readOnly: false }));
        await act(async () => {
            mocks.awarenessStates.set(2, { savedSequence: '2' }); mocks.awarenessChange?.();
            mocks.awarenessStates.set(2, { savedSequence: '3' }); mocks.awarenessChange?.();
            await vi.advanceTimersByTimeAsync(300);
        });
        expect(mocks.syncDraft).toHaveBeenCalledTimes(1);
        await act(async () => { mocks.awarenessChange?.(); await vi.advanceTimersByTimeAsync(300); });
        expect(mocks.syncDraft).toHaveBeenCalledTimes(1);
    });

    it('reconciles a newer notification that arrives during a fixed-head replay', async () => {
        await renderEditor();
        vi.useFakeTimers();
        let finish!: () => void;
        mocks.syncDraft.mockImplementationOnce((_base, previous) => new Promise(resolve => { finish = () => resolve({ ...previous, manifest: { ...previous.manifest, headSequence: '2' }, readOnly: false }); }));
        await act(async () => { window.dispatchEvent(new Event('online')); });
        await act(async () => {
            mocks.awarenessStates.set(2, { savedSequence: '3' }); mocks.awarenessChange?.();
            await vi.advanceTimersByTimeAsync(300);
        });
        expect(mocks.syncDraft).toHaveBeenCalledTimes(1);
        await act(async () => { finish(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(300); });
        expect(mocks.syncDraft).toHaveBeenCalledTimes(2);
        expect(mocks.syncDraft.mock.calls[1][1].manifest.headSequence).toBe('2');
    });

    it('announces its own checkpoints without replaying the local board', async () => {
        await renderEditor();
        vi.useFakeTimers();
        const options = mocks.durabilityConstruct.mock.calls[0][0];
        await act(async () => {
            options.onSaved('4');
            await vi.advanceTimersByTimeAsync(300);
        });
        expect(mocks.awarenessSet).toHaveBeenCalledWith('savedSequence', '4');
        expect(mocks.syncDraft).not.toHaveBeenCalled();
    });

    it('broadcasts saved title sequences through the same collaboration notification', async () => {
        await renderEditor();
        mocks.post.mockResolvedValueOnce({ sequence: '2' });
        fireEvent.change(screen.getByLabelText('Whiteboard title'), { target: { value: 'Renamed' } });
        fireEvent.blur(screen.getByLabelText('Whiteboard title'));
        await waitFor(() => expect(mocks.awarenessSet).toHaveBeenCalledWith('savedSequence', '2'));
        expect(mocks.awarenessSet).toHaveBeenCalledWith('titleSequence', '2');
        const checkpoint = mocks.post.mock.calls.find(call => call[0].endsWith('/checkpoint'))!;
        expect(mocks.flush.mock.invocationCallOrder[0]).toBeLessThan(mocks.post.mock.invocationCallOrder[0]!);
        expect(base64ToUint8Array(checkpoint[1].update)).toEqual(new Uint8Array([0, 0]));
        expect(checkpoint[1].title).toBe('Renamed');
    });

    it('does not use title blur to flush canvas changes ahead of the scheduled save', async () => {
        await renderEditor();
        mocks.durabilitySnapshot.mockReturnValue({ phase: 'dirty' });
        const title = screen.getByLabelText('Whiteboard title');
        fireEvent.change(title, { target: { value: 'Renamed' } });
        fireEvent.blur(title);
        expect(mocks.flush).not.toHaveBeenCalled();
        expect(mocks.post).not.toHaveBeenCalled();

        mocks.durabilitySnapshot.mockReturnValue({ phase: 'clean' });
        mocks.post.mockResolvedValueOnce({ sequence: '2' });
        fireEvent.blur(title);
        await waitFor(() => expect(mocks.awarenessSet).toHaveBeenCalledWith('titleSequence', '2'));
    });

    it('shows live remote title edits and relative cursors while hiding the local cursor', async () => {
        await renderEditor();
        expect(document.title).toBe('Board | Teddox');
        mocks.post.mockResolvedValue({ sequence: '2' });
        const { doc } = mocks.glideboardProps.mock.lastCall![0].collaboration;
        const { awareness } = mocks.providerConstruct.mock.lastCall![0];
        const remote = new Y.Doc();
        Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
        const remoteText = whiteboardTitle(remote, 'Board', 'unused');
        const remoteAwareness = new Awareness(remote);
        try {
            act(() => {
                remoteText.insert(0, 'Remote ');
                Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote));
            });
            const input = screen.getByLabelText('Whiteboard title') as HTMLInputElement;
            expect(input.value).toBe('Remote Board');
            expect(document.title).toBe('Remote Board | Teddox');
            act(() => {
                remoteAwareness.setLocalState({ user: { id: 'remote', name: 'Remote editor', color: '#aabbcc' }, titleSelection: {
                    anchor: Y.createRelativePositionFromTypeIndex(remoteText, 1),
                    head: Y.createRelativePositionFromTypeIndex(remoteText, 4),
                } });
                applyAwarenessUpdate(awareness, encodeAwarenessUpdate(remoteAwareness, [remoteAwareness.clientID]), 'remote');
                awareness.setLocalStateField('canvasCursor', { x: 10, y: 20 });
                input.focus(); input.setSelectionRange(2, 2); fireEvent.select(input);
            });
            expect(document.querySelector('.document-title-caret-label')?.textContent).toBe('Remote editor');
            expect(document.querySelectorAll('.document-title-caret-label')).toHaveLength(1);
            expect(awareness.getLocalState().canvasCursor).toBeNull();
            expect(awareness.getLocalState().titleSelection).toBeTruthy();
            fireEvent.blur(input);
            expect(awareness.getLocalState().titleSelection).toBeNull();
        } finally { remoteAwareness.destroy(); remote.destroy(); }
    });

    it('rebinds the title input and cursors when peer synchronization replaces its nested Y.Text', async () => {
        await renderEditor();
        mocks.post.mockResolvedValue({ sequence: '2' });
        const { doc } = mocks.glideboardProps.mock.lastCall![0].collaboration;
        const { awareness } = mocks.providerConstruct.mock.lastCall![0];
        const previous = doc.getMap('glideboard-meta').get(WHITEBOARD_TITLE_KEY);
        const remote = new Y.Doc();
        Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
        remote.getMap('glideboard-meta').set(WHITEBOARD_TITLE_KEY, new Y.Text('Peer title'));
        const remoteText = remote.getMap('glideboard-meta').get(WHITEBOARD_TITLE_KEY) as Y.Text;
        const remoteAwareness = new Awareness(remote);
        try {
            act(() => { Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote)); });
            expect(doc.getMap('glideboard-meta').get(WHITEBOARD_TITLE_KEY)).not.toBe(previous);
            const input = screen.getByLabelText('Whiteboard title') as HTMLInputElement;
            expect(input.value).toBe('Peer title');
            act(() => {
                remoteText.insert(remoteText.length, '!');
                Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote));
                remoteAwareness.setLocalState({ user: { name: 'Remote peer', color: '#aabbcc' }, titleSelection: {
                    anchor: Y.createRelativePositionFromTypeIndex(remoteText, 2),
                    head: Y.createRelativePositionFromTypeIndex(remoteText, 4),
                } });
                applyAwarenessUpdate(awareness, encodeAwarenessUpdate(remoteAwareness, [remoteAwareness.clientID]), 'remote');
            });
            expect(input.value).toBe('Peer title!');
            expect(document.querySelector('.document-title-caret-label')?.textContent).toBe('Remote peer');
            fireEvent.change(input, { target: { value: 'Our peer title!' } });
            Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
            expect(remoteText.toString()).toBe('Our peer title!');
            fireEvent.blur(input);
            await waitFor(() => expect(mocks.post).toHaveBeenCalledWith(expect.stringContaining('/checkpoint'),
                expect.objectContaining({ title: 'Our peer title!' }), expect.any(String), expect.any(AbortSignal)));
        } finally { remoteAwareness.destroy(); remote.destroy(); }
    });

    it('shares an in-flight reconciliation across reconnect events', async () => {
        await renderEditor();
        let finish!: (value: unknown) => void;
        mocks.syncDraft.mockImplementationOnce((_base, previous) => new Promise(resolve => { finish = () => resolve({ ...previous, readOnly: false }); }));
        await act(async () => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')); });
        expect(mocks.syncDraft).toHaveBeenCalledTimes(1);
        await act(async () => finish(undefined));
    });

    it('finishes reconciliation before taking the publish edit lock', async () => {
        await renderEditor();
        let finish!: () => void;
        mocks.syncDraft.mockImplementationOnce((_base, previous) => new Promise(resolve => { finish = () => resolve({ ...previous, readOnly: false }); }));
        fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
        expect(mocks.prepareForCapture).not.toHaveBeenCalled();
        await act(async () => finish());
        await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
        expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it('publishes identical content despite observer-time cleanup byte differences', async () => {
        const doc = new Y.Doc();
        const records = doc.getMap('records');
        let captured: Uint8Array = new Uint8Array();
        records.observeDeep(() => { captured = Y.encodeStateAsUpdate(doc); });
        records.set('shape', new Y.Map([['x', 1]]));
        records.delete('shape');
        const serverState = Y.encodeStateAsUpdate(doc);
        const hash = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
        expect(hash(captured)).not.toBe(hash(serverState));
        mocks.digest.mockImplementation(async bytes => hash(bytes));
        const capturedTarget = { ...target, yjs: { ...target.yjs, stateDigest: hash(captured) } };
        mocks.captureProjectionTarget.mockResolvedValue(capturedTarget);
        mocks.getCapturedState.mockResolvedValue(captured);
        mocks.loadDraft.mockResolvedValue({ state: serverState, cache: {}, manifest: { title: 'Board', headSequence: '662', restoreGeneration: '0' } });
        await renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
        expect(mocks.post.mock.calls[0][1].sequence).toBe('662');
        expect(mocks.getCapturedState).toHaveBeenCalledWith(capturedTarget);
        expect(mocks.createPublishPreview).toHaveBeenCalledTimes(1);
        expect(mocks.release).toHaveBeenCalledTimes(1);
        doc.destroy();
    });

    it('still blocks publishing when captured content is missing from the saved draft', async () => {
        const doc = new Y.Doc(); doc.getMap('records').set('unsaved', true);
        mocks.getCapturedState.mockResolvedValue(Y.encodeStateAsUpdate(doc));
        mocks.digest.mockImplementation(async bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex'));
        await renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('does not match the saved draft'));
        expect(mocks.post).not.toHaveBeenCalled();
        expect(mocks.createPublishPreview).not.toHaveBeenCalled();
        expect(mocks.release).toHaveBeenCalledTimes(1);
        doc.destroy();
    });

    it('still blocks when the checkpoint changes during every preview capture', async () => {
        let revision = 1;
        mocks.createPublishPreview.mockImplementation(async () => {
            revision++;
            mocks.captureProjectionTarget.mockResolvedValue({ storeRevision: revision, yjs: { transactionSequence: revision, stateDigest: `sha256:changed-${revision}` } });
            return { svg: '<svg />' };
        });
        await renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('changed while generating the preview'));
        expect(mocks.post).not.toHaveBeenCalled();
        expect(mocks.createPublishPreview).toHaveBeenCalledTimes(3);
        expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it('binds asset storage to the board session and preserves it while editing', async () => {
        await renderEditor();
        const props = mocks.glideboardProps.mock.lastCall![0];
        expect(props.preferencesKey).toBe(JSON.stringify(['space-1:page-1', 'user-1']));
        expect(props.assetStorage.commitOrder).toBe('before-document');
        expect(props.assetResolutionContext).toEqual({ documentId: 'v2:space-1:page-1' });
        expect(mocks.assetConstruct).toHaveBeenCalledExactlyOnceWith({ spaceId: 'space-1', pageId: 'page-1', signal: expect.any(AbortSignal) });

        fireEvent.change(screen.getByLabelText('Whiteboard title'), { target: { value: 'New title' } });

        expect(mocks.glideboardProps.mock.lastCall![0].assetStorage).toBe(props.assetStorage);
        expect(mocks.glideboardProps.mock.lastCall![0].assetResolutionContext).toBe(props.assetResolutionContext);
        expect(mocks.assetConstruct).toHaveBeenCalledTimes(1);
    });

    it('aborts and disposes old asset storage before opening another board', async () => {
        const editor = await renderEditor();
        const previousSignal = mocks.assetConstruct.mock.calls[0][0].signal as AbortSignal;
        editor.rerender(<WhiteboardEditorV2 slug={['space-2', 'page-2']} />);
        await waitFor(() => expect(screen.getByTestId('glideboard').getAttribute('data-asset-context')).toBe('v2:space-2:page-2'));
        expect(mocks.glideboardProps.mock.lastCall![0].preferencesKey).toBe(JSON.stringify(['space-2:page-2', 'user-1']));

        expect(previousSignal.aborted).toBe(true);
        expect(mocks.assetDispose).toHaveBeenCalledTimes(1);
        expect(mocks.assetConstruct).toHaveBeenLastCalledWith({ spaceId: 'space-2', pageId: 'page-2', signal: expect.any(AbortSignal) });
        const nextSignal = mocks.assetConstruct.mock.lastCall![0].signal as AbortSignal;
        expect(nextSignal.aborted).toBe(false);
        editor.unmount();
        expect(nextSignal.aborted).toBe(true);
        expect(mocks.assetDispose).toHaveBeenCalledTimes(2);
    });

    it.each(['unmount', 'replace'] as const)('does not start a stale session when journal hydration completes after %s', async action => {
        let finishRecovery!: (value: unknown[]) => void;
        mocks.readRecovery.mockReturnValueOnce(new Promise<unknown[]>(resolve => { finishRecovery = resolve; }));
        const editor = render(<WhiteboardEditorV2 slug={['space-1', 'page-1']} />);
        await waitFor(() => expect(mocks.readRecovery).toHaveBeenCalledTimes(1));
        expect(mocks.providerConstruct).not.toHaveBeenCalled();

        if (action === 'unmount') editor.unmount();
        else {
            editor.rerender(<WhiteboardEditorV2 slug={['space-2', 'page-2']} />);
            await waitFor(() => expect(screen.getByTestId('glideboard').getAttribute('data-asset-context')).toBe('v2:space-2:page-2'));
        }
        await act(async () => finishRecovery([]));

        const expectedSessions = action === 'unmount' ? 0 : 1;
        expect(mocks.providerConstruct).toHaveBeenCalledTimes(expectedSessions);
        expect(mocks.durabilityConstruct).toHaveBeenCalledTimes(expectedSessions);
        expect(mocks.assetConstruct).toHaveBeenCalledTimes(expectedSessions);
        expect(mocks.assetConstruct.mock.calls.every(([options]) => options.pageId === 'page-2' && !options.signal.aborted)).toBe(true);
    });

    it('waits for asset insertion before settling, checkpointing, and publishing', async () => {
        let finishUploads!: (fence: { reason: string; release: () => void }) => void;
        mocks.prepareForCapture.mockReturnValueOnce(new Promise(resolve => { finishUploads = resolve; }));
        await renderEditor();

        fireEvent.click(screen.getByRole('button', { name: 'Publish' }));

        await waitFor(() => expect(mocks.prepareForCapture).toHaveBeenCalledWith('publish', { signal: expect.any(AbortSignal) }));
        expect(screen.getByTestId('glideboard').getAttribute('data-readonly')).toBe('false');
        expect(mocks.settleActiveEdit).not.toHaveBeenCalled();
        expect(mocks.flush).not.toHaveBeenCalled();
        expect(mocks.post).not.toHaveBeenCalled();

        await act(async () => finishUploads({ reason: 'publish', release: mocks.release }));

        await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
        expect(mocks.settleActiveEdit).toHaveBeenCalledWith('commit');
        expect(mocks.flush).toHaveBeenCalledWith();
        expect(mocks.createPublishPreview).toHaveBeenCalledWith(expect.anything(), { target });
        expect(mocks.post.mock.calls[0][3]).toBe(mocks.assetConstruct.mock.calls[0][0].signal);
        expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it('shows a preparation failure and allows close to retry without leaking a fence', async () => {
        mocks.prepareForCapture.mockRejectedValueOnce(new Error('Image upload failed'));
        await renderEditor();

        fireEvent.click(screen.getByRole('button', { name: 'Publish' }));

        await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Image upload failed'));
        expect(mocks.release).not.toHaveBeenCalled();
        expect(mocks.captureProjectionTarget).not.toHaveBeenCalled();
        expect(mocks.post).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Close' }));

        await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/space/space-1/view/page-1'));
        expect(mocks.prepareForCapture).toHaveBeenLastCalledWith('close', { signal: expect.any(AbortSignal) });
        expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it('retries the same publish payload without waiting for newer uploads or recapturing', async () => {
        mocks.post.mockRejectedValueOnce(new Error('Publish response lost'));
        await renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Publish response lost'));
        const originalRequest = mocks.post.mock.calls[0];

        fireEvent.click(screen.getByRole('button', { name: 'Retry publish' }));

        await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
        expect(mocks.post.mock.calls[1]).toEqual(originalRequest);
        expect(mocks.post.mock.calls[1][1]).toBe(originalRequest[1]);
        expect(mocks.prepareForCapture).toHaveBeenCalledTimes(1);
        expect(mocks.createPublishPreview).toHaveBeenCalledTimes(1);
        expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it('aborts the pending asset wait when the editor session unmounts', async () => {
        mocks.prepareForCapture.mockImplementationOnce((_reason, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }));
        const editor = await renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        const signal = mocks.prepareForCapture.mock.calls[0][1].signal as AbortSignal;

        await act(async () => editor.unmount());

        expect(signal.aborted).toBe(true);
        expect(mocks.captureProjectionTarget).not.toHaveBeenCalled();
        expect(mocks.navigate).not.toHaveBeenCalled();
    });

    it('does not publish a preview completed after switching boards', async () => {
        let finishPreview!: (preview: { svg: string }) => void;
        mocks.createPublishPreview.mockReturnValueOnce(new Promise(resolve => { finishPreview = resolve; }));
        const editor = await renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(mocks.createPublishPreview).toHaveBeenCalledTimes(1));

        editor.rerender(<WhiteboardEditorV2 slug={['space-2', 'page-2']} />);
        await waitFor(() => expect(screen.getByTestId('glideboard').getAttribute('data-asset-context')).toBe('v2:space-2:page-2'));
        await act(async () => finishPreview({ svg: '<svg />' }));

        expect(mocks.post).not.toHaveBeenCalled();
        expect(mocks.release).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('button', { name: 'Publish' }).hasAttribute('disabled')).toBe(false);
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('does not carry an ambiguous publication retry into another board', async () => {
        mocks.post.mockRejectedValueOnce(new Error('Publish response lost'));
        const editor = await renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Publish response lost'));
        const originalKey = mocks.post.mock.calls[0][2];

        editor.rerender(<WhiteboardEditorV2 slug={['space-2', 'page-2']} />);
        await waitFor(() => expect(screen.getByTestId('glideboard').getAttribute('data-asset-context')).toBe('v2:space-2:page-2'));
        fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));

        expect(mocks.post.mock.calls[1][0]).toContain('/space/space-2/whiteboard/page-2/publish');
        expect(mocks.post.mock.calls[1][2]).not.toBe(originalKey);
        expect(mocks.prepareForCapture).toHaveBeenCalledTimes(2);
    });

    it('warns before unloading a clean document while an asset operation is pending', async () => {
        await renderEditor();
        const cleanUnload = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(cleanUnload);
        expect(cleanUnload.defaultPrevented).toBe(false);

        mocks.getPendingAssetCount.mockReturnValue(1);
        const pendingUnload = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(pendingUnload);
        expect(pendingUnload.defaultPrevented).toBe(true);

        mocks.getPendingAssetCount.mockReturnValue(0);
        const finishedUnload = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(finishedUnload);
        expect(finishedUnload.defaultPrevented).toBe(false);
    });
});
