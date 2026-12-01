import PdfExportButton from "../PdfExportButton";
import { EditorContext } from "../context/editorContext";
import { useContext, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import FixedMenu from "@editor/fixedMenu/FixedMenu";
import { EditorPresence, type Collaborator } from "../collaborators/EditorPresence";
import { Box, Button, DropdownMenu, Flex, IconButton, Text } from "@radix-ui/themes";
import { FiCheck, FiFileText, FiMoreHorizontal, FiDownload, FiShare2 } from "react-icons/fi";
import { copyTextToClipboard } from "../../../lib/clipboard";

interface EditorHeaderProps {
    isEditorReady: boolean;
    isUpdating: boolean;
    handleClose: () => void;
    handleUpdate: () => void;
    isSidePanelOpen: boolean;
    setIsSidePanelOpen: (open: boolean) => void;
    spaceId: string;
    pageId: string;
    spaceName: string;
    pageTitle: string;
    collaborators: Collaborator[];
    canComment: boolean;
    presenceNotice?: string | null;
}

export function Editorheader({
    isEditorReady,
    isUpdating,
    handleClose,
    handleUpdate,
    isSidePanelOpen,
    setIsSidePanelOpen,
    spaceId,
    pageId,
    spaceName,
    pageTitle,
    collaborators,
    canComment,
    presenceNotice,
}: EditorHeaderProps) {
    const editor = useContext(EditorContext);
    const [pdfOpen, setPdfOpen] = useState(false);

    const [linkCopied, setLinkCopied] = useState(false);
    const resetCopiedTimer = useRef<number | null>(null);

    useEffect(() => {
        return () => {
            if (resetCopiedTimer.current) {
                window.clearTimeout(resetCopiedTimer.current);
            }
        };
    }, []);

    const copyPageLink = async () => {
        const pageUrl = `${window.location.origin}/space/${spaceId}/view/${pageId}`;

        try {
            await copyTextToClipboard(pageUrl);
            setLinkCopied(true);
            if (resetCopiedTimer.current) {
                window.clearTimeout(resetCopiedTimer.current);
            }
            resetCopiedTimer.current = window.setTimeout(() => setLinkCopied(false), 1800);
        } catch (error) {
            console.error("Unable to copy page link", error);
        }
    };

    return (
        <Box
            className="document-editor-header"
            style={{
                borderBottom: "1px solid #e3e1e7",
                backgroundColor: "#fbfafc",
            }}
        >
            <Flex
                className="document-editor-heading"
                align="center"
                justify="between"
                gap="4"
                px="4"
                py="3"
                wrap="wrap"
                style={{ borderBottom: "1px solid #ece9ef" }}
            >
                <Flex className="document-editor-heading-path" align="center" gap="2" wrap="wrap" style={{ minWidth: 0 }}>
                    <FiFileText size={15} color="#605c67" />
                    <Flex className="document-editor-heading-breadcrumb" align="center" gap="2" wrap="wrap" style={{ minWidth: 0 }}>
                        <Link
                            to={`/space/${spaceId}`}
                            className="max-w-[220px] truncate text-[13px] font-medium text-[#898492] hover:text-[#605c67]"
                        >
                            {spaceName}
                        </Link>
                        <Text size="2" className="text-[#898492]">/</Text>
                        <Text size="2" weight="medium" className="document-editor-heading-title max-w-[220px] truncate text-[#221f26]">
                            {pageTitle}
                        </Text>
                    </Flex>
                </Flex>

                <Flex className="document-editor-heading-actions" align="center" gap="3" wrap="wrap">
                    <EditorPresence collaborators={collaborators} />

                    <IconButton
                        type="button"
                        variant="soft"
                        color="gray"
                        radius="full"
                        size="2"
                        aria-label={linkCopied ? "Page link copied" : "Copy page link"}
                        title={linkCopied ? "Page link copied" : "Copy page link"}
                        onClick={copyPageLink}
                        className="!bg-[#f5f4f6] !text-[#605c67]"
                    >
                        {linkCopied ? <FiCheck size={15} /> : <FiShare2 size={15} />}
                    </IconButton>

                    <DropdownMenu.Root>
                        <DropdownMenu.Trigger><IconButton variant="soft" color="gray" radius="full" aria-label="More actions"><FiMoreHorizontal size={16} /></IconButton></DropdownMenu.Trigger>
                        <DropdownMenu.Content>
                            <DropdownMenu.Item disabled={!isEditorReady || !editor} onSelect={() => setPdfOpen(true)}><FiDownload size={14} /> Export PDF</DropdownMenu.Item>
                        </DropdownMenu.Content>
                    </DropdownMenu.Root>
                    <PdfExportButton editor={editor} title={pageTitle} spaceId={spaceId} disabled={!isEditorReady} open={pdfOpen} onOpenChange={setPdfOpen} hideTrigger />

                    <Button
                        size="2"
                        onClick={handleUpdate}
                        disabled={!isEditorReady || isUpdating}
                        loading={isUpdating}
                    >
                        Update
                    </Button>

                    <Button size="2" variant="soft" color="gray" onClick={handleClose}>
                        Close
                    </Button>
                </Flex>
            </Flex>

            {presenceNotice ? (
                <Box px="4" py="2" style={{ backgroundColor: "#fff7ed", borderBottom: "1px solid #fed7aa" }}>
                    <Text size="2" className="text-[#9a3412]">
                        {presenceNotice}
                    </Text>
                </Box>
            ) : null}

            <FixedMenu
                isEditorReady={isEditorReady}
                isSidePanelOpen={isSidePanelOpen}
                setIsSidePanelOpen={setIsSidePanelOpen}
                canComment={canComment}
            />
        </Box>
    )
}
