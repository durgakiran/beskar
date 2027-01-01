import { signal, type ReadonlySignal } from '@preact/signals';
import * as Y from 'yjs';
import {
  createCanvasToolServer,
  createMutationCapability,
  createSanitizedSvgAsset,
  ContentIngressError,
  prepareRasterAsset,
  MutationPermissionError,
  validatePortableBoardFragmentStructure,
  resolveArrowRoute,
  readCreationStyles,
  TextUtil,
  type Box2d,
  type AssetPlacementTool,
  type CanvasToolName,
  type GlideAsset,
  type GlideDocument,
  type GlidePlugin,
  type LoadReport,
  type MutationPolicy,
  type AssetResolutionContext,
  type PortableBoardFragment,
  type ShapeId,
  type PageId,
  type Vec2,
} from '@durgakiran/glideline';
import { bindGlideboardCollaboration } from './collaboration.js';
import { bindBoardPreferences } from './boardPreferences.js';
import type { GlideboardPreferenceStorage } from './boardPreferencesSync.js';
import { createGlideboardEditorInstance } from './editor.js';
import { GLIDEBOARD_ASSET_LIMITS } from './types.js';
import type {
  GlideboardAssetDownload,
  GlideboardAssetErrorCategory,
  GlideboardAssetImportError,
  GlideboardAssetImportJob,
  GlideboardAssetImportRequest,
  GlideboardAssetImportTask,
  GlideboardAssetPlacementConfig,
  GlideboardAssetPlacementState,
  GlideboardAssetPersistence,
  GlideboardCollaborationConfig,
  GlideboardCollaborationProvider,
  GlideboardDocumentChangeContext,
  GlideboardShapeLibraryEntry,
  GlideboardAssetStorage,
  GlideboardUser,
  InitialDocumentDisposition,
  RecoverableTextDraft,
} from './types.js';
import type { CollaborationCheckpointSource, MutationFence, ProjectionTarget } from './durability/types.js';
import { safeAwarenessEntries } from './collaboration/awareness.js';
import { TouchNavigation } from './touch-navigation.js';

export type ConnectorPreset = 'line' | 'arrow' | 'double-arrow';
export type ArrowheadStyle = 'none' | 'arrow';
export type ArrowRouteStyle = 'curve' | 'ortho' | 'smart';
export type BoardPanel = 'layers' | 'assets' | null;

export interface GlideboardControllerOptions {
  sessionKey: string;
  customShapes?: readonly GlidePlugin[];
  initialDocument?: GlideDocument | null;
  initialDocumentDisposition?: InitialDocumentDisposition;
  readOnly?: boolean;
  assetStorage?: GlideboardAssetStorage;
  assetResolutionContext?: AssetResolutionContext;
}

type DocumentChangeHandler = (
  document: GlideDocument,
  context: GlideboardDocumentChangeContext,
) => void | Promise<void>;

export interface GlideboardDisposeOptions {
  pendingSave?: 'cancel' | 'flush';
}

interface PresenceBinding {
  awareness: NonNullable<GlideboardCollaborationProvider['awareness']> | null;
  owner: object;
  active: boolean;
  cleanupScheduled: boolean;
  pageSubscription?: () => void;
  awarenessSubscription?: () => void;
}

interface AssetImportEntry {
  job: GlideboardAssetImportJob;
  request?: GlideboardAssetImportRequest;
  replaceShapeId?: ShapeId;
  controller?: AbortController;
  destination: AssetDestination;
  expectedAssetId?: unknown;
}

interface AssetDestination {
  generation: number;
  pageId: PageId;
  viewport: { x: number; y: number; w: number; h: number };
  interactionRevision: number;
  storeRevision: number;
}

function getAssetImportPlacement(
  asset: GlideAsset,
  request: GlideboardAssetImportRequest,
  { viewport }: AssetDestination,
): { x: number; y: number; w: number; h: number } {
  const sourceWidth = asset.props['width'] as number;
  const sourceHeight = asset.props['height'] as number;
  const maximumWidth = Math.min(asset.type === 'raster-image' ? 480 : 320, Math.max(1, viewport.w - 48));
  const maximumHeight = Math.max(1, viewport.h - 48);
  const scale = Math.min(1, maximumWidth / sourceWidth, maximumHeight / sourceHeight);
  const w = sourceWidth * scale;
  const h = sourceHeight * scale;
  const origin = request.point ?? {
    x: viewport.x + (viewport.w - w) / 2,
    y: viewport.y + (viewport.h - h) / 2,
  };
  return { x: origin.x, y: origin.y, w, h };
}

interface PendingAssetOperation {
  result: Promise<unknown>;
  cancel: () => void;
}

let nextControllerId = 0;
const awarenessPresenceOwners = new WeakMap<object, object>();
const MAX_AUTOMATIC_SAVE_RETRIES = 3;
const MAX_AUTOMATIC_RETRY_DELAY_MS = 5_000;
const RICH_TEXT_FRAGMENTS_KEY = 'glideboard-rich-text-fragments-v1';
const CREATION_STYLES_STORAGE_KEY = 'glideboard:creation-styles';
const ASSET_ERROR_CATEGORIES = new Set<GlideboardAssetErrorCategory>([
  'invalid-content',
  'unsupported-format',
  'limit-exceeded',
  'storage',
	'network',
	'rate-limit',
  'permission',
  'conflict',
  'not-found',
  'unavailable',
  'unknown',
]);

function loadCreationStyles(): Record<string, unknown> {
  try {
    return readCreationStyles(JSON.parse(window.localStorage.getItem(CREATION_STYLES_STORAGE_KEY) ?? '{}'));
  } catch {
    return {};
  }
}

function createAbortError(): DOMException {
  return new DOMException('Asset import cancelled', 'AbortError');
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function assetCompensationError(message: string, errors: unknown[]): Error {
  return Object.assign(new Error(message), {
    name: 'AssetOrphanCleanupError',
    category: 'storage' satisfies GlideboardAssetErrorCategory,
    retryable: true,
    code: 'orphan-cleanup',
    cause: errors[0],
    errors,
  });
}

function isAssetCompensationError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'orphan-cleanup';
}

function categorizeAssetError(error: unknown): GlideboardAssetImportError {
  if (error instanceof MutationPermissionError) {
    return Object.freeze({ category: 'permission', message: error.message, retryable: false });
  }
  if (error instanceof ContentIngressError) {
    const message = error.message;
    const category: GlideboardAssetErrorCategory = /limit|exceeds|too long|dimension|pixel/i.test(message)
      ? 'limit-exceeded'
      : /unsupported|MIME type|format/i.test(message)
        ? 'unsupported-format'
        : 'invalid-content';
    return Object.freeze({ category, message, retryable: false });
  }

  const candidate = error as { category?: unknown; retryable?: unknown; message?: unknown } | null;
  const category = typeof candidate?.category === 'string'
    && ASSET_ERROR_CATEGORIES.has(candidate.category as GlideboardAssetErrorCategory)
    ? candidate.category as GlideboardAssetErrorCategory
    : 'storage';
  const message = typeof candidate?.message === 'string' && candidate.message
    ? candidate.message
    : 'Asset operation failed';
  const retryable = typeof candidate?.retryable === 'boolean'
    ? candidate.retryable
    : !['invalid-content', 'unsupported-format', 'limit-exceeded', 'permission', 'conflict', 'not-found'].includes(category);
  return Object.freeze({ category, message, retryable });
}

async function sha256(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw Object.assign(new Error('Glideboard: SHA-256 verification is unavailable.'), {
      category: 'unavailable' satisfies GlideboardAssetErrorCategory,
    });
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', Uint8Array.from(bytes).buffer);
  return Array.from(
    new Uint8Array(digest),
    byte => byte.toString(16).padStart(2, '0'),
  ).join('');
}

function getConnectorPreset(
  arrowheadStart: ArrowheadStyle,
  arrowheadEnd: ArrowheadStyle,
): ConnectorPreset {
  if (arrowheadStart === 'arrow' && arrowheadEnd === 'arrow') return 'double-arrow';
  if (arrowheadStart === 'none' && arrowheadEnd === 'none') return 'line';
  return 'arrow';
}

function getPresetArrowheads(
  preset: ConnectorPreset,
): { arrowheadStart: ArrowheadStyle; arrowheadEnd: ArrowheadStyle } {
  switch (preset) {
    case 'line':
      return { arrowheadStart: 'none', arrowheadEnd: 'none' };
    case 'double-arrow':
      return { arrowheadStart: 'arrow', arrowheadEnd: 'arrow' };
    default:
      return { arrowheadStart: 'none', arrowheadEnd: 'arrow' };
  }
}

