import { LuLoaderCircle } from 'react-icons/lu';
import { useGlideboardController } from './GlideboardContext.js';
import { wbTheme } from './theme.js';
import { useSignalValue } from './useSignalValue.js';

export function ImageUploadPreviews() {
  const { editor, assetImportJobsSignal } = useGlideboardController();
  const jobs = useSignalValue(assetImportJobsSignal);
  const pageId = useSignalValue(editor.activePageId);
  const camera = useSignalValue(editor.camera.signal);
  const previews = jobs?.filter(job => job.preview?.pageId === pageId);
  if (!camera || !previews?.length) return null;

  return (
    <>
      <style>{`
        @keyframes glideboard-image-upload-spin { to { transform: rotate(360deg); } }
        @media (prefers-reduced-motion: no-preference) {
          .glideboard-image-upload-spinner { animation: glideboard-image-upload-spin 1s linear infinite; }
        }
      `}</style>
      {previews.map(({ id, preview }) => {
        if (!preview) return null;
        const width = preview.w * camera.z;
        const height = preview.h * camera.z;
        const labelFits = width >= 160 && height >= 52;
        return (
          <div
            key={id}
            data-glideboard-role="image-upload-preview"
            style={{
              position: 'absolute',
              pointerEvents: 'none',
              left: (preview.x - camera.x) * camera.z,
              top: (preview.y - camera.y) * camera.z,
              width,
              height,
              background: wbTheme.accentSurface,
              outline: `1px dashed ${wbTheme.accent}`,
              outlineOffset: -1,
            }}
          >
            <div
              role="status"
              style={{
                position: 'absolute',
                left: '50%',
                top: labelFits ? '50%' : '100%',
                transform: labelFits ? 'translate(-50%, -50%)' : 'translate(-50%, 6px)',
                display: 'grid',
                gridTemplateColumns: 'auto auto',
                alignItems: 'center',
                gap: 8,
                padding: '5px 8px',
                border: `1px solid ${wbTheme.border}`,
                borderRadius: 6,
                background: wbTheme.surface,
                color: wbTheme.text,
                fontSize: 12,
                lineHeight: 1.3,
                whiteSpace: 'nowrap',
              }}
            >
              <LuLoaderCircle aria-hidden="true" size={16} className="glideboard-image-upload-spinner" />
              <div>
                Uploading image
                <div style={{ color: wbTheme.textMuted }}>{preview.sourceWidth} × {preview.sourceHeight} px</div>
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}
