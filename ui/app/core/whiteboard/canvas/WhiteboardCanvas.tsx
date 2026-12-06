import { useCallback, useMemo, useRef, useState } from 'react';
import { Glideboard, type GlideboardHandle, type GlideboardProps } from '@durgakiran/glideboard';
import type { GlideEditor, GlidePlugin } from '@durgakiran/glideline';
import { BucketFill, bucketFillTool } from './BucketFill.jsx';
import { bucketFillRendering } from './bucket-fill.js';
import { CanvasBackground } from './CanvasBackground.jsx';
import { DrawTools } from './DrawTools.jsx';
import { MinimapToggle } from './MinimapToggle.jsx';
import { PdfImport } from './PdfImport.jsx';
import { SelectionActions } from './SelectionActions.jsx';
import { StyleStrip } from './StyleStrip.jsx';
import { useBoardHistoryShortcuts } from './board-history-shortcuts.js';
import './toolbar.css';

export function WhiteboardCanvas({ boardRef, ...props }: GlideboardProps & {
    boardRef: (board: GlideboardHandle | null) => void;
}) {
    const canvas = useRef<HTMLDivElement>(null);
    const board = useRef<GlideboardHandle | null>(null);
    const attachBoard = useCallback((handle: GlideboardHandle | null) => {
        board.current = handle;
        boardRef(handle);
    }, [boardRef]);
    const [editor, setEditor] = useState<GlideEditor | null>(null);
    const plugins = useMemo<GlidePlugin[]>(() => [bucketFillRendering, bucketFillTool, {
        id: 'beskar-whiteboard-tools',
        onInstall(editor) {
            editor.snapping.updateSettings({ showGrid: false });
            editor.activeStyles.value = {
                ...editor.activeStyles.peek(), color: 'teal', strokeStyle: 'sketch',
                pressureSensitive: true, font: 'draw', stickyNoteColor: 'teal', frameColor: 'teal',
            };
            setEditor(editor);
        },
    }], []);
    useBoardHistoryShortcuts(editor, canvas, props.readOnly);

    return <div className="beskar-whiteboard" ref={canvas}>
        <Glideboard {...props} ref={attachBoard} toolbarLayout="split" customShapes={plugins} />
        {editor && <>
            <MinimapToggle canvas={canvas} />
            <CanvasBackground editor={editor} canvas={canvas} readOnly={props.readOnly} />
            {!props.readOnly && <>
                <StyleStrip canvas={canvas} />
                <DrawTools canvas={canvas} editor={editor} />
                <BucketFill canvas={canvas} editor={editor} />
                <PdfImport board={board} canvas={canvas} editor={editor} />
                <SelectionActions editor={editor} onCopy={() => {
                    canvas.current?.querySelector<HTMLButtonElement>('[data-glideboard-tool="copy"]')?.click();
                }} />
            </>}
        </>}
    </div>;
}