function createMutationPolicy(
  readonlySignal: ReadonlySignal<boolean>,
  mutationFenceDepth: ReadonlySignal<number>,
  fencedSettlement: ReadonlySignal<boolean>,
): MutationPolicy {
  return {
    authorize(request) {
      if (!readonlySignal.peek() && (mutationFenceDepth.peek() === 0 || fencedSettlement.peek())) {
        return 'allow';
      }

      if (request.origin === 'remote' || request.origin === 'load') {
        return 'allow';
      }

      return 'deny';
    },
  };
}

/**
 * Owns every mutable value that belongs to one mounted whiteboard session.
 * Nothing in this class is shared by another controller instance.
 */
export class GlideboardController {
  readonly sessionKey: string;
  readonly editor;
  readonly readOnlySignal = signal(false);
  readonly penModeSignal = signal(false);
  readonly awarenessSignal = signal<any | null>(null);
  readonly remoteTextEditingShapeIdsSignal = signal<ReadonlySet<string>>(new Set());
  readonly collaborationTextVersionSignal = signal(0);
  readonly isCanvasDraggingRef = { current: false };
  readonly touchNavigation: TouchNavigation;
  readonly activePointerIdRef = { current: null as number | null };
  readonly deferredToolRestoreRef = { current: null as string | null };
  readonly recoverableTextDraftSignal = signal<RecoverableTextDraft | null>(null);
  readonly textStyleTargetIdSignal = signal<ShapeId | null>(null);
  readonly mutationFenceDepthSignal = signal(0);
  readonly assetImportJobsSignal = signal<readonly GlideboardAssetImportJob[]>(Object.freeze([]));
  readonly assetPlacementSignal = signal<GlideboardAssetPlacementState | null>(null);
  readonly assetLimits = GLIDEBOARD_ASSET_LIMITS;
  readonly arrowRouteStyleSignal;
  readonly arrowPresetSignal;
  readonly arrowheadStartSignal;
  readonly arrowheadEndSignal;
  readonly shapeToolSignal = signal('box');
  readonly openPanelSignal = signal<BoardPanel>(null);
  private persistCreationStylesGlobally = true;

  private readonly toolServer;
  private readonly domIdPrefix: string;
  private readonly presenceOwner = {};
  private readonly remoteMutationCapability = createMutationCapability();
  private readonly fencedSettlementSignal = signal(false);
  private canvasElement: HTMLElement | null = null;
  readonly eraserToolSignal = signal<'eraser' | 'whole-stroke-eraser' | 'partial-eraser' | 'area-eraser'>('eraser');
  private collaborationCleanup: (() => void) | null = null;
  private collaborationConfig: GlideboardCollaborationConfig | null = null;
  private collaborationCheckpoints: CollaborationCheckpointSource | null = null;
  private presenceBinding: PresenceBinding | null = null;
  private documentChangeDispose: (() => void) | null = null;
  private documentChangeHandler: DocumentChangeHandler | null = null;
  private documentChangeDebounceMs = 500;
  private documentChangeTimer: ReturnType<typeof setTimeout> | null = null;
  private documentChangeGeneration = 0;
  private documentTrackingGeneration = 0;
  private documentDirty = false;
  private documentSaveInFlight: Promise<void> | null = null;
  private documentSaveAbortController: AbortController | null = null;
  private documentSaveRetryAttempt = 0;
  private disposalPromise: Promise<void> | null = null;
  private disposalStarted = false;
  private readonly debugCleanups = new Set<() => void>();
  private readonly assetStorage?: GlideboardAssetStorage;
  private readonly assetResolutionContext?: AssetResolutionContext;
  private readonly assetImportEntries = new Map<string, AssetImportEntry>();
  private readonly pendingAssetOperations = new Set<PendingAssetOperation>();
  private assetCaptureDepth = 0;
  private assetDocumentGeneration = 0;
  private assetInteractionRevision = 0;
  private nextAssetImportId = 0;
  private assetPlacementConfig: GlideboardAssetPlacementConfig | null = null;
  private assetPlacementTool: AssetPlacementTool | null = null;

  constructor(options: GlideboardControllerOptions) {
    this.sessionKey = options.sessionKey;
    this.assetStorage = options.assetStorage;
    this.assetResolutionContext = options.assetResolutionContext;
    this.domIdPrefix = `glideboard-${++nextControllerId}`;
    const mutationPolicy = createMutationPolicy(
      this.readOnlySignal,
      this.mutationFenceDepthSignal,
      this.fencedSettlementSignal,
    );
    this.editor = createGlideboardEditorInstance(
      [...(options.customShapes ?? [])],
      mutationPolicy,
      this.remoteMutationCapability,
      options.assetStorage
        ? (asset, context) => options.assetStorage!.resolve(asset, context)
        : undefined,
      options.assetResolutionContext,
    );
    this.touchNavigation = new TouchNavigation(this.editor.camera, () => this.canvasElement);
    this.editor.activeStyles.value = { ...this.editor.activeStyles.peek(), ...loadCreationStyles() };
    this.toolServer = createCanvasToolServer(this.editor);
    for (const source of [this.editor.currentToolId, this.editor.getSelectionSignal(),
      this.editor.activePageId, this.editor.editingShapeId, this.editor.interactions.getVersionSignal()]) {
      this.debugCleanups.add(source.subscribe(() => { this.assetInteractionRevision += 1; }));
    }

    this.arrowRouteStyleSignal = signal<ArrowRouteStyle>(this.editor.arrowRouteStyle);
    this.arrowPresetSignal = signal<ConnectorPreset>(
      getConnectorPreset(this.editor.arrowheadStart, this.editor.arrowheadEnd),
    );
    this.arrowheadStartSignal = signal<ArrowheadStyle>(this.editor.arrowheadStart);
    this.arrowheadEndSignal = signal<ArrowheadStyle>(this.editor.arrowheadEnd);
    this.debugCleanups.add(this.editor.textEditing.recoverableDraft.subscribe(draft => {
      this.recoverableTextDraftSignal.value = draft
        ? Object.freeze({ shapeId: draft.shapeId, text: draft.text })
        : null;
    }));
    this.debugCleanups.add(this.editor.currentToolId.subscribe(toolId => {
      if (toolId === 'eraser' || toolId === 'whole-stroke-eraser' || toolId === 'partial-eraser' || toolId === 'area-eraser') {
        this.eraserToolSignal.value = toolId;
      }
      if (toolId !== 'asset' && this.assetPlacementSignal.peek()) {
        this.assetPlacementTool?.cancel();
        this.assetPlacementTool = null;
        this.assetPlacementSignal.value = null;
        this.assetPlacementConfig = null;
      }
    }));

    if (options.initialDocument) {
      if (!options.initialDocumentDisposition) {
        throw new Error('Glideboard: initialDocumentDisposition is required with initialDocument.');
      }
      this.editor.replaceDocument(options.initialDocument);
      this.documentDirty = options.initialDocumentDisposition.kind !== 'acknowledged-baseline';
    }
    this.setReadOnly(Boolean(options.readOnly));
  }

  configureAssetPlacement(config: GlideboardAssetPlacementConfig): void {
    this.assertAssetIngress();
    if (this.readOnlySignal.peek()) {
      throw new MutationPermissionError(Object.freeze({
        origin: 'local-user',
        command: 'asset.place',
        affectedIds: Object.freeze([]),
      }));
    }
    this.assetPlacementConfig = config;
    this.assetPlacementSignal.value = Object.freeze({
      selection: config.selection,
      displayName: config.displayName?.trim() || config.selection.itemId,
      status: 'armed',
    });
    this.editor.setCurrentTool('asset');
    const placementTool = this.editor.getCurrentTool() as AssetPlacementTool;
    this.assetPlacementTool = placementTool;
    placementTool.configure(
      config.selection,
      async request => {
        this.assertAssetIngress();
        const destination = this.captureAssetDestination();
        const materialized = await config.materializer(request);
        try {
          this.assertAssetDestination(destination, request.signal);
        } catch (error) {
          try { await materialized.rollback('cancelled'); }
          catch (cleanupError) { throw assetCompensationError('Asset placement cleanup failed.', [error, cleanupError]); }
          throw error;
        }
        return materialized;
      },
      {
        onOperation: (result, cancel) => {
          if (this.assetCaptureDepth === 0) {
            this.trackAssetOperation(result.then(id => {
              if (!id) throw new Error('Asset placement did not complete. Retry or cancel it before capturing the board.');
              return id;
            }), cancel);
          }
          config.callbacks?.onOperation?.(result, cancel);
        },
        onPendingChange: pending => {
          const current = this.assetPlacementSignal.peek();
          if (current && (pending || current.status !== 'error')) {
            this.assetPlacementSignal.value = Object.freeze({
              selection: current.selection,
              displayName: current.displayName,
              status: pending ? 'pending' : 'armed',
            });
          }
          config.callbacks?.onPendingChange?.(pending);
        },
        onError: error => {
          const current = this.assetPlacementSignal.peek();
          if (current) {
            this.assetPlacementSignal.value = Object.freeze({
              selection: current.selection,
              displayName: current.displayName,
              status: 'error',
              error: error instanceof Error && error.message
                ? error.message
                : 'The asset could not be placed.',
            });
          }
          config.callbacks?.onError?.(error);
        },
        onPlaced: shapeId => config.callbacks?.onPlaced?.(shapeId),
      },
    );
  }

