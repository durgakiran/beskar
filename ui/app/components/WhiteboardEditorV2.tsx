import { workspaceMutationSucceeded } from 'app/core/http/workspaceQueries';
import WhiteboardHistoryV2 from './WhiteboardHistoryV2';
import { EditorPresence, type Collaborator } from 'app/core/editor/collaborators/EditorPresence';
import { DocumentTitle, updateTitle } from 'app/core/editor/textarea/DocumentTitle';
import { whiteboardTitle, WHITEBOARD_TITLE_KEY } from 'app/core/whiteboard/v2/collaborativeTitle';
import { uint8ArrayToBase64 } from 'app/core/utils/base64';
import './documentEditor.css';
import './whiteboardTitle.css';
import "@durgakiran/glideboard/styles.css";
import { matchesPublishedState } from 'app/core/whiteboard/v2/publishState';
import { loadDraft, syncDraft } from 'app/core/whiteboard/v2/replay';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Flex, Spinner, Text } from '@radix-ui/themes';
import { useNavigate } from 'react-router-dom';
import * as Y from 'yjs';
import { WebrtcProvider } from 'y-webrtc';
import { createPublishPreview, safeAwarenessEntries, type GlideboardHandle, type GlideboardCollaborationConfig, type GlideboardPreferenceStorage } from '@durgakiran/glideboard';
import { getSignalingUrl } from 'app/core/signaling';
import { getApiV1Base } from 'app/core/http/apiBase';
import { useWhiteboardSwipeGuard } from 'app/core/whiteboard/useWhiteboardSwipeGuard';
import { useBrowserTabTitle } from 'app/core/hooks/useBrowserTabTitle';
import { IncrementalCheckpointSession, SERVER_REPLAY_ORIGIN } from 'app/core/whiteboard/v2/IncrementalCheckpointSession';
import { IncrementalRecoveryJournal } from 'app/core/whiteboard/v2/IncrementalRecoveryJournal';
import { IndexedDbYjsRecoveryAdapter } from 'app/core/whiteboard/durability/IndexedDbYjsRecoveryAdapter';
import type { DurabilityStatus, RecoveryWrite } from 'app/core/whiteboard/durability/types';
import { WhiteboardAssetHttpAdapterV2 } from 'app/core/whiteboard/v2/WhiteboardAssetHttpAdapterV2';
import { boardUrl, jsonRequest, post, sequence, WhiteboardApiError, type PublishedBoard } from 'app/core/whiteboard/v2/api';
import { whiteboardPreferenceStorage } from 'app/core/whiteboard/v2/preferenceStorage';
import { includeCanvasBackground } from 'app/core/whiteboard/canvas/canvas-background.js';
import { WhiteboardCanvas } from 'app/core/whiteboard/canvas/WhiteboardCanvas';

type Rename = { title: string; key: string };
interface Session {
    doc: Y.Doc;
    signal: AbortSignal;
    provider: WebrtcProvider;
    durability: IncrementalCheckpointSession;
    user: { id: string; name: string; color: string };
    preferencesKey: string;
    preferenceStorage: GlideboardPreferenceStorage;
    collaboration: GlideboardCollaborationConfig;
    assetStorage: WhiteboardAssetHttpAdapterV2;
    assetResolutionContext: { documentId: string };
    sync: () => ReturnType<typeof syncDraft>;
    saveTitle: (force?: boolean) => Promise<void>;
}

