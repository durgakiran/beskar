import type {
  GlideAsset,
  GlideDocument,
  GlidePlugin,
  GlidePage,
  FreehandShape,
  LoadReport,
  PageId,
  ShapeId,
  Vec2,
  AssetMaterializer,
  AssetPlacementCallbacks,
  AssetPlacementSelection,
  AssetResolutionContext,
  PortableAssetMaterialization,
  PortableBoardFragment,
  PortableRasterPayload,
} from '@durgakiran/glideline';
import type { CollaborationCheckpointSource, MutationFence, ProjectionTarget } from './durability/types.js';
import type { AssetLibraryProvider } from './asset-library.js';

export interface GlideboardUser {
  id: string;
  name: string;
  color: string;
}

export interface GlideboardAwareness {
  setLocalStateField(field: string, value: unknown): void;
  getStates(): Map<number, any>;
  on(event: 'change', handler: () => void): void;
  off(event: 'change', handler: () => void): void;
  clientID: number;
}

export interface GlideboardCollaborationProvider {
  /** Awareness providers are session-owned and must not be shared by mounted boards. */
  awareness?: GlideboardAwareness;
  /** Provider readiness gates seeding of a genuinely empty shared document. */
  synced?: boolean;
  on?(event: 'sync' | 'synced', handler: (synced: boolean) => void): void;
  off?(event: 'sync' | 'synced', handler: (synced: boolean) => void): void;
}

export interface GlideboardMapKeyChange {
  action: 'add' | 'update' | 'delete';
}

export interface GlideboardMapEvent {
  changes: {
    keys: Map<string, GlideboardMapKeyChange>;
  };
}

export interface GlideboardSharedMap<T> {
  readonly size: number;
  values(): IterableIterator<T>;
  get(key: string): T | undefined;
  set(key: string, value: T): unknown;
  delete(key: string): void;
  observe(listener: (event: GlideboardMapEvent, transaction: any) => void): void;
  unobserve(listener: (event: GlideboardMapEvent, transaction: any) => void): void;
  observeDeep?(listener: (events: readonly unknown[], transaction: any) => void): void;
  unobserveDeep?(listener: (events: readonly unknown[], transaction: any) => void): void;
}

export interface GlideboardCollaborationDoc {
  getMap<T>(name: string): GlideboardSharedMap<T>;
  transact(fn: () => void, origin?: unknown): void;
}

export interface GlideboardCollaborationConfig {
  doc: GlideboardCollaborationDoc;
  provider?: GlideboardCollaborationProvider | null;
  user?: GlideboardUser | null;
  /** Stable logical board identity used to reject a Y.Doc from another board. */
  boardIdentity?: string;
  /** Server revision from which an otherwise-empty shared document was bootstrapped. */
  bootstrapRevision?: string;
  /** Maximum normal collection interval before projecting a checkpoint. */
  checkpointIntervalMs?: number;
  /** Encode the full document only when an exact projection is requested. */
  checkpointOnDemand?: boolean;
  /** Shape types this host can preserve as opaque records while their plugins are unavailable. */
  allowUnavailableShape?: (type: string) => boolean;
}

export type InitialDocumentDisposition =
  | { kind: 'acknowledged-baseline'; durableRevision: string }
  | { kind: 'local-recovery'; recoveryCheckpoint: string }
  | { kind: 'new-unsaved-seed' };

export interface GlideboardAssetStorage {
  /** Default: after-document for existing hosts. Before-document hosts retain committed assets on cancellation. */
  readonly commitOrder?: 'before-document' | 'after-document';
  /**
   * Obtain a server-owned staging transaction before any bytes are uploaded.
   * This ordering makes cancellation possible even when the byte-upload
   * response is lost.
   */
  prepare(
    asset: GlideAsset,
    signal: AbortSignal,
  ): Promise<GlideboardAssetPersistence>;
  /** Trusted runtime lookup; the returned URL is never persisted. */
  resolve(asset: GlideAsset, context?: AssetResolutionContext): string | null;
  /** Trusted host retrieval of the immutable original bytes; URLs are never accepted here. */
  download?(asset: GlideAsset, signal: AbortSignal, context?: AssetResolutionContext): Promise<GlideboardAssetDownload>;
  /** Register every live or historical reference before a portable payload is released. */
  retainReferences?(
    assetIds: readonly string[],
    context: AssetResolutionContext | undefined,
    signal: AbortSignal,
  ): Promise<void>;
  /** Materialize a validated portable payload and return mandatory compensation. */
  materializePortableAsset?(
    payload: PortableRasterPayload,
    asset: GlideAsset,
    context: AssetResolutionContext | undefined,
    signal: AbortSignal,
  ): Promise<PortableAssetMaterialization>;
}