  retryAssetPlacement(): boolean {
    const config = this.assetPlacementConfig;
    if (!config || this.readOnlySignal.peek()) return false;
    this.configureAssetPlacement(config);
    return true;
  }

  cancelAssetPlacement(): void {
    this.assetPlacementTool?.cancel();
    this.assetPlacementTool = null;
    if (this.editor.currentToolId.peek() === 'asset') {
      this.editor.setCurrentTool(this.readOnlySignal.peek() ? 'hand' : 'select');
    }
    this.assetPlacementConfig = null;
    this.assetPlacementSignal.value = null;
  }

  /**
   * Sanitize an untrusted SVG and import its immutable asset plus visible shape
   * in one store transaction. The original XML is never persisted.
   */
  async importSvg(source: string, point?: Vec2): Promise<ShapeId> {
    return this.queueAssetImport({ kind: 'svg', source, point }).result;
  }

  queueAssetImport(request: GlideboardAssetImportRequest): GlideboardAssetImportTask {
    return this.createAssetImportTask(request);
  }

  getAssetImportJob(jobId: string): GlideboardAssetImportJob | undefined {
    return this.assetImportEntries.get(jobId)?.job;
  }

  cancelAssetImport(jobId: string): boolean {
    const entry = this.assetImportEntries.get(jobId);
    if (!entry || !['queued', 'uploading', 'finalizing'].includes(entry.job.status)) return false;
    entry.controller?.abort();
    this.updateAssetImportJob(entry, { status: 'cancelled', preview: undefined });
    return true;
  }

  retryAssetImport(jobId: string): GlideboardAssetImportTask {
    this.assertAssetIngress();
    if (this.disposalStarted) throw new Error('Glideboard: controller is disposing.');
    const entry = this.assetImportEntries.get(jobId);
    if (!entry) throw new Error(`Asset import job "${jobId}" is unavailable.`);
    if (!['error', 'cancelled'].includes(entry.job.status)) {
      throw new Error(`Asset import job "${jobId}" cannot be retried from ${entry.job.status}.`);
    }
    if (!entry.request) throw new Error(`Asset import job "${jobId}" has no retained source.`);
    const { error: _error, shapeId: _shapeId, ...job } = entry.job;
    const attempt = job.attempt + 1;
    entry.job = Object.freeze({ ...job, status: 'queued', progress: 0, attempt });
    this.publishAssetImportJobs();
    return { id: jobId, result: this.trackAssetImport(entry, attempt) };
  }

  dismissAssetImport(jobId: string): boolean {
    const entry = this.assetImportEntries.get(jobId);
    if (!entry || ['queued', 'uploading', 'finalizing'].includes(entry.job.status)) return false;
    this.assetImportEntries.delete(jobId);
    this.publishAssetImportJobs();
    return true;
  }

  clearAssetImportHistory(): void {
    for (const entry of this.assetImportEntries.values()) entry.controller?.abort();
    this.assetImportEntries.clear();
    this.publishAssetImportJobs();
  }

  async replaceAsset(shapeId: ShapeId, request: GlideboardAssetImportRequest): Promise<ShapeId> {
    return this.createAssetImportTask(request, shapeId).result;
  }

  async downloadAsset(
    recordId: string,
    signal?: AbortSignal,
    context?: AssetResolutionContext,
  ): Promise<GlideboardAssetDownload> {
    if (!this.assetStorage?.download) {
      throw Object.assign(new Error('Glideboard: trusted asset download is unavailable.'), {
        category: 'unavailable' satisfies GlideboardAssetErrorCategory,
      });
    }
    const record = this.editor.store.get(recordId);
    const assetId = record?.['kind'] === 'shape'
      ? (record['props'] as Record<string, unknown> | undefined)?.['assetId']
      : recordId;
    const asset = typeof assetId === 'string'
      ? this.editor.store.get(assetId) as unknown as GlideAsset | undefined
      : undefined;
    if (!asset || asset.kind !== 'asset') {
      throw Object.assign(new Error(`Glideboard: asset for "${recordId}" was not found.`), {
        category: 'not-found' satisfies GlideboardAssetErrorCategory,
      });
    }

    const download = await this.assetStorage.download(
      asset,
      signal ?? new AbortController().signal,
      context ?? this.assetResolutionContext,
    );
    const expectedMimeType = asset.props['mimeType'];
    const expectedByteLength = asset.props['byteLength'];
    const expectedHash = asset.props['hash'];
    const actualHash = download.bytes instanceof Uint8Array
      ? await sha256(download.bytes)
      : null;
    if (
      !(download.bytes instanceof Uint8Array)
      || download.mimeType !== expectedMimeType
      || download.bytes.byteLength !== expectedByteLength
      || actualHash !== expectedHash
    ) {
      throw Object.assign(new Error('Glideboard: trusted asset download did not match its immutable metadata.'), {
        category: 'storage' satisfies GlideboardAssetErrorCategory,
      });
    }
    return Object.freeze({
      bytes: new Uint8Array(download.bytes),
      mimeType: download.mimeType,
      ...(download.fileName ? { fileName: download.fileName } : {}),
    });
  }

  importPlainText(text: string, point?: Vec2): ShapeId | null {
    if (!text) return null;
    const viewport = this.editor.camera.getViewportBounds();
    const origin = point ?? {
      x: viewport.x + viewport.w / 2,
      y: viewport.y + viewport.h / 2,
    };
    const id = this.editor.createShape({
      type: 'text',
      x: origin.x,
      y: origin.y,
      props: { ...TextUtil.getPlainTextProps(text, this.editor.activeStyles.peek()), textAlign: 'left' },
    });
    this.editor.setSelectedShapeIds([id]);
    return id;
  }

  async importRaster(
    bytes: Uint8Array,
    declaredMimeType?: string,
    point?: Vec2,
  ): Promise<ShapeId> {
    return this.queueAssetImport({ kind: 'raster', bytes, declaredMimeType, point }).result;
  }

  private createAssetImportTask(
    request: GlideboardAssetImportRequest,
    replaceShapeId?: ShapeId,
  ): GlideboardAssetImportTask {
    this.assertAssetIngress();
    const id = `asset-import:${++this.nextAssetImportId}`;
    const retainedRequest: GlideboardAssetImportRequest = request.kind === 'raster'
      ? { ...request, bytes: new Uint8Array(request.bytes), ...(request.point ? { point: { ...request.point } } : {}) }
      : { ...request, ...(request.point ? { point: { ...request.point } } : {}) };
    const entry: AssetImportEntry = {
      job: Object.freeze({
        id,
        kind: request.kind,
        ...(request.name ? { name: request.name } : {}),
        ...(request.correlationToken ? { correlationToken: request.correlationToken } : {}),
        status: 'queued',
        progress: 0,
        attempt: 1,
      }),
      request: retainedRequest,
      destination: this.captureAssetDestination(),
      expectedAssetId: replaceShapeId ? this.editor.getShape(replaceShapeId)?.props['assetId'] : undefined,
      ...(replaceShapeId ? { replaceShapeId } : {}),
    };
    this.assetImportEntries.set(id, entry);
    this.publishAssetImportJobs();
    return { id, result: this.trackAssetImport(entry, 1) };
  }

  private trackAssetImport(entry: AssetImportEntry, attempt: number): Promise<ShapeId> {
    const result = Promise.resolve().then(() => this.runAssetImport(entry, attempt));
    this.trackAssetOperation(result, () => {
      if (entry.job.attempt === attempt) this.cancelAssetImport(entry.job.id);
    });
    return result;
  }

  private assertAssetIngress(): void {
    if (this.disposalStarted) throw new Error('Glideboard: controller is disposing.');
    if (this.assetCaptureDepth > 0 || this.mutationFenceDepthSignal.peek() > 0) {
      throw Object.assign(new Error('Image imports are paused while the board is being captured.'), {
        category: 'conflict', retryable: true,
      });
    }
    if (this.readOnlySignal.peek()) {
      throw new MutationPermissionError(Object.freeze({ origin: 'local-user', command: 'asset.import', affectedIds: Object.freeze([]) }));
    }
  }

  private captureAssetDestination(): AssetDestination {
    return {
      generation: this.assetDocumentGeneration,
      pageId: this.editor.getActivePageId(),
      viewport: { ...this.editor.camera.getViewportBounds() },
      interactionRevision: this.assetInteractionRevision,
      storeRevision: this.editor.store.revision,
    };
  }

