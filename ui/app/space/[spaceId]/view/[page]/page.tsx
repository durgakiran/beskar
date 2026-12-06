import PdfExportButton from "@editor/PdfExportButton";
import type { Editor } from "@tiptap/core";
import WhiteboardHistoryV2 from '@components/WhiteboardHistoryV2';
import WhiteboardDeleteV2 from '@components/WhiteboardDeleteV2';

import ReadOnlyContentMain, { type ReadOnlyBreadcrumb, type ReadOnlyCapabilities, type ReadOnlyMeta } from "@components/ReadOnlyContentMain";
import ToastComponent from "@components/ui/ToastComponent";
import { lazy, Suspense } from "react";
import WhiteboardPreviewV2 from "@components/WhiteboardPreviewV2";
import type { PageNavigation, PublishedBoard } from "app/core/whiteboard/v2/api";
import { downloadPublishedWhiteboard, type WhiteboardDownloadFormat } from "app/core/whiteboard/v2/download";
const WhiteboardEditor = lazy(() => import("@components/WhiteboardEditor"));
import { TipTap, AttachmentPanel } from "@editor";
import type { AttachmentRef } from "@durgakiran/editor";
import { useGet, useDelete } from "@http/hooks";
import { Button, Spinner, Flex, Box, Text, Dialog } from "@radix-ui/themes";
import {  useNavigate , useParams } from "react-router-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBrowserTabTitle } from "app/core/hooks/useBrowserTabTitle";

interface ViewSpaceState {
    name: string;
    archivedAt?: string | null;
}

interface ViewResponseData {
    pageId: number;
    spaceId: string;
    pageType: "document" | "whiteboard";
    title: string;
    document: any | null;
    breadcrumbs: ReadOnlyBreadcrumb[];
    space: ViewSpaceState;
    capabilities: ReadOnlyCapabilities;
    meta: ReadOnlyMeta;
    attachments: AttachmentRef[];
}

interface PageMetadataResponse {
    data: PageNavigation;
    status: string;
}

