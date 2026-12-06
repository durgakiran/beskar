import { PDFDocument } from 'pdf-lib';

export async function exportWhiteboardPdf(svg: Blob, signal: AbortSignal): Promise<Blob> {
    const url = URL.createObjectURL(svg);
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        signal.throwIfAborted();

        const scale = Math.min(2, 4096 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.floor(image.naturalHeight * scale));
        try {
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Canvas rendering is unavailable');
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            const png = await new Promise<Blob>((resolve, reject) => {
                canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not render the whiteboard')), 'image/png');
            });
            signal.throwIfAborted();
            const pdf = await PDFDocument.create();
            const artwork = await pdf.embedPng(await png.arrayBuffer());
            const pointsPerPixel = 72 / 96;
            const width = canvas.width * pointsPerPixel;
            const height = canvas.height * pointsPerPixel;
            const page = pdf.addPage([width, height]);
            page.drawImage(artwork, { x: 0, y: 0, width, height });
            return new Blob([new Uint8Array(await pdf.save())], { type: 'application/pdf' });
        } finally {
            canvas.width = canvas.height = 0;
        }
    } finally {
        URL.revokeObjectURL(url);
    }
}