  private assertAssetDestination(destination: AssetDestination, signal: AbortSignal): void {
    signal.throwIfAborted();
    if (this.disposalStarted || destination.generation !== this.assetDocumentGeneration) throw createAbortError();
    if (!this.editor.getPage(destination.pageId)) {
      throw Object.assign(new Error('The image destination page no longer exists.'), { category: 'not-found', retryable: false });
    }
    if (this.readOnlySignal.peek()) {
      throw new MutationPermissionError(Object.freeze({ origin: 'local-user', command: 'asset.import', affectedIds: Object.freeze([]) }));
    }
  }

  private canSelectImportedAsset(destination: AssetDestination): boolean {
    return destination.interactionRevision === this.assetInteractionRevision
      && destination.storeRevision === this.editor.store.revision
      && destination.pageId === this.editor.getActivePageId()
      && !this.editor.interactions.active
      && !this.editor.editingShapeId.peek()
      && this.activePointerIdRef.current === null;
  }

  private trackAssetOperation<T>(result: Promise<T>, cancel: () => void): Promise<T> {
    const operation: PendingAssetOperation = { result, cancel };
    this.pendingAssetOperations.add(operation);
    void result.then(
      () => this.pendingAssetOperations.delete(operation),
      () => this.pendingAssetOperations.delete(operation),
    );
    return result;
  }

  private cancelPendingAssets(): void {
    for (const operation of this.pendingAssetOperations) operation.cancel();
    this.cancelAssetPlacement();
  }

  getPendingAssetCount(): number { return this.pendingAssetOperations.size; }