export default function WhiteboardEditorV2({ slug }: { slug: string[] }) {
    const [space, page] = slug;
    const base = boardUrl(space, page);
    const navigate = useNavigate();
    const [session, setSession] = useState<Session | null>(null);
    const [titleText, setTitleText] = useState<Y.Text | null>(null);
    const [title, setTitle] = useState('');
    useBrowserTabTitle(session?.signal.aborted === false ? title : undefined, session ? 'Untitled Whiteboard' : 'Edit Whiteboard');
    const activeSession = useRef<Session | null>(null);
    const swipeGuardRef = useWhiteboardSwipeGuard();
    const [board, setBoard] = useState<GlideboardHandle | null>(null);
    const [status, setStatus] = useState<DurabilityStatus | null>(null);
    const pendingTitle = useRef<Rename | null>(null);
    const [titlePending, setTitlePending] = useState(false);
    const [error, setError] = useState('');
    const [syncError, setSyncError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const [accessDenied, setAccessDenied] = useState(false);
    const [loadAttempt, setLoadAttempt] = useState(0);
    const busyRef = useRef(false);
    const [peers, setPeers] = useState<Collaborator[]>([]);
    const pendingPublish = useRef<{ key: string; body: unknown } | null>(null);
    const titleStorage = useRef('');
    const boardRef = useCallback((handle: GlideboardHandle | null) => setBoard(handle), []);

    useEffect(() => {
        const abort = new AbortController();
        let active = true;
        let owned: Session | null = null;
        let recovery: IndexedDbYjsRecoveryAdapter | null = null;
        let journal: IncrementalRecoveryJournal | null = null;
        let durability: IncrementalCheckpointSession | null = null;
        let doc: Y.Doc | null = null;
        let timer: ReturnType<typeof setInterval> | undefined;
        let unsubscribe: (() => void) | undefined;
        let notificationTimer: ReturnType<typeof setTimeout> | undefined;
        let titleTimer: ReturnType<typeof setInterval> | undefined;
        let stopTitle: (() => void) | undefined;
        activeSession.current = null; pendingPublish.current = null; busyRef.current = false;
        setSession(null); setBoard(null); setBusy(false); setError(''); setSyncError(''); setAccessDenied(false);
        const start = async () => {
            const user = await jsonRequest<{ id: string; name: string }>(`${getApiV1Base()}/profile/details`, { signal: abort.signal });
            const spaceUrl = `${getApiV1Base()}/space/${encodeURIComponent(space)}/details`;
            const [loaded, spaceDetails] = await Promise.all([
                loadDraft(base, abort.signal),
                jsonRequest<{ archivedAt?: string | null }>(spaceUrl, { signal: abort.signal }),
            ]);
            if (!active) return;
            doc = new Y.Doc();
            Y.applyUpdate(doc, loaded.state);
            // Separate actors and browser tabs so acknowledging one tab cannot clear another's offline recovery.
            let tabId = sessionStorage.getItem('beskar:whiteboard-tab');
            if (!tabId) { tabId = crypto.randomUUID(); sessionStorage.setItem('beskar:whiteboard-tab', tabId); }
            const generation = loaded.manifest.restoreGeneration ?? '0';
            sequence(generation);
            const generationSuffix = generation === '0' ? '' : `:restore:${generation}`;
            const room = `v2:${space}:${page}${generationSuffix}`;
            const sessionKey = `${base}:${user.id}:${tabId}${generationSuffix}`;
            titleStorage.current = `${sessionKey}:title`;
            const storedTitle = localStorage.getItem(titleStorage.current);
            pendingTitle.current = storedTitle ? { title: JSON.parse(storedTitle).title, key: crypto.randomUUID() } : null;
            setTitlePending(Boolean(pendingTitle.current));
            journal = new IncrementalRecoveryJournal(sessionKey);
            const recovered = await journal.read();
            if (!active) return;
            for (const update of recovered) Y.applyUpdate(doc, update.bytes);
            let announceSaved: (saved: string) => void = () => {};
            let legacy: RecoveryWrite | null;
            recovery = new IndexedDbYjsRecoveryAdapter(sessionKey, page);
            const legacyRecovery = recovery;
            const incremental = new IncrementalCheckpointSession({
                doc, base, draftId: page, restoreGeneration: generation, durableRevision: loaded.manifest.headSequence,
                journal, recovered, signal: abort.signal, onSaved: saved => announceSaved(saved),
                onDrained: async () => {
                    if (legacy) {
                        await legacyRecovery.clearThrough(legacy);
                        legacy = null;
                    }
                },
            });
            durability = incremental;
            // The journal listens while older recovery snapshots are applied,
            // so their actual changes enter the new save queue before cleanup.
            legacy = await recovery.hydrate(doc);
            if (!active) return;
            const metadata = doc.getMap('glideboard-meta');
            let sharedTitle = whiteboardTitle(doc, loaded.manifest.title, `${room}:${loaded.manifest.baseSnapshot?.id ?? loaded.manifest.headSequence}`);
            if (pendingTitle.current) updateTitle(sharedTitle, pendingTitle.current.title, 'whiteboard-title-recovery');
            setTitleText(sharedTitle);
            setTitle(sharedTitle.toString());
            const onTitleChange = () => {
                // A peer's bootstrap may replace the nested map entry. Never
                // save edits/removal events from the superseded text object.
                if (!active || metadata.get(WHITEBOARD_TITLE_KEY) !== sharedTitle) return;
                const title = sharedTitle.toString();
                setTitle(title);
                pendingTitle.current = { title, key: crypto.randomUUID() };
                setTitlePending(true);
                try { localStorage.setItem(titleStorage.current, JSON.stringify(pendingTitle.current)); }
                catch { setError('Local title recovery is unavailable. Keep this tab open until the title is saved.'); }
            };
            const rebindTitle = () => {
                const next = metadata.get(WHITEBOARD_TITLE_KEY);
                if (!(next instanceof Y.Text) || next === sharedTitle) return;
                sharedTitle.unobserve(onTitleChange);
                sharedTitle = next;
                sharedTitle.observe(onTitleChange);
                setTitleText(sharedTitle);
                onTitleChange();
            };
            sharedTitle.observe(onTitleChange);
            metadata.observe(rebindTitle);
            stopTitle = () => {
                metadata.unobserve(rebindTitle);
                sharedTitle.unobserve(onTitleChange);
            };
            // Canvas autosave may have persisted the CRDT before the separate
            // title metadata request completed in a tab that subsequently closed.
            if (sharedTitle.toString().trim() !== loaded.manifest.title) onTitleChange();
            const provider = new WebrtcProvider(room, doc, { signaling: [getSignalingUrl()], filterBcConns: false });
            let announcedSequence = sequence(loaded.manifest.headSequence);
            announceSaved = (saved: string) => {
                if (!active) return;
                announcedSequence = sequence(saved) > announcedSequence ? sequence(saved) : announcedSequence;
                provider.awareness.setLocalStateField('savedSequence', announcedSequence.toString());
            };
            let archived = Boolean(spaceDetails.archivedAt);
            let paused = archived;
            if (archived) { provider.disconnect(); setAccessDenied(true); setSyncError('This space is archived and read-only.'); }
            let verified = loaded;
            let syncing: ReturnType<typeof syncDraft> | null = null;
            let renaming: Promise<void> | null = null;
            const saveTitle = (force = false): Promise<void> => {
                if (renaming) return renaming.then(() => saveTitle(force));
                const change = pendingTitle.current;
                if (!change) return Promise.resolve();
                if (!force && incremental.getSnapshot().phase !== 'clean') return Promise.resolve();
                const normalized = change.title.trim();
                if (!normalized || [...normalized].length > 255 || normalized.includes('\0')) return Promise.reject(new Error('Title must contain 1–255 characters.'));
                // Background title saves wait for the journal's scheduled checkpoint.
                renaming = incremental.flush().then(() => post<{ sequence: string }>(`${base}/checkpoint`, {
                    updateEncoding: 'yjs-update-v1', update: uint8ArrayToBase64(new Uint8Array([0, 0])),
                    title: normalized, restoreGeneration: generation,
                }, change.key, abort.signal)).then(receipt => {
                    workspaceMutationSucceeded('POST', `editor/space/${encodeURIComponent(space)}/whiteboard/${encodeURIComponent(page)}/checkpoint`, { title: normalized });
                    if (pendingTitle.current === change) {
                        pendingTitle.current = null;
                        localStorage.removeItem(titleStorage.current);
                        if (active) setTitlePending(false);
                    }
                    provider.awareness.setLocalStateField('titleSequence', receipt.sequence);
                    announceSaved(receipt.sequence);
                }).finally(() => { renaming = null; });
                return renaming.then(() => pendingTitle.current ? saveTitle(force) : undefined);
            };
            const sync = () => {
                if (syncing) return syncing;
                syncing = syncDraft(base, verified, abort.signal).then(next => {
                    if (!active) throw new Error('Editor closed');
                    if ((next.manifest.restoreGeneration ?? '0') !== generation) {
                        provider.disconnect(); setAccessDenied(true);
                        pendingPublish.current = null;
                        setNotice('The draft was restored. Loaded the restored version; previous local recovery is retained separately.');
                        setLoadAttempt(n => n + 1);
                        throw new WhiteboardApiError(409, 'WHITEBOARD_RESTORED', 'The draft was restored. Reloading…');
                    }
                    const nextArchived = next.readOnly;
                    archived = nextArchived;
                    if (archived !== paused) {
                        paused = archived;
                        setAccessDenied(paused);
                        if (paused) provider.disconnect();
                        else { provider.connect(); void incremental.retryPending().catch(() => {}); }
                    }
                    setSyncError(archived ? 'This space is archived and read-only.' : '');
                    if (next.state !== verified.state) {
                        // If a peer update had missing dependencies, applying
                        // the server state can also integrate that unsaved update.
                        const unresolved = doc!.store.pendingStructs || doc!.store.pendingDs;
                        Y.applyUpdate(doc!, next.state, unresolved ? undefined : SERVER_REPLAY_ORIGIN);
                    }
                    verified = next;
                    return next;
                }).catch(e => {
                    if (active && e instanceof WhiteboardApiError && ([401, 403, 404].includes(e.status) || ['SPACE_ARCHIVED', 'WHITEBOARD_RESTORED'].includes(e.code))) {
                        paused = true; provider.disconnect(); setAccessDenied(true);
                    }
                    throw e;
                }).finally(() => { syncing = null; });
                return syncing;
            };
            const syncHandlers = new Map<(synced: boolean) => void, (event: { synced: boolean }) => void>();
            const boardProvider = {
                awareness: provider.awareness,
                // Database hydration is complete; readiness must not require an online peer.
                synced: true,
                on(event: 'sync' | 'synced', handler: (synced: boolean) => void) {
                    if (event !== 'synced') return;
                    const wrapped = (value: { synced: boolean }) => handler(value.synced);
                    syncHandlers.set(handler, wrapped); provider.on('synced', wrapped);
                },
                off(event: 'sync' | 'synced', handler: (synced: boolean) => void) {
                    const wrapped = syncHandlers.get(handler);
                    if (event === 'synced' && wrapped) { provider.off('synced', wrapped); syncHandlers.delete(handler); }
                },
            };
            const collaborationUser = { ...user, color: '#7c6ee6' };
            provider.awareness.setLocalStateField('user', collaborationUser);
            const boardIdentity = `v2:${space}:${page}`;
            const assetStorage = new WhiteboardAssetHttpAdapterV2({ spaceId: space, pageId: page, signal: abort.signal });
            owned = { doc, signal: abort.signal, provider, durability: incremental, user: collaborationUser, sync, saveTitle,
                preferencesKey: JSON.stringify([`${space}:${page}`, user.id]),
                preferenceStorage: whiteboardPreferenceStorage(space, page, user.id),
                assetStorage, assetResolutionContext: { documentId: boardIdentity },
                collaboration: { doc, provider: boardProvider, user: collaborationUser, boardIdentity, bootstrapRevision: loaded.manifest.headSequence, checkpointOnDemand: true } };
            unsubscribe = incremental.subscribeStatus(() => {
                if (!active) return;
                const next = incremental.getSnapshot();
                setStatus(next);
                if (next.error instanceof WhiteboardApiError && ([401, 403, 404].includes(next.error.status) || ['SPACE_ARCHIVED', 'WHITEBOARD_RESTORED'].includes(next.error.code))) {
                    paused = true; provider.disconnect(); setAccessDenied(true);
                }
            });
            const backgroundSync = () => {
                if (!active || !navigator.onLine || busyRef.current) return;
                void sync().catch(e => {
                    if (!active) return;
                    setSyncError(e.message);
                    if (e instanceof WhiteboardApiError && ([401, 403, 404].includes(e.status) || ['SPACE_ARCHIVED', 'WHITEBOARD_RESTORED'].includes(e.code))) {
                        paused = true; provider.disconnect(); setAccessDenied(true);
                    }
                });
            };
            let visiblePeers: Collaborator[] = [];
            const updatePeers = () => {
                if (!active) return;
                const states = provider.awareness.getStates();
                const peersById = new Map<string, Collaborator>();
                for (const { user } of safeAwarenessEntries(states)) {
                    if (!peersById.has(user.id)) peersById.set(user.id, user);
                }
                const peers = [...peersById.values()];
                // Cursor motion emits awareness changes too. Render only when the roster changes.
                if (peers.length !== visiblePeers.length || peers.some(({ id, name, color }, index) => {
                    const previous = visiblePeers[index];
                    return id !== previous.id || name !== previous.name || color !== previous.color;
                })) {
                    visiblePeers = peers;
                    setPeers(peers);
                }
                const newer = [...states.entries()].some(([client, value]) => {
                    if (client === provider.awareness.clientID) return false;
                    const saved = value.savedSequence ?? value.titleSequence;
                    if (typeof saved !== 'string') return false;
                    try { return sequence(saved) > sequence(verified.manifest.headSequence); } catch { return false; }
                });
                if (newer && !notificationTimer) notificationTimer = setTimeout(() => {
                    if (syncing) {
                        // A notification may refer to a save newer than this replay's fixed head.
                        void syncing.then(() => {
                            notificationTimer = undefined;
                            updatePeers();
                        }, () => { notificationTimer = undefined; });
                    } else {
                        notificationTimer = undefined;
                        backgroundSync();
                    }
                }, 300);
            };
            provider.awareness.on('change', updatePeers);
            updatePeers();
            // Keep title autosave independent of the infrequent server status check.
            titleTimer = setInterval(() => {
                if (!navigator.onLine || busyRef.current || paused) return;
                void saveTitle().catch(e => { if (active) setSyncError(e.message); });
            }, 10000);
            timer = setInterval(() => {
                if (document.visibilityState === 'visible') backgroundSync();
            }, 60000);
            if (active) { activeSession.current = owned; setSession(owned); setStatus(incremental.getSnapshot()); }
        };
        void start().catch(e => { if (active) setError(e.message); });
        return () => {
            active = false; stopTitle?.(); abort.abort(); clearInterval(timer); clearInterval(titleTimer); clearTimeout(notificationTimer); unsubscribe?.();
            if (activeSession.current === owned) activeSession.current = null;
            void owned?.assetStorage.dispose();
            owned?.provider.disconnect();
            owned?.provider.destroy();
            owned?.provider.awareness.destroy();
            const closeLocal = async () => {
                try {
                    if (durability) await durability.dispose();
                    else await journal?.close();
                } finally { await recovery?.dispose(); }
            };
            void closeLocal().catch(() => {});
            doc?.destroy();
        };
    }, [base, page, space, loadAttempt]);

    useEffect(() => {
        if (!session || !board || session.signal.aborted || activeSession.current !== session) return;
        return session.durability.attach(board.checkpoints);
    }, [session, board]);
    useEffect(() => {
        const unload = (event: BeforeUnloadEvent) => {
            if (session?.durability.getSnapshot().phase !== 'clean' || pendingTitle.current
                || (board?.getPendingAssetCount() ?? 0) > 0) {
                event.preventDefault();
                event.returnValue = '';
            }
        };
        const reconnect = () => {
            if (!session || session.signal.aborted || activeSession.current !== session || !navigator.onLine || busyRef.current) return;
            void Promise.all([session.saveTitle(), session.sync(), session.durability.retryPending()]).catch(e => {
                if (!session.signal.aborted && activeSession.current === session) setSyncError(e.message);
            });
        };
        const visible = () => { if (document.visibilityState === 'visible') reconnect(); };
        window.addEventListener('beforeunload', unload);
        window.addEventListener('online', reconnect);
        window.addEventListener('focus', reconnect);
        document.addEventListener('visibilitychange', visible);
        return () => { window.removeEventListener('beforeunload', unload); window.removeEventListener('online', reconnect); window.removeEventListener('focus', reconnect); document.removeEventListener('visibilitychange', visible); };
    }, [session, board]);

    const run = async (publish: boolean) => {
        if (!session || !board || busyRef.current) return;
        if (accessDenied) { if (!publish) navigate(`/space/${space}/view/${page}`); return; }
        const isCurrentSession = () => activeSession.current === session && !session.signal.aborted;
        const requireCurrentSession = () => {
            if (!isCurrentSession()) throw new DOMException('Whiteboard session closed', 'AbortError');
        };
        busyRef.current = true; setBusy(true); setError(''); setNotice('');
        let fence: Awaited<ReturnType<GlideboardHandle['prepareForCapture']>> | undefined;
        try {
            if (publish && pendingPublish.current) {
                // Replay the original immutable snapshot, regardless of newer edits or uploads.
                await post(`${base}/publish`, pendingPublish.current.body, pendingPublish.current.key, session.signal);
                requireCurrentSession();
                pendingPublish.current = null;
                setNotice('Published successfully.');
                return;
            }
            // Finish network reconciliation while canvas edits are still permitted.
            if (publish) {
                const current = await session.sync();
                requireCurrentSession();
                if (current.readOnly) throw new Error('This space is archived and read-only.');
            }
            // Upload completion needs to insert records before the mutation fence is acquired.
            fence = await board.prepareForCapture(publish ? 'publish' : 'close', { signal: session.signal });
            requireCurrentSession();
            await board.settleActiveEdit('commit');
            requireCurrentSession();
            await session.saveTitle(true);
            await session.durability.flush();
            requireCurrentSession();
            if (!publish) { navigate(`/space/${space}/view/${page}`); return; }
            // Other editors may have saved changes this tab has not seen yet. Preview a verified server boundary.
            let publishMismatch: 'server' | 'preview' = 'server';
            for (let attempt = 0; attempt < 3; attempt++) {
                const server = await session.sync();
                if (server.readOnly) throw new Error('This space is archived and read-only.');
                const target = await board.captureProjectionTarget();
                requireCurrentSession();
                const capturedState = await session.durability.getCapturedState(target);
                const matchesServer = await matchesPublishedState(capturedState, server.state);
                requireCurrentSession();
                if (!matchesServer) {
                    publishMismatch = 'server';
                    await session.durability.flush();
                    continue;
                }
                const preview = await createPublishPreview({
                    exportSvg: async options => includeCanvasBackground(await board.exportSvg(options),
                        board.getPages().find(page => page.id === board.getActivePageId())),
                }, { target });
                const after = await board.captureProjectionTarget();
                requireCurrentSession();
                if (after.yjs.stateDigest !== target.yjs.stateDigest) { publishMismatch = 'preview'; continue; }
                pendingPublish.current = { key: crypto.randomUUID(), body: { sequence: server.manifest.headSequence, preview } };
                await post<PublishedBoard>(`${base}/publish`, pendingPublish.current.body, pendingPublish.current.key, session.signal);
                requireCurrentSession();
                pendingPublish.current = null;
                setNotice('Published successfully.');
                return;
            }
            throw new Error(publishMismatch === 'server' ? 'The editor state does not match the saved draft after synchronization. Please retry publishing.' : 'The board changed while generating the preview. Please retry publishing once edits settle.');
        } catch (e) { if (isCurrentSession()) setError(e instanceof Error ? e.message : 'Unable to save whiteboard'); }
        finally { fence?.release(); if (isCurrentSession()) { busyRef.current = false; setBusy(false); } }
    };

    if (!session) return <Flex direction="column" align="center" gap="3" p="5">{error ? <><Text role="alert">{error}</Text><Button onClick={() => setLoadAttempt(n => n + 1)}>Retry</Button></> : <Spinner />}</Flex>;
    return <div ref={swipeGuardRef} style={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Flex align="center" wrap="wrap" flexShrink="0" gap="3" px="4" py="3" style={{ borderBottom: '1px solid #ddd' }}>
            {titleText && <DocumentTitle text={titleText} awareness={session.provider.awareness} label="Whiteboard title" cursorField="canvasCursor"
                className="whiteboard-title" disabled={busy || accessDenied}
                onBlur={() => { void session.saveTitle().catch(e => setError(e.message)); }} />}
            <Text size="1" role="status">{titlePending ? 'Title unsaved' : status?.phase === 'clean' ? 'Saved' : status?.phase === 'saving' ? 'Saving…' : status?.phase === 'offline' ? 'Saved locally' : status?.phase === 'dirty' ? 'Unsaved' : 'Save error'}</Text>
            {!accessDenied && <EditorPresence collaborators={peers} />}
            <WhiteboardHistoryV2 key={session.doc.guid} spaceId={space} pageId={page} signal={session.signal} canRestore={!accessDenied && !busy}
                onRestored={() => {
                    if (activeSession.current !== session || session.signal.aborted) return;
                    pendingPublish.current = null; setLoadAttempt(n => n + 1);
                }} />
            <Button onClick={() => void run(true)} disabled={busy || !board || accessDenied}>{pendingPublish.current ? 'Retry publish' : 'Publish'}</Button>
            <Button variant="soft" onClick={() => void run(false)} disabled={busy || !board}>Close</Button>
        </Flex>
        {error || syncError || status?.error ? <Text role="alert" color="red" size="2" mx="4">{error || syncError || status?.error?.message}</Text> : null}
        {notice ? <Text role="status" color="green" size="2" mx="4">{notice}</Text> : null}
        <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
            <WhiteboardCanvas boardRef={boardRef} key={session.doc.guid} sessionKey={session.doc.guid} preferencesKey={session.preferencesKey}
                collaboration={session.collaboration} preferenceStorage={session.preferenceStorage} assetStorage={session.assetStorage}
                assetResolutionContext={session.assetResolutionContext} readOnly={accessDenied} />
        </div>
    </div>;
}