export interface GlideboardAssetPersistence {
  /** Opaque server-issued ownership token, available before stage sends bytes. */
  readonly token: string;
  /** Upload immutable bytes into this transaction. */
  stage(
    bytes: Uint8Array,
    signal: AbortSignal,
    reportProgress?: (progress: number) => void,
  ): Promise<void>;
  /** Resolve only after durable storage is confirmed; ordering is selected by the host storage adapter. */
  commit(signal: AbortSignal): Promise<void>;
  /**
   * Idempotently cancel this transaction and retry pending cleanup. Before-document
   * hosts must retain any asset whose server commit already won, including when
   * the commit response was lost. A confirmed commit is never rolled back by Glideboard.
   */
  rollback(): Promise<void>;
}

export interface GlideboardAssetDownload {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly fileName?: string;
}

export interface GlideboardAssetLimits {
  readonly maxSvgBytes: number;
  readonly maxRasterBytes: number;
  readonly maxRasterDimension: number;
  readonly maxRasterPixels: number;
  readonly supportedMimeTypes: readonly string[];
}

export const GLIDEBOARD_ASSET_LIMITS: GlideboardAssetLimits = Object.freeze({
  maxSvgBytes: 1024 * 1024,
  maxRasterBytes: 20 * 1024 * 1024,
  maxRasterDimension: 16_384,
  maxRasterPixels: 64_000_000,
  supportedMimeTypes: Object.freeze([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/svg+xml',
  ]),
});

export type GlideboardAssetImportStatus =
  | 'queued'
  | 'uploading'
  | 'finalizing'
  | 'complete'
  | 'error'
  | 'cancelled';

export type GlideboardAssetErrorCategory =
  | 'invalid-content'
  | 'unsupported-format'
  | 'limit-exceeded'
  | 'storage'
  | 'network'
	| 'rate-limit'
  | 'permission'
  | 'conflict'
  | 'not-found'
  | 'unavailable'
  | 'unknown';

export interface GlideboardAssetImportError {
  readonly category: GlideboardAssetErrorCategory;
  readonly message: string;
  readonly retryable: boolean;
}

export type GlideboardAssetImportRequest = {
  readonly preserveTool?: boolean;
  readonly locked?: boolean;
} & (
  | {
    readonly kind: 'svg';
    readonly source: string;
    readonly name?: string;
    readonly point?: Vec2;
    readonly correlationToken?: string;
  }
  | {
    readonly kind: 'raster';
    readonly bytes: Uint8Array;
    readonly declaredMimeType?: string;
    readonly name?: string;
    readonly point?: Vec2;
    readonly correlationToken?: string;
    readonly annotationSurface?: boolean;
  });

export interface GlideboardAssetImportJob {
  readonly id: string;
  readonly kind: GlideboardAssetImportRequest['kind'];
  readonly name?: string;
  readonly correlationToken?: string;
  readonly status: GlideboardAssetImportStatus;
  /** Normalized upload progress in the inclusive range 0..1. */
  readonly progress: number;
  readonly attempt: number;
  /** Temporary canvas placement for a new raster image while it is being uploaded. */
  readonly preview?: Readonly<{
    pageId: PageId;
    x: number;
    y: number;
    w: number;
    h: number;
    sourceWidth: number;
    sourceHeight: number;
  }>;
  readonly shapeId?: ShapeId;
  readonly error?: GlideboardAssetImportError;
}

export interface GlideboardAssetImportTask {
  readonly id: string;
  readonly result: Promise<ShapeId>;
}

export interface GlideboardAssetPlacementConfig {
  readonly selection: AssetPlacementSelection;
  readonly materializer: AssetMaterializer;
  readonly callbacks?: AssetPlacementCallbacks;
  /** Human-readable catalog name shown while placement is armed. Defaults to itemId. */
  readonly displayName?: string;
}

export interface GlideboardAssetPlacementState {
  readonly selection: AssetPlacementSelection;
  readonly displayName: string;
  readonly status: 'armed' | 'pending' | 'error';
  readonly error?: string;
}

export type GlideboardToolbarLayout = 'split' | 'vertical';

export type GlideboardStrokeEndReason = 'pointerup' | 'pointercancel' | 'lostpointercapture'
  | 'window-blur' | 'unmount' | 'escape' | 'read-only' | 'tool-change' | 'preview-ended' | 'pen-takeover' | 'touch-gesture';