  async prepareForCapture(
    reason: 'close' | 'publish' | 'export',
    options: { signal?: AbortSignal } = {},
  ): Promise<MutationFence> {
    options.signal?.throwIfAborted();
    if (this.disposalStarted) throw new Error('Glideboard: controller is disposing.');
    if (this.mutationFenceDepthSignal.peek() > 0 && this.pendingAssetOperations.size > 0) {
      throw new Error('Wait for image imports before acquiring a mutation fence.');
    }
    const generation = this.assetDocumentGeneration;
    this.assetCaptureDepth += 1;
    let released = false;
    const releaseIngress = () => {
      if (released) return;
      released = true;
      this.assetCaptureDepth -= 1;
    };
    let removeAbort = () => {};
    try {
      const pending = Promise.allSettled([...this.pendingAssetOperations].map(operation => operation.result));
      const aborted = new Promise<never>((_resolve, reject) => {
        if (!options.signal) return;
        const onAbort = () => reject(options.signal!.reason ?? createAbortError());
        options.signal.addEventListener('abort', onAbort, { once: true });
        removeAbort = () => options.signal!.removeEventListener('abort', onAbort);
        if (options.signal.aborted) onAbort();
      });
      const results = await Promise.race([pending, aborted]);
      options.signal?.throwIfAborted();
      if (this.disposalStarted || generation !== this.assetDocumentGeneration) throw createAbortError();
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) throw Object.assign(new Error('An image import did not complete. Review its result before capturing the board.'), { cause: failed.reason });
      const fence = this.acquireMutationFence(reason);
      return Object.freeze({ reason, release: () => { fence.release(); releaseIngress(); } });
    } catch (error) {
      releaseIngress();
      throw error;
    } finally {
      removeAbort();
    }
  }

  private async runAssetImport(entry: AssetImportEntry, attempt: number): Promise<ShapeId> {
    if (
      this.disposalStarted
      || entry.job.status === 'cancelled'
      || entry.job.attempt !== attempt
    ) throw createAbortError();
    const request = entry.request;
    if (!request) throw new Error(`Asset import job "${entry.job.id}" has no retained source.`);
    const controller = new AbortController();
    entry.controller = controller;
    this.updateAssetImportJob(entry, { status: 'uploading', progress: 0 });

    try {
      let asset: GlideAsset;
      let placement: ReturnType<typeof getAssetImportPlacement> | undefined;
      let persistence: GlideboardAssetPersistence | undefined;
      const commitBeforeDocument = this.assetStorage?.commitOrder === 'before-document';
      let storageCommitted = false;
      this.assertAssetImportActive(entry, attempt, controller);
      if (request.kind === 'svg') {
        const prepared = await createSanitizedSvgAsset(request.source);
        this.assertAssetImportActive(entry, attempt, controller);
        asset = prepared.asset;
        this.reportAssetImportProgress(entry, 1, attempt);
      } else {
        if (!this.assetStorage) {
          throw Object.assign(
            new Error('Glideboard: assetStorage is required to import raster images.'),
            { category: 'unavailable' satisfies GlideboardAssetErrorCategory },
          );
        }
        const prepared = await prepareRasterAsset(request.bytes, request.declaredMimeType);
        this.assertAssetImportActive(entry, attempt, controller);
        asset = prepared.asset;
        if (!entry.replaceShapeId) {
          placement = getAssetImportPlacement(asset, request, entry.destination);
          this.updateAssetImportJob(entry, { preview: Object.freeze({
            ...placement,
            pageId: entry.destination.pageId,
            sourceWidth: asset.props['width'] as number,
            sourceHeight: asset.props['height'] as number,
          }) });
        }
        persistence = await this.assetStorage.prepare(
          prepared.asset,
          controller.signal,
        );
        try {
          this.assertAssetImportActive(entry, attempt, controller);
          if (entry.replaceShapeId) this.validateAssetReplacement(entry.replaceShapeId, asset, entry.expectedAssetId);
          await persistence.stage(
            prepared.bytes,
            controller.signal,
            progress => this.reportAssetImportProgress(entry, progress, attempt),
          );
          this.assertAssetImportActive(entry, attempt, controller);
          if (entry.replaceShapeId) this.validateAssetReplacement(entry.replaceShapeId, asset, entry.expectedAssetId);
        } catch (error) {
          try {
            await persistence.rollback();
          } catch (rollbackError) {
            throw assetCompensationError('Asset staging rollback failed; orphan cleanup is required.', [error, rollbackError]);
          }
          throw error;
        }
        this.reportAssetImportProgress(entry, 1, attempt);
        if (commitBeforeDocument) {
          this.updateAssetImportJob(entry, { status: 'finalizing' });
          try {
            await persistence.commit(controller.signal);
            storageCommitted = true;
            this.assertAssetImportActive(entry, attempt, controller);
          } catch (error) {
            // A confirmed durable asset is retained even if insertion is cancelled.
            // On an ambiguous commit, the host reconciles/cancels its session and
            // must retain any server commit that already won.
            if (!storageCommitted) {
              try { await persistence.rollback(); }
              catch (cleanupError) {
                throw assetCompensationError('Asset commit outcome could not be reconciled.', [error, cleanupError]);
              }
            }
            throw error;
          }
        }
      }

      this.assertAssetImportActive(entry, attempt, controller);
      let shapeId: ShapeId | undefined;
      const previousShape = entry.replaceShapeId
        ? this.editor.store.get(entry.replaceShapeId)
        : undefined;
      const assetPreviouslyExisted = this.editor.store.get(asset.id) !== undefined;
      try {
        shapeId = entry.replaceShapeId
          ? this.commitAssetReplacement(entry.replaceShapeId, asset, entry.expectedAssetId)
          : this.commitAssetImport(asset, request, entry.destination, placement);
        if (persistence && !commitBeforeDocument) {
          try {
            this.updateAssetImportJob(entry, { status: 'finalizing', preview: undefined });
            await persistence.commit(controller.signal);
            this.assertAssetImportActive(entry, attempt, controller);
          } catch (error) {
            let mutationRollbackError: unknown;
            try {
              if (entry.destination.generation === this.assetDocumentGeneration) {
                this.rollbackAssetMutation(shapeId, asset, previousShape, assetPreviouslyExisted);
              }
            } catch (rollbackError) {
              mutationRollbackError = rollbackError;
            }
            try {
              // A loaded replacement may retain this asset. Old-session
              // compensation must not delete storage now owned by that document.
              if (entry.destination.generation === this.assetDocumentGeneration || !this.editor.store.get(asset.id)) {
                await persistence.rollback();
              }
            } catch (storageRollbackError) {
              throw assetCompensationError(
                'Asset commit and compensation failed.',
                [error, ...(mutationRollbackError ? [mutationRollbackError] : []), storageRollbackError],
              );
            }
            if (mutationRollbackError) {
              throw assetCompensationError(
                'Asset commit and editor compensation failed.',
                [error, mutationRollbackError],
              );
            }
            throw error;
          }
        }
      } catch (error) {
        if (!shapeId && persistence && !storageCommitted) {
          try {
            await persistence.rollback();
          } catch (rollbackError) {
            if (isAssetCompensationError(error)) throw error;
            throw assetCompensationError('Asset rollback failed; orphan cleanup is required.', [error, rollbackError]);
          }
        }
        throw error;
      }
      if (!shapeId) throw new Error('Glideboard: asset mutation did not return a shape id.');
      this.updateAssetImportJob(entry, { status: 'complete', progress: 1, shapeId, preview: undefined });
      delete entry.request;
      return shapeId;
    } catch (error) {
      if (isAssetCompensationError(error)) {
        if (entry.job.attempt === attempt) {
          this.updateAssetImportJob(entry, {
            status: 'error',
            preview: undefined,
            error: categorizeAssetError(error),
          });
        }
        throw error;
      }
      if (controller.signal.aborted || isAbortError(error)) {
        if (
          entry.job.attempt === attempt
          && (entry.job.status as GlideboardAssetImportJob['status']) !== 'cancelled'
        ) {
          this.updateAssetImportJob(entry, { status: 'cancelled', preview: undefined });
        }
        throw isAbortError(error) ? error : createAbortError();
      }
      if (entry.job.attempt === attempt) {
        this.updateAssetImportJob(entry, {
          status: 'error',
          preview: undefined,
          error: categorizeAssetError(error),
        });
      }
      throw error;
    } finally {
      if (entry.controller === controller) delete entry.controller;
    }
  }

  private assertAssetImportActive(
    entry: AssetImportEntry,
    attempt: number,
    controller: AbortController,
  ): void {
    if (
      this.disposalStarted
      || controller.signal.aborted
      || !['uploading', 'finalizing'].includes(entry.job.status)
      || entry.job.attempt !== attempt
    ) throw createAbortError();
    this.assertAssetDestination(entry.destination, controller.signal);
  }

  private commitAssetImport(
    asset: GlideAsset,
    request: GlideboardAssetImportRequest,
    destination: AssetDestination,
    { x, y, w, h } = getAssetImportPlacement(asset, request, destination),
  ): ShapeId {
    const selectImported = this.canSelectImportedAsset(destination);
    const sourceShapeId = this.editor.createShapeId(String(asset.type));
    const shapeRecord = {
      id: sourceShapeId,
      kind: 'shape',
      type: asset.type,
      schemaVersion: 0,
      x,
      y,
      rotation: 0,
      parentId: destination.pageId,
      isLocked: request.locked ?? false,
      isHidden: false,
      index: this.editor.generateIndexAbove(destination.pageId),
      props: { w, h, assetId: asset.id, ...(request.kind === 'raster' && request.annotationSurface
        ? { annotationSurface: true } : {}) },
      meta: {},
    };
    const assetExists = this.editor.store.get(asset.id) !== undefined;
    const report = this.editor.importRecords(assetExists
      ? [shapeRecord]
      : [asset as unknown as Record<string, unknown>, shapeRecord], {
      label: asset.type === 'raster-image' ? 'Import Raster Image' : 'Import Sanitized SVG',
      idPolicy: 'reject',
      relationshipPolicy: assetExists ? 'preserve' : 'detach-external',
      preserveExternalKinds: ['page'],
    });
    const importedShapeId = report.idMap[sourceShapeId] as ShapeId;
    if (selectImported) {
      this.editor.setSelectedShapeIds([importedShapeId]);
      if (!request.preserveTool) this.editor.setCurrentTool('select', { preserveSelection: true });
    }
    return importedShapeId;
  }

  private commitAssetReplacement(shapeId: ShapeId, asset: GlideAsset, expectedAssetId?: unknown): ShapeId {
    this.validateAssetReplacement(shapeId, asset, expectedAssetId);
    const assetExists = this.editor.store.get(asset.id) !== undefined;
    this.editor.executeCommand({
      id: 'asset.replace',
      label: 'Replace Asset',
      affectedIds: assetExists ? [shapeId] : [shapeId, asset.id],
      execute: tx => {
        if (!assetExists) tx.insert(asset as unknown as Record<string, unknown>);
        tx.update(shapeId, record => ({
          ...record,
          props: {
            ...(record['props'] as Record<string, unknown>),
            assetId: asset.id,
          },
        }));
      },
    });
    return shapeId;
  }

  private rollbackAssetMutation(
    shapeId: ShapeId,
    asset: GlideAsset,
    previousShape: Record<string, unknown> | undefined,
    assetPreviouslyExisted: boolean,
  ): void {
    this.editor.executeCommand({
      id: 'asset.persistence.rollback',
      label: 'Rollback Asset Persistence',
      affectedIds: assetPreviouslyExisted ? [shapeId] : [shapeId, asset.id],
      execute: tx => {
        if (previousShape) tx.update(shapeId, () => previousShape);
        else tx.remove(shapeId);
        if (!assetPreviouslyExisted) tx.remove(asset.id);
      },
    });
  }

  private validateAssetReplacement(shapeId: ShapeId, asset: GlideAsset, expectedAssetId?: unknown): void {
    const shape = this.editor.getShape(shapeId);
    if (!shape) {
      throw Object.assign(new Error(`Glideboard: shape "${shapeId}" was not found.`), {
        category: 'not-found' satisfies GlideboardAssetErrorCategory,
        retryable: false,
      });
    }
    if (shape.type !== asset.type) {
      throw Object.assign(new Error('Glideboard: replacement asset type must match the shape type.'), {
        category: 'unsupported-format' satisfies GlideboardAssetErrorCategory,
        retryable: false,
      });
    }
    if (this.editor.isShapeEffectivelyLocked(shapeId)) {
      throw Object.assign(new Error(`Glideboard: shape "${shapeId}" is locked.`), {
        category: 'permission' satisfies GlideboardAssetErrorCategory,
        retryable: false,
      });
    }
    if (expectedAssetId !== undefined && shape.props['assetId'] !== expectedAssetId) {
      throw Object.assign(new Error('The image was replaced while this upload was pending.'), {
        category: 'conflict' satisfies GlideboardAssetErrorCategory, retryable: false,
      });
    }
  }

  private reportAssetImportProgress(
    entry: AssetImportEntry,
    progress: number,
    attempt: number,
  ): void {
    if (
      entry.job.status !== 'uploading'
      || entry.job.attempt !== attempt
      || !Number.isFinite(progress)
    ) return;
    const normalized = Math.max(entry.job.progress, Math.min(1, Math.max(0, progress)));
    if (normalized !== entry.job.progress) this.updateAssetImportJob(entry, { progress: normalized });
  }

  private updateAssetImportJob(
    entry: AssetImportEntry,
    patch: Partial<GlideboardAssetImportJob>,
  ): void {
    entry.job = Object.freeze({ ...entry.job, ...patch });
    this.publishAssetImportJobs();
  }

  private publishAssetImportJobs(): void {
    this.assetImportJobsSignal.value = Object.freeze(
      [...this.assetImportEntries.values()].map(entry => entry.job),
    );
  }

  replaceDocument(
    document: GlideDocument,
    options: { resetSessionState?: boolean } = {},
  ): LoadReport {
    const report = this.editor.replaceDocument(document);
    this.assetDocumentGeneration += 1;
    this.cancelPendingAssets();
    if (options.resetSessionState ?? true) {
      this.editor.resetSessionState();
      this.textStyleTargetIdSignal.value = null;
      this.setArrowRouteStyle('ortho');
      this.setConnectorPreset('arrow');
      this.editor.setCurrentTool(this.readOnlySignal.peek() ? 'hand' : 'select');
      this.isCanvasDraggingRef.current = false;
      this.deferredToolRestoreRef.current = null;
    }

    // Replacement is an acknowledged baseline, not a user edit. Retire any
    // save of the previous document and establish a clean tracking generation.
    this.documentTrackingGeneration += 1;
    this.documentChangeGeneration += 1;
    this.documentDirty = false;
    this.documentSaveRetryAttempt = 0;
    this.cancelPendingDocumentChange();
    this.documentSaveAbortController?.abort();
    return report;
  }

  domId(name: string): string {
    return `${this.domIdPrefix}-${name}`;
  }

  setCanvasElement(element: HTMLElement | null): void {
    this.canvasElement = element;
  }

  getCanvasElement(): HTMLElement | null {
    return this.canvasElement;
  }

  setReadOnly(readOnly: boolean): void {
    if (this.readOnlySignal.peek() === readOnly) {
      return;
    }

    if (readOnly) {
      this.cancelAssetPlacement();
      this.editor.cancelEditing(false, true);
      this.textStyleTargetIdSignal.value = null;
    }

    // Change authorization before any downgrade cleanup can trigger callbacks.
    this.readOnlySignal.value = readOnly;

    if (readOnly) {
      this.penModeSignal.value = false;
      this.cancelPendingAssets();
      // Edit → View
      this.editor.interactions.cancel();
      this.editor.clearBindingPreview();

      const pointerId = this.activePointerIdRef.current;
      if (pointerId !== null && this.canvasElement?.hasPointerCapture?.(pointerId)) {
        this.canvasElement.releasePointerCapture(pointerId);
      }
      this.activePointerIdRef.current = null;

      this.isCanvasDraggingRef.current = false;
      this.deferredToolRestoreRef.current = null;

      this.editor.setCurrentTool('hand');
    } else {
      // View → Edit
      this.editor.setCurrentTool('select');
    }
  }

  setCurrentTool(toolId: string): void {
    if (this.readOnlySignal.peek() && toolId !== 'hand') {
      throw new MutationPermissionError(Object.freeze({
        origin: 'local-user',
        command: 'tool.select',
        affectedIds: Object.freeze([]),
      }));
    }
    this.editor.setCurrentTool(toolId);
  }

  activateEraser(): void {
    this.setCurrentTool(this.eraserToolSignal.peek());
  }

  bindPreferences(key: string, storage?: GlideboardPreferenceStorage): () => void {
    this.persistCreationStylesGlobally = false;
    const unbind = bindBoardPreferences(this, key, storage);
    return () => {
      unbind();
      this.persistCreationStylesGlobally = true;
    };
  }

  setCreationStyleDefaults(props: Record<string, unknown>): void {
    this.editor.activeStyles.value = { ...this.editor.activeStyles.peek(), ...props };
    if (!this.persistCreationStylesGlobally) return;
    const savedStyles = readCreationStyles(props);
    if (Object.keys(savedStyles).length === 0) return;
    try {
      window.localStorage.setItem(CREATION_STYLES_STORAGE_KEY,
        JSON.stringify({ ...loadCreationStyles(), ...savedStyles }));
    } catch {
      // The current board can still use the defaults when storage is unavailable.
    }
  }

  setArrowRouteStyle(routeStyle: ArrowRouteStyle): void {
    this.editor.arrowRouteStyle = routeStyle;
    this.arrowRouteStyleSignal.value = routeStyle;
  }

  private setArrowheads(
    arrowheadStart: ArrowheadStyle,
    arrowheadEnd: ArrowheadStyle,
  ): void {
    this.editor.arrowheadStart = arrowheadStart;
    this.editor.arrowheadEnd = arrowheadEnd;
    this.arrowheadStartSignal.value = arrowheadStart;
    this.arrowheadEndSignal.value = arrowheadEnd;
    this.arrowPresetSignal.value = getConnectorPreset(arrowheadStart, arrowheadEnd);
  }

  setArrowheadStart(arrowheadStart: ArrowheadStyle): void {
    this.setArrowheads(arrowheadStart, this.editor.arrowheadEnd);
  }

  setArrowheadEnd(arrowheadEnd: ArrowheadStyle): void {
    this.setArrowheads(this.editor.arrowheadStart, arrowheadEnd);
  }

  setConnectorPreset(preset: ConnectorPreset): void {
    const { arrowheadStart, arrowheadEnd } = getPresetArrowheads(preset);
    this.setArrowheads(arrowheadStart, arrowheadEnd);
  }

  clearDocument(): void {
    const ids = this.editor.serialize().records
      .filter(record => record.kind !== 'page')
      .map(record => String(record.id ?? ''))
      .filter(Boolean);
    if (ids.length > 0) {
      this.editor.executeCommand({
        id: 'document.clear',
        label: 'Clear Document',
        affectedIds: ids,
        execute: tx => {
          for (const id of ids) tx.remove(id);
        },
      });
    }
    this.editor.setSelectedShapeIds([]);
    this.editor.stopEditing();
    this.editor.clearBindingPreview();
    this.editor.camera.setCamera({ x: 0, y: 0, z: 1 });
  }

  attachCollaboration(config: GlideboardCollaborationConfig): () => void {
    this.detachCollaboration();
    this.collaborationConfig = config;

    const cleanupBinding = bindGlideboardCollaboration(
      this.editor,
      config,
      this.remoteMutationCapability,
    );
    this.collaborationCheckpoints = cleanupBinding.checkpoints;
    const cleanupPresence = config.provider?.awareness || config.user
      ? this.attachPresence(config.provider, config.user)
      : null;
    const fragments = (config.doc as Y.Doc).getMap<Y.XmlFragment>(RICH_TEXT_FRAGMENTS_KEY);
    const handleFragmentChange = () => {
      this.collaborationTextVersionSignal.value += 1;
    };
    fragments.observeDeep(handleFragmentChange);
    const cleanupFragments = this.editor.store.listen(changes => {
      (config.doc as Y.Doc).transact(() => {
        for (const delta of changes.deltas) {
          if (delta.after === null) fragments.delete(delta.id);
        }
      });
    });
    let active = true;
    const cleanup = () => {
      if (!active) return;
      active = false;
      cleanupBinding();
      fragments.unobserveDeep(handleFragmentChange);
      this.collaborationTextVersionSignal.value += 1;
      cleanupFragments();
      if (this.collaborationCheckpoints === cleanupBinding.checkpoints) {
        this.collaborationCheckpoints = null;
      }
      cleanupPresence?.();
      if (this.collaborationCleanup === cleanup) {
        this.collaborationCleanup = null;
        this.collaborationConfig = null;
      }
    };

    this.collaborationCleanup = cleanup;
    return cleanup;
  }

  detachCollaboration(): void {
    const cleanup = this.collaborationCleanup;
    this.collaborationCleanup = null;
    cleanup?.();
    this.collaborationConfig = null;
  }

  getCanvasTextCollaboration(shapeId: ShapeId, options: { create?: boolean } = {}) {
    const config = this.collaborationConfig;
    if (!config) return undefined;
    const doc = config.doc as Y.Doc;
    const fragments = doc.getMap<Y.XmlFragment>(RICH_TEXT_FRAGMENTS_KEY);
    let fragment = fragments.get(shapeId);
    if (!(fragment instanceof Y.XmlFragment) && options.create !== false) {
      doc.transact(() => {
        fragment = new Y.XmlFragment();
        fragments.set(shapeId, fragment);
      });
    }
    if (!(fragment instanceof Y.XmlFragment)) return undefined;
    return {
      fragment,
      awareness: config.provider?.awareness,
      user: config.user ?? undefined,
    };
  }

  getCollaborationCheckpoints(): CollaborationCheckpointSource {
    const checkpoints = this.collaborationCheckpoints;
    if (!checkpoints) {
      throw new Error('Glideboard collaboration projection is not attached.');
    }
    return checkpoints;
  }

  captureProjectionTarget(): Promise<ProjectionTarget> {
    return this.getCollaborationCheckpoints().captureTarget();
  }

  acquireMutationFence(reason: 'close' | 'publish' | 'export'): MutationFence {
    this.mutationFenceDepthSignal.value += 1;
    let active = true;
    return Object.freeze({
      reason,
      release: () => {
        if (!active) return;
        active = false;
        this.mutationFenceDepthSignal.value = Math.max(0, this.mutationFenceDepthSignal.peek() - 1);
      },
    });
  }

  async settleActiveEdit(policy: 'commit' | 'cancel'): Promise<void> {
    this.editor.interactions.cancel();
    this.editor.clearBindingPreview();
    if (policy === 'commit' && this.editor.textEditing.session.peek()) {
      this.fencedSettlementSignal.value = true;
      try {
        if (!this.editor.commitEditing(false)) {
          // A concurrent same-field change must never be overwritten during
          // close/publish. Preserve the local draft and keep the canonical one.
          this.editor.cancelEditing(false, true);
        }
      } finally {
        this.fencedSettlementSignal.value = false;
      }
    } else {
      this.editor.cancelEditing(false, policy === 'cancel');
    }
    await Promise.resolve();
  }

  async exportSvgAtTarget(options: import('./types.js').GlideboardExportSvgOptions = {}): Promise<string> {
    if (!options.target) {
      const fence = await this.prepareForCapture('export');
      try { return await this.exportSvgContent(options); }
      finally { fence.release(); }
    }
    return this.exportSvgContent(options);
  }

  private async exportSvgContent(options: import('./types.js').GlideboardExportSvgOptions): Promise<string> {
    const expected = options.target;
    if (expected) this.assertProjectionTarget(await this.captureProjectionTarget(), expected);
    const shapeIds = options.shapeIds
      ? [...options.shapeIds]
      : this.editor.getShapes().map(shape => shape.id);
    const svg = await this.editor.exportToPortableSvg(shapeIds, {
      resolutionContext: options.resolutionContext ?? this.assetResolutionContext,
      exportRasterAsset: async asset => ({
        kind: 'self-contained',
        bytes: (await this.downloadAsset(String(asset.id), undefined,
          options.resolutionContext ?? this.assetResolutionContext)).bytes,
      }),
    });
    if (expected) this.assertProjectionTarget(await this.captureProjectionTarget(), expected);
    return svg;
  }

  async createPortableFragment(
    options: import('./types.js').GlideboardCreatePortableFragmentOptions,
  ): Promise<PortableBoardFragment | null> {
    // Clipboard capture must read the selected records synchronously. Cut removes
    // them immediately after this call, while byte downloads finish asynchronously.
    if (!this.assetStorage?.download || !this.assetStorage.retainReferences) {
      throw new Error('Glideboard: portable export requires asset download and retention storage hooks.');
    }
    const controller = new AbortController();
    const context = options.resolutionContext ?? this.assetResolutionContext;
    return this.editor.createPortableBoardFragment(options.shapeIds, {
      resolutionContext: context,
      exportRasterAsset: async asset => ({
        kind: 'self-contained',
        bytes: (await this.downloadAsset(String(asset.id), controller.signal, context)).bytes,
      }),
      retainAssetReferences: assetIds => this.assetStorage!.retainReferences!(assetIds, context, controller.signal),
    });
  }

  async pastePortableFragment(
    fragment: PortableBoardFragment,
    options: import('./types.js').GlideboardPastePortableFragmentOptions = {},
  ): Promise<ShapeId[]> {
    this.assertAssetIngress();
    const operation = new AbortController();
    return this.trackAssetOperation(
      this.pastePortableFragmentAt(fragment, options.point, this.captureAssetDestination(), operation.signal),
      () => operation.abort(),
    );
  }

  async placeLibraryShape(
    entry: GlideboardShapeLibraryEntry,
    { point, signal }: { point?: Vec2; signal: AbortSignal },
  ): Promise<ShapeId[]> {
    this.assertAssetIngress();
    const destination = this.captureAssetDestination();
    signal.throwIfAborted();
    const fragment = await entry.loadFragment(signal);
    this.assertAssetIngress();
    this.assertAssetDestination(destination, signal);
    if (destination.pageId !== this.editor.getActivePageId()) throw createAbortError();

    validatePortableBoardFragmentStructure(fragment);
    if (fragment.rootIds.length === 0) throw new Error('This library shape is empty.');
    const { x, y, w, h } = destination.viewport;
    const center = point ?? { x: x + w / 2, y: y + h / 2 };
    const origin = { x: center.x - fragment.sourceBounds.w / 2, y: center.y - fragment.sourceBounds.h / 2 };
    const operation = new AbortController();
    const abort = () => operation.abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      return await this.trackAssetOperation(
        this.pastePortableFragmentAt(fragment, origin, destination, operation.signal, true),
        abort,
      );
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  private pastePortableFragmentAt(
    fragment: PortableBoardFragment,
    requestedPoint: Vec2 | undefined,
    destination: AssetDestination,
    signal: AbortSignal,
    selectToolAfterPlacement = false,
  ): Promise<ShapeId[]> {
    let point = requestedPoint;
    const sourceDocumentId = fragment?.resolutionContext?.documentId;
    const sameDocument = sourceDocumentId && sourceDocumentId === this.assetResolutionContext?.documentId;
    const bounds = fragment?.sourceBounds;
    if (!point && !sameDocument && bounds && Number.isFinite(bounds.w) && Number.isFinite(bounds.h)) {
      const viewport = this.editor.getViewportBounds();
      point = {
        x: viewport.minX + (viewport.w - bounds.w) / 2,
        y: viewport.minY + (viewport.h - bounds.h) / 2,
      };
    }
    let selectImported = false;
    const result = this.editor.pastePortableBoardFragment(fragment, {
      point,
      signal,
      targetPageId: destination.pageId,
      select: false,
      beforeCommit: () => {
        this.assertAssetDestination(destination, signal);
        selectImported = this.canSelectImportedAsset(destination);
      },
      materializeRasterAsset: (payload, asset, context) => {
        const storage = this.assetStorage;
        if (!storage?.materializePortableAsset) {
          throw new Error('This shape needs image storage to place its assets.');
        }
        return storage.materializePortableAsset(payload, asset, context, signal);
      },
    }).then(ids => {
      if (selectImported && ids.length) {
        this.editor.setSelectedShapeIds(ids);
        if (selectToolAfterPlacement) this.editor.setCurrentTool('select', { preserveSelection: true });
      }
      return ids;
    });
    return result;
  }

  private assertProjectionTarget(actual: ProjectionTarget, expected: ProjectionTarget): void {
    if (
      actual.storeRevision !== expected.storeRevision ||
      actual.yjs.transactionSequence !== expected.yjs.transactionSequence ||
      actual.yjs.stateDigest !== expected.yjs.stateDigest
    ) {
      throw new Error('Glideboard projection changed while capturing the requested target.');
    }
  }

  attachPresence(
    provider?: GlideboardCollaborationProvider | null,
    user?: GlideboardUser | null,
  ): () => void {
    const awareness = provider?.awareness ?? null;
    const previousBinding = this.presenceBinding;
    const existingOwner = awareness
      ? awarenessPresenceOwners.get(awareness)
      : undefined;

    // One awareness instance represents one local Yjs client state. If two
    // boards shared it, their user and cursor fields would overwrite each
    // other, and unmounting either board could clear the other's presence.
    if (existingOwner && existingOwner !== this.presenceOwner) {
      throw new Error(
        'Glideboard: a collaboration awareness provider cannot be shared by multiple boards.',
      );
    }

    if (previousBinding) {
      if (previousBinding.awareness === awareness) {
        // React StrictMode replays effects. Hand ownership to the replacement
        // binding without broadcasting a transient departure in between.
        previousBinding.active = false;
        previousBinding.cleanupScheduled = false;
        previousBinding.pageSubscription?.();
        previousBinding.awarenessSubscription?.();
        this.presenceBinding = null;
      } else {
        this.releasePresenceBinding(previousBinding);
      }
    }

    const binding: PresenceBinding = {
      awareness,
      owner: this.presenceOwner,
      active: true,
      cleanupScheduled: false,
    };
    this.presenceBinding = binding;
    this.awarenessSignal.value = awareness;

    if (awareness) {
      awarenessPresenceOwners.set(awareness, binding.owner);
      awareness.setLocalStateField('user', user
        ? {
          id: user.id,
          name: user.name,
          color: user.color,
        }
        : null);
      awareness.setLocalStateField('pageId', this.editor.getActivePageId());
      let initialPageNotification = true;
      binding.pageSubscription = this.editor.activePageId.subscribe(pageId => {
        if (initialPageNotification) {
          initialPageNotification = false;
          return;
        }
        awareness.setLocalStateField('pageId', pageId);
        awareness.setLocalStateField('canvasCursor', null);
      });
      const syncRemoteTextEditing = () => {
        const next = new Set(
          safeAwarenessEntries(awareness.getStates())
            .filter(entry => entry.clientId !== awareness.clientID && entry.textEditing)
            .map(entry => entry.textEditing!.shapeId),
        );
        const current = this.remoteTextEditingShapeIdsSignal.peek();
        if (next.size === current.size && [...next].every(id => current.has(id))) return;
        this.remoteTextEditingShapeIdsSignal.value = next;
      };
      syncRemoteTextEditing();
      awareness.on('change', syncRemoteTextEditing);
      binding.awarenessSubscription = () => awareness.off('change', syncRemoteTextEditing);
    }

    const cleanup = () => {
      if (!binding.active || binding.cleanupScheduled) return;
      binding.cleanupScheduled = true;
      queueMicrotask(() => {
        if (!binding.active || !binding.cleanupScheduled) return;
        this.releasePresenceBinding(binding);
      });
    };
    return cleanup;
  }

  detachPresence(): void {
    const binding = this.presenceBinding;
    if (binding) this.releasePresenceBinding(binding);
    this.awarenessSignal.value = null;
  }

  configureDocumentChanges(
    handler: DocumentChangeHandler | null | undefined,
    debounceMs = 500,
  ): void {
    const nextHandler = handler ?? null;
    const hadHandler = this.documentChangeHandler !== null;
    const debounceChanged = this.documentChangeDebounceMs !== debounceMs;
    this.documentChangeHandler = nextHandler;
    this.documentChangeDebounceMs = debounceMs;

    if (!this.documentChangeHandler) {
      this.cancelPendingDocumentChange();
      return;
    }

    // Callback identity is live configuration only. Replacing an inline
    // callback must not restart a pending debounce or manufacture another
    // save while an earlier callback is in flight. The timer reads the latest
    // handler when it starts; actual store changes are what mark us dirty.
    if (this.documentDirty && (!hadHandler || debounceChanged)) {
      this.scheduleDocumentChange();
    }
  }

  startDocumentChangeTracking(): () => void {
    this.stopDocumentChangeTracking();
    const disposeSubscription = this.editor.store.listen(changes => {
      if (changes.scope === 'ephemeral') return;
      this.documentDirty = true;
      this.documentSaveRetryAttempt = 0;
      this.scheduleDocumentChange();
    });

    let active = true;
    const cleanup = () => {
      if (!active) return;
      active = false;
      disposeSubscription();
      if (this.documentChangeDispose === cleanup) {
        this.documentChangeDispose = null;
        this.documentTrackingGeneration += 1;
        this.cancelPendingDocumentChange();
      }
    };
    this.documentChangeDispose = cleanup;
    if (this.documentDirty) this.scheduleDocumentChange();
    return cleanup;
  }

  stopDocumentChangeTracking(): void {
    const cleanup = this.documentChangeDispose;
    if (cleanup) {
      cleanup();
    } else {
      this.documentTrackingGeneration += 1;
      this.cancelPendingDocumentChange();
    }
  }

  async flush(): Promise<void> {
    this.cancelPendingDocumentChange();

    // Serialize callbacks and keep draining if the document changes while a
    // prior callback is awaiting I/O.
    while (true) {
      const inFlight = this.documentSaveInFlight;
      if (inFlight) {
        await inFlight;
        continue;
      }
      if (!this.documentDirty || !this.documentChangeHandler) return;
      this.cancelPendingDocumentChange();
      await this.startDocumentSave();
    }
  }

  attachDebugApi(debugApiKey: string): () => void {
    if (typeof window === 'undefined' || !debugApiKey) return () => { };

    const api = {
      reset: () => {
        this.clearAssetImportHistory();
        this.clearDocument();
      },
      setCurrentTool: (id: string) => this.setCurrentTool(id),
      configureAssetPlacement: (config: GlideboardAssetPlacementConfig) => (
        this.configureAssetPlacement(config)
      ),
      getCurrentToolId: () => this.editor.currentToolId.peek(),
      callTool: async (name: CanvasToolName, input: unknown) => this.toolServer.callTool(name, input),
      getToolManifest: () => this.toolServer.generateToolManifest(),
      getAIContext: (opts?: { viewport?: boolean }) => this.editor.getAIContext(opts),
      getDocument: () => this.editor.serialize(),
      getPresenceStates: () => Array.from(this.awarenessSignal.peek()?.getStates() ?? []),
      getAcceptanceState: (context?: AssetResolutionContext) => {
        const records = this.editor.serialize().records;
        const assets = records
          .filter((record): record is GlideAsset => record.kind === 'asset')
          .map(asset => ({
            id: String(asset.id),
            type: asset.type,
            resolvedUrl: this.editor.resolveAssetUrl(asset, context ?? this.assetResolutionContext),
          }));
        return {
          recordCount: records.length,
          shapeCount: records.filter(record => record.kind === 'shape').length,
          assetCount: assets.length,
          rasterShapeCount: records.filter(record => record.kind === 'shape' && record.type === 'raster-image').length,
          assets,
          history: {
            undoDepth: this.editor.history.undoStack.length,
            redoDepth: this.editor.history.redoStack.length,
          },
        };
      },
      duplicateShapes: (ids: string[], offset?: Vec2) => this.editor.duplicateShapes(ids as ShapeId[], offset),
      undo: () => this.editor.undo(),
      redo: () => this.editor.redo(),
      createPortableFragment: (shapeIds: string[], context?: AssetResolutionContext) => (
        this.createPortableFragment({ shapeIds: shapeIds as ShapeId[], resolutionContext: context })
      ),
      pastePortableFragment: (fragment: PortableBoardFragment, point?: Vec2) => (
        this.pastePortableFragment(fragment, { point })
      ),
      exportSvg: (shapeIds?: string[], context?: AssetResolutionContext) => this.exportSvgAtTarget({
        shapeIds: shapeIds as ShapeId[] | undefined,
        resolutionContext: context,
      }),
      getSelection: () => this.editor.getSelectedShapeIds(),
      getFocusedGroupId: () => this.editor.focusedGroupId.peek(),
      getShapeLocalBounds: (id: string) => this.editor.getShapeLocalBounds(id as ShapeId),
      takeScreenshot: (box?: Box2d) => this.editor.takeScreenshot(box),
      select: (ids: string[]) => this.editor.setSelectedShapeIds(ids as any),
      getSmartRoutingSnapshot: () => this.editor.getSmartRoutingSnapshot(),
      getArrowRoutePoints: (id: string): Vec2[] | null => {
        const shape = this.editor.getShape(id as any);
        if (!shape || shape.type !== 'arrow') return null;
        return resolveArrowRoute(this.editor as any, shape as any).worldPoints;
      },
    };

    (window as any)[debugApiKey] = api;
    let active = true;
    const cleanup = () => {
      if (!active) return;
      active = false;
      if ((window as any)[debugApiKey] === api) {
        delete (window as any)[debugApiKey];
      }
      this.debugCleanups.delete(cleanup);
    };
    this.debugCleanups.add(cleanup);
    return cleanup;
  }

  dispose(options: GlideboardDisposeOptions = {}): Promise<void> {
    if (this.disposalPromise) return this.disposalPromise;
    this.disposalStarted = true;
    this.cancelPendingAssets();
    for (const entry of this.assetImportEntries.values()) entry.controller?.abort();
    if (options.pendingSave !== 'flush') this.documentSaveAbortController?.abort();
    this.detachCollaboration();
    this.detachPresence();

    const finishDisposal = () => {
      this.clearAssetImportHistory();
      this.cancelAssetPlacement();
      this.editor.interactions.cancel();
      this.documentChangeHandler = null;
      this.documentDirty = false;
      this.documentSaveRetryAttempt = 0;
      for (const cleanup of [...this.debugCleanups]) cleanup();
      this.isCanvasDraggingRef.current = false;
      this.deferredToolRestoreRef.current = null;
      this.canvasElement = null;
    };

    this.disposalPromise = (async () => {
      await Promise.allSettled([...this.pendingAssetOperations].map(operation => operation.result));
      this.stopDocumentChangeTracking();
      this.cancelPendingDocumentChange();
      if (options.pendingSave === 'flush') await this.flush();
    })().finally(finishDisposal);

    return this.disposalPromise;
  }

  private scheduleDocumentChange(delayMs = this.documentChangeDebounceMs): void {
    this.cancelPendingDocumentChange();
    if (
      !this.documentChangeDispose ||
      !this.documentDirty ||
      !this.documentChangeHandler ||
      this.documentSaveInFlight
    ) {
      return;
    }

    const generation = this.documentChangeGeneration;
    this.documentChangeTimer = setTimeout(() => {
      if (generation !== this.documentChangeGeneration) return;
      this.documentChangeTimer = null;
      void this.startDocumentSave().catch(error => {
        console.error('[Glideboard] onDocumentChange failed:', error);
      });
    }, Math.max(0, delayMs));
  }

  private startDocumentSave(): Promise<void> {
    if (this.documentSaveInFlight) return this.documentSaveInFlight;
    if (!this.documentDirty || !this.documentChangeHandler) return Promise.resolve();

    const handler = this.documentChangeHandler;
    const document = this.editor.serialize();
    const trackingGeneration = this.documentTrackingGeneration;
    const abortController = new AbortController();
    this.documentSaveAbortController = abortController;
    this.documentDirty = false;
    let failed = false;

    let savePromise!: Promise<void>;
    savePromise = (async () => {
      try {
        await Promise.resolve().then(() => handler(document, { signal: abortController.signal }));
        if (trackingGeneration === this.documentTrackingGeneration) {
          this.documentSaveRetryAttempt = 0;
        }
      } catch (error) {
        failed = true;
        if (trackingGeneration === this.documentTrackingGeneration) {
          this.documentDirty = true;
          this.documentSaveRetryAttempt += 1;
        }
        throw error;
      } finally {
        if (this.documentSaveInFlight === savePromise) {
          this.documentSaveInFlight = null;
        }
        if (this.documentSaveAbortController === abortController) {
          this.documentSaveAbortController = null;
        }
        const shouldSchedule = Boolean(
          this.documentChangeDispose &&
          this.documentDirty &&
          this.documentChangeHandler
        );

        if (shouldSchedule && failed && this.documentSaveRetryAttempt <= MAX_AUTOMATIC_SAVE_RETRIES) {
          const baseDelay = Math.max(100, this.documentChangeDebounceMs);
          const retryDelay = Math.min(
            MAX_AUTOMATIC_RETRY_DELAY_MS,
            baseDelay * (2 ** (this.documentSaveRetryAttempt - 1)),
          );
          this.scheduleDocumentChange(retryDelay);
        } else if (shouldSchedule && !failed) {
          this.scheduleDocumentChange();
        }
      }
    })();

    this.documentSaveInFlight = savePromise;
    return savePromise;
  }

  private cancelPendingDocumentChange(): void {
    this.documentChangeGeneration += 1;
    if (this.documentChangeTimer) {
      clearTimeout(this.documentChangeTimer);
      this.documentChangeTimer = null;
    }
  }

  private releasePresenceBinding(binding: PresenceBinding): void {
    if (!binding.active) return;
    binding.active = false;
    binding.cleanupScheduled = false;
    binding.pageSubscription?.();
    binding.awarenessSubscription?.();
    this.remoteTextEditingShapeIdsSignal.value = new Set();

    const { awareness } = binding;
    if (awareness && awarenessPresenceOwners.get(awareness) === binding.owner) {
      awareness.setLocalStateField('canvasCursor', null);
      awareness.setLocalStateField('user', null);
      awareness.setLocalStateField('pageId', null);
      awarenessPresenceOwners.delete(awareness);
    }

    if (this.presenceBinding === binding) {
      this.presenceBinding = null;
      this.awarenessSignal.value = null;
    }
  }
}