export default function Page() {
    const { page, spaceId } = useParams() as any;
    const workerRef = useRef<Worker | null>(null);
    const [workerInitiated, setWorkerInitiated] = useState(false);
    const [workerError, setWorkerError] = useState<string | null>(null);
    const [content, setContent] = useState();
    const [pdfOpen, setPdfOpen] = useState(false);
    const [pdfEditor, setPdfEditor] = useState<Editor | null>(null);
    const [publication, setPublication] = useState<{ key: string; board: PublishedBoard }>();
    const downloadRequest = useRef<AbortController | null>(null);
    const [downloadStatus, setDownloadStatus] = useState<{ format: WhiteboardDownloadFormat; failed: boolean }>();
    const [isSidePanelOpen, setIsSidePanelOpen] = useState(false);
    const [showDeleteDialog, setShowDeleteDialog] = useState(false);
    const [isMobileViewport, setIsMobileViewport] = useState(false);
    const [isTabletViewport, setIsTabletViewport] = useState(false);
    const navigate = useNavigate();

    const [{ isLoading: loadingDocument, data: documentData, errors: documentErrors }, fetchDocument] = useGet<{ data: ViewResponseData | null; status: string }>(`editor/space/${spaceId}/page/${page}`);
    const [{ isLoading: loadingDelete, data: deleteData, errors: deleteErrors }, deletePageRequest] = useDelete<{ rowsAffected: number }, null>(`editor/space/${spaceId}/page/${page}/delete`);
    const [{ isLoading: loadingMetadata, data: metadata, errors: metaErrors }, getMetadata] = useGet<PageMetadataResponse>(`editor/space/${spaceId}/page/${page}/metadata`);

    const pageType = metadata?.data?.type;
    const viewData = documentData?.data ?? null;
    const boardKey = `${spaceId}:${page}`;
    const isPublishedWhiteboardView = pageType === "whiteboard" && metadata?.data.contentApiVersion === 2;
    const publishedBoard = isPublishedWhiteboardView && publication?.key === boardKey ? publication.board : undefined;
    const title = publishedBoard?.snapshot.title || viewData?.title || viewData?.document?.title || "";
    useBrowserTabTitle(title, viewData ? "Untitled" : "Page");
    const onPublished = useCallback((board: PublishedBoard) => setPublication({ key: boardKey, board }), [boardKey]);
    const attachments = viewData?.attachments ?? [];
    const commentPresentation = isMobileViewport || isTabletViewport ? "bottom-sheet" : "docked";
    const shellCapabilities = useMemo<ReadOnlyCapabilities | null>(() => {
        if (!viewData) return null;
        if (pageType !== "whiteboard") return viewData.capabilities;
        return {
            ...viewData.capabilities,
            canComment: false,
        };
    }, [pageType, viewData]);

    useEffect(() => {
        const syncViewport = () => {
            const width = window.innerWidth;
            setIsMobileViewport(width < 768);
            setIsTabletViewport(width >= 768 && width < 1024);
        };

        syncViewport();
        window.addEventListener("resize", syncViewport);
        return () => window.removeEventListener("resize", syncViewport);
    }, []);

    useEffect(() => {
        if (pageType !== "document") {
            setWorkerInitiated(false);
            workerRef.current?.terminate();
            workerRef.current = null;
            return;
        }

        workerRef.current = new Worker("/workers/editor.js", { type: "module" });
        workerRef.current.onmessage = (e) => {
            switch (e.data.type) {
                case "initiated":
                    setWorkerInitiated(true);
                    break;
                case "editorData":
                    setContent(JSON.parse(e.data.data));
                    break;
                case "error":
                    setWorkerError(e.data.error);
                    break;
                default:
                    break;
            }
        };
        workerRef.current.onerror = (e) => {
            console.error(e);
        };
        workerRef.current.postMessage({ type: "init" });
        return () => {
            workerRef.current?.terminate();
        };
    }, [pageType]);

    useEffect(() => {
        getMetadata();
    }, [getMetadata]);

    useEffect(() => {
        setDownloadStatus(undefined);
        return () => {
            downloadRequest.current?.abort();
            downloadRequest.current = null;
        };
    }, [boardKey]);

    useEffect(() => {
        if (!pageType) return;
        if (pageType === "document") {
            if (!workerInitiated) return;
            fetchDocument();
            return;
        }
        fetchDocument();
    }, [fetchDocument, pageType, workerInitiated]);

    useEffect(() => {
        if (viewData?.document) {
            workerRef.current?.postMessage({ type: "doc", data: viewData.document });
        } else {
            setContent(undefined);
        }
    }, [viewData?.document]);

    useEffect(() => {
        if (deleteData) {
            navigate(`/space/${spaceId}`);
        }
    }, [deleteData, navigate, spaceId]);

    const onEdit = () => {
        navigate(`/edit/${spaceId}/${page}`);
    };

    const onDelete = () => {
        setShowDeleteDialog(true);
    };

    const confirmDelete = () => {
        setShowDeleteDialog(false);
        deletePageRequest(null);
    };

    const onDownloadWhiteboard = async (format: WhiteboardDownloadFormat) => {
        if (!publishedBoard || downloadRequest.current) return;
        const request = new AbortController();
        downloadRequest.current = request;
        setDownloadStatus({ format, failed: false });
        try {
            await downloadPublishedWhiteboard(spaceId, page, publishedBoard, format, request.signal);
            if (!request.signal.aborted) setDownloadStatus(undefined);
        } catch {
            if (!request.signal.aborted) setDownloadStatus({ format, failed: true });
        } finally {
            if (downloadRequest.current === request) downloadRequest.current = null;
        }
    };
    const downloadActions = publishedBoard ? (["svg", "png", "pdf"] as const).map(format => ({
        label: `Download as ${format.toUpperCase()}`,
        disabled: Boolean(downloadStatus && !downloadStatus.failed) || (format === "png" && !publishedBoard.preview),
        onSelect: () => void onDownloadWhiteboard(format),
    })) : undefined;

    const hasMainErrors = Boolean(metaErrors || documentErrors);
    const isPageLoading = pageType === "document" ? (!workerInitiated || loadingDocument) : loadingDocument;
    const showShell = Boolean(pageType && !loadingMetadata && !isPageLoading && !hasMainErrors && viewData && shellCapabilities);
    const readOnlyContent = useMemo(() => {
        if (!viewData?.document || !content) return null;
        return (
            <TipTap
                key={page}
                updateContent={(nextContent, nextTitle) => console.log(nextContent, nextTitle)}
                title={title}
                setEditorContext={setPdfEditor}
                editable={false}
                content={content}
                pageId={page}
                spaceId={spaceId}
                id={Number(page)}
                user={null}
                isInlineMessageSidePanelOpen={isSidePanelOpen}
                setIsInlineMessageSidePanelOpen={setIsSidePanelOpen}
                commentPresentation={commentPresentation}
            />
        );
    }, [commentPresentation, content, isSidePanelOpen, page, spaceId, title, viewData?.document]);

    if (workerError) {
        return (
            <Flex align="center" justify="center" p="4" direction="column" gap="4">
                <Text color="red">Worker Error: {workerError}</Text>
            </Flex>
        );
    }

    if (loadingMetadata || isPageLoading) {
        return (
            <Flex align="center" justify="center" p="4">
                <Spinner size="3" />
            </Flex>
        );
    }

    if (metaErrors) {
        return (
            <Flex align="center" justify="center" className="min-h-[40vh] px-6">
                <Text size="3" className="text-neutral-700">
                    Something went wrong while loading this page.
                </Text>
            </Flex>
        );
    }

    if (hasMainErrors || !viewData) {
        return (
            <Flex align="center" justify="center" className="min-h-[40vh] px-6">
                <Text size="3" className="text-neutral-700">
                    Something went wrong while loading this page.
                </Text>
            </Flex>
        );
    }

    return (
        <>
            {showShell && pageType === "document" && content ? <PdfExportButton key={`${spaceId}:${page}`} editor={pdfEditor} title={title} spaceId={spaceId} published open={pdfOpen} onOpenChange={setPdfOpen} hideTrigger /> : null}
            {showShell ? (
                <ReadOnlyContentMain
                    onExportPdf={pageType === "document" && content ? () => setPdfOpen(true) : undefined}
                    exportDisabled={!pdfEditor || pdfEditor.isDestroyed}
                    downloadActions={downloadActions}
                    spaceId={spaceId}
                    pageId={page}
                    title={title}
                    breadcrumbs={viewData.breadcrumbs}
                    archived={Boolean(viewData.space?.archivedAt)}
                    capabilities={shellCapabilities!}
                    meta={viewData.meta}
                    spaceName={viewData.space?.name ?? null}
                    attachments={
                        pageType === "document" && attachments.length ? (
                            <AttachmentPanel
                                attachments={attachments}
                                pageId={Number(page)}
                                variant="readonly"
                                title="Attachments"
                            />
                        ) : undefined
                    }
                    layout={pageType === "whiteboard" ? "whiteboard" : "document"}
                    toolbarAction={isPublishedWhiteboardView ? (
                        <WhiteboardHistoryV2 key={`${spaceId}:${page}`} spaceId={spaceId} pageId={page} canRestore={Boolean(shellCapabilities?.canEdit && !viewData.space?.archivedAt)} onRestored={onEdit} />
                    ) : undefined}
                    isCommentsOpen={pageType === "document" ? isSidePanelOpen : false}
                    commentPresentation={commentPresentation}
                    onOpenComments={() => {
                        if (pageType === "document") {
                            setIsSidePanelOpen((current) => !current);
                        }
                    }}
                    onEdit={onEdit}
                    onDelete={onDelete}
                >
                    {pageType === "whiteboard" ? (
                        isPublishedWhiteboardView
                            ? <WhiteboardPreviewV2 key={boardKey} spaceId={spaceId} pageId={page} onPublished={onPublished} />
                            : <Suspense fallback={<Flex align="center" justify="center" height="100%"><Spinner /></Flex>}>
                                <WhiteboardEditor key={page} slug={[spaceId, page]} readOnly fillParent />
                            </Suspense>
                    ) : readOnlyContent ?? (
                        <Box className="rounded-[18px] border border-[#d4d1da] bg-white px-5 py-6 text-[#605c67] shadow-[0_10px_30px_rgba(11,10,42,0.04)] md:px-8">
                            <Text size="3">
                                This document has no published content yet.
                            </Text>
                        </Box>
                    )}
                </ReadOnlyContentMain>
            ) : null}

            {downloadStatus && (downloadStatus.failed ? (
                <div role="alert"><ToastComponent icon="AlertTriangle" type="warning" toggle={true}
                    message={`Could not download the ${downloadStatus.format.toUpperCase()} file. Try again.`} /></div>
            ) : (
                <Text role="status" size="2" className="fixed bottom-5 left-5 z-50 rounded-lg border border-[var(--gray-6)] bg-[var(--color-panel-solid)] px-3 py-2 shadow-sm">
                    Preparing {downloadStatus.format.toUpperCase()} download…
                </Text>
            ))}
            {(deleteErrors) && !loadingDelete && <ToastComponent icon="AlertTriangle" type="warning" toggle={true} message="Unable to delete page" />}
            {deleteData && !loadingDelete && <ToastComponent icon="Check" type="success" toggle={true} message="Page deleted successfully" />}

            {metadata?.data.contentApiVersion === 2 && <WhiteboardDeleteV2 key={`${spaceId}:${page}`} spaceId={spaceId} pageId={page} open={showDeleteDialog} onOpenChange={setShowDeleteDialog} onDeleted={() => navigate(`/space/${spaceId}`)} />}
            <Dialog.Root open={showDeleteDialog && metadata?.data.contentApiVersion !== 2} onOpenChange={setShowDeleteDialog}>
                <Dialog.Content size="2" maxWidth="450px">
                    <Dialog.Title>Delete Page</Dialog.Title>
                    <Flex direction="column" gap="4">
                        <Text size="3">
                            Are you sure you want to delete this page? This action cannot be undone.
                        </Text>
                        <Flex gap="3" mt="4" justify="end">
                            <Dialog.Close>
                                <Button variant="soft" color="gray">
                                    Cancel
                                </Button>
                            </Dialog.Close>
                            <Button
                                onClick={confirmDelete}
                                disabled={loadingDelete}
                                loading={loadingDelete}
                                color="red"
                            >
                                Delete
                            </Button>
                        </Flex>
                    </Flex>
                </Dialog.Content>
            </Dialog.Root>
        </>
    );
}