export type GlideboardDiagnosticPointerType = 'mouse' | 'pen' | 'touch' | 'unknown';

export interface GlideboardStrokeFrameTiming {
  readonly animationFrameCount: number;
  readonly synchronousFlushCount: number;
  /** Time between draw callbacks. This can include a pause in pen movement. */
  readonly maxAnimationFrameGapMs: number | null;
  /** From the first queued pointer move to the start of its draw update. */
  readonly maxInputQueueMs: number | null;
  readonly maxDrawUpdateMs: number | null;
  /** Completed draw update to the start of SVG work for the same preview record. */
  readonly maxUpdateToSvgStartMs: number | null;
  readonly svgRenderCount: number;
  readonly maxSvgRenderMs: number | null;
  readonly slowestSvgPointCount: number | null;
  /** From the first queued move to the corresponding live SVG DOM update. */
  readonly maxInputToSvgReadyMs: number | null;
}

export type GlideboardStrokeDiagnostic =
  | {
    readonly type: 'stroke-ended';
    /** The observed trigger. Pointer events do not expose an underlying OS or browser cause. */
    readonly reason: GlideboardStrokeEndReason;
    readonly pointerType: GlideboardDiagnosticPointerType;
    readonly outcome: 'committed' | 'discarded' | 'uncommitted';
    /** Null if the preview was already gone when the interruption was observed. */
    readonly acceptedPointCount: number | null;
    readonly committedPointCount: number | null;
    readonly moveEventCount: number;
    /** Null when the stroke received no pointer moves. */
    readonly coalescedEventsAvailable: boolean | null;
    readonly coalescedSampleCount: number;
    /** Move samples whose position differs from the immediately preceding sample. */
    readonly distinctMoveSampleCount: number;
    readonly zeroPressureMoveEventCount: number;
    /** Largest gap between consecutive input samples, from pointerdown through pointerup when received. */
    readonly maxInputSampleGapMs: number;
    readonly maxInputSampleDistancePx: number;
    readonly zoomAtStart: number;
    readonly strokeStyle: FreehandShape['props']['strokeStyle'] | null;
    readonly strokeWidth: FreehandShape['props']['strokeWidth'] | null;
    readonly pressureSensitive: boolean | null;
    readonly elapsedMs: number;
    readonly frameTiming: GlideboardStrokeFrameTiming;
    readonly blockedPenPressCount: number;
    /** Available when the stroke ended in a pointer event. */
    readonly buttons?: number;
    readonly isTrusted?: boolean;
  }
  | {
    readonly type: 'pen-press-blocked';
    readonly reason: 'another-pointer-active';
    readonly activePointerType: GlideboardDiagnosticPointerType;
    readonly activePointerElapsedMs: number | null;
  };

export type GlideboardStrokeDiagnosticsHandler = (
  diagnostics: readonly GlideboardStrokeDiagnostic[],
) => void | Promise<void>;

export interface GlideboardShapeLibraryEntry {
  readonly id: string;
  readonly name: string;
  readonly searchTerms: readonly string[];
  /** Preview image URL supplied by the host. */
  readonly preview: string;
  /** Resolve the editable placement definition only when requested. */
  readonly loadFragment: (signal?: AbortSignal) => Promise<PortableBoardFragment>;
}

export interface GlideboardShapeLibrary {
  readonly id: string;
  readonly name: string;
  readonly entries: readonly GlideboardShapeLibraryEntry[];
}

export interface GlideboardMenuClipboard {
  copy(shapeIds: readonly ShapeId[]): void;
  /** The point is where the menu opened, on the page. */
  paste(point: { x: number; y: number }): void;
}

export interface GlideboardProps {
  /** Changing this value starts a new, isolated board session. */
  sessionKey?: string;
  /** Stable browser-storage identity for the user and board, independent of sessionKey. */
  preferencesKey?: string;
  /** Optional account-backed storage for the board identified by preferencesKey. */
  preferenceStorage?: import('./boardPreferencesSync.js').GlideboardPreferenceStorage;
  initialDocument?: GlideDocument | null;
  /** Required when initialDocument is provided; determines initial durability state. */
  initialDocumentDisposition?: InitialDocumentDisposition;
  collaboration?: GlideboardCollaborationConfig | null;
  readOnly?: boolean;
  /** Toolbar arrangement. Defaults to split drawing and action toolbars. */
  toolbarLayout?: GlideboardToolbarLayout;
  /** Replaces copy and paste in the board's menu, for a host with its own clipboard. */
  menuClipboard?: GlideboardMenuClipboard;
  /** Optional searchable catalog shown by the Assets toolbar panel. */
  assetLibraryProvider?: AssetLibraryProvider;
  /** Optional host-supplied shape libraries. Changes do not start a new board session. */
  shapeLibraryCatalog?: readonly GlideboardShapeLibrary[];
  onDocumentChange?: (
    document: GlideDocument,
    context: GlideboardDocumentChangeContext,
  ) => void | Promise<void>;
  documentChangeDebounceMs?: number;
  /** Opt in to bounded, asynchronously batched stroke diagnostics. No document data is included. */
  onStrokeDiagnostics?: GlideboardStrokeDiagnosticsHandler;
  /** What to do with a dirty standalone snapshot when this board unmounts. */
  pendingSaveOnUnmount?: 'cancel' | 'flush';
  debugApiKey?: string;
  /** Startup-only plugins. Change sessionKey to construct a board with a new plugin set. */
  customShapes?: readonly GlidePlugin[];
  /** Required for raster import. Sanitized SVG path assets are self-contained. */
  assetStorage?: GlideboardAssetStorage;
  /** Immutable coordinates used by historical rendering and portable export. */
  assetResolutionContext?: AssetResolutionContext;
}

export interface GlideboardDocumentChangeContext {
  /** Aborted when this board is disposed with the cancel policy. */
  signal: AbortSignal;
}

export interface GlideboardExportSvgOptions {
  shapeIds?: readonly ShapeId[];
  /** Reject export if the board no longer represents this projection target. */
  target?: ProjectionTarget;
  /** Overrides the board's default historical asset coordinates. */
  resolutionContext?: AssetResolutionContext;
}

export interface GlideboardCreatePortableFragmentOptions {
  readonly shapeIds: readonly ShapeId[];
  readonly resolutionContext?: AssetResolutionContext;
}

export interface GlideboardPastePortableFragmentOptions {
  readonly point?: Vec2;
}

export interface RecoverableTextDraft {
  readonly shapeId: string;
  readonly text: string;
}

/** Imperative operations scoped to this rendered Glideboard instance. */
export interface GlideboardHandle {
  readonly checkpoints: CollaborationCheckpointSource;
  getShapeLibraries(): readonly GlideboardShapeLibrary[];
  serialize(): GlideDocument;
  replaceDocument(document: GlideDocument): LoadReport;
  getPages(): readonly GlidePage[];
  getActivePageId(): PageId;
  setActivePage(pageId: PageId): void;
  createPage(name?: string): PageId;
  renamePage(pageId: PageId, name: string): void;
  duplicatePage(pageId: PageId): PageId;
  movePage(pageId: PageId, direction: -1 | 1): boolean;
  deletePage(pageId: PageId): PageId;
  exportSvg(options?: GlideboardExportSvgOptions): Promise<string>;
  createPortableFragment(options: GlideboardCreatePortableFragmentOptions): Promise<PortableBoardFragment | null>;
  pastePortableFragment(
    fragment: PortableBoardFragment,
    options?: GlideboardPastePortableFragmentOptions,
  ): Promise<ShapeId[]>;
  /** Sanitize and import untrusted SVG data; raw XML is never stored. */
  importSvg(source: string): Promise<ShapeId>;
  importRaster(bytes: Uint8Array, declaredMimeType?: string): Promise<ShapeId>;
  queueAssetImport(request: GlideboardAssetImportRequest): GlideboardAssetImportTask;
  cancelAssetImport(jobId: string): boolean;
	replaceAsset(shapeId: ShapeId, request: GlideboardAssetImportRequest): Promise<ShapeId>;
	downloadAsset(recordId: string, signal?: AbortSignal, context?: AssetResolutionContext): Promise<GlideboardAssetDownload>;
	clearAssetImportHistory(): void;
  configureAssetPlacement(config: GlideboardAssetPlacementConfig): void;
  getRecoverableTextDraft(): RecoverableTextDraft | null;
	setCurrentTool(toolId: string): void;
	setReadOnly(readOnly: boolean): void;
  settleActiveEdit(policy: 'commit' | 'cancel'): Promise<void>;
  acquireMutationFence(reason: 'close' | 'publish' | 'export'): MutationFence;
  /** Stop new asset ingress, await existing operations, then fence mutations for a stable capture. Always release. */
  prepareForCapture(reason: 'close' | 'publish' | 'export', options?: { signal?: AbortSignal }): Promise<MutationFence>;
  getPendingAssetCount(): number;
  captureProjectionTarget(): Promise<ProjectionTarget>;
  /** @deprecated Observational callback flush only; not a durability acknowledgement. */
  flush(): Promise<void>;
}
