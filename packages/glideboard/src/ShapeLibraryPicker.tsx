import React from 'react';
import { FiBookOpen, FiX } from 'react-icons/fi';
import type { GlideboardShapeLibrary, GlideboardShapeLibraryEntry } from './types.js';
import { wbTheme } from './theme.js';

export function ShapeLibraryTrigger({ id, open, onToggle }: {
  id: string;
  open: boolean;
  onToggle: (trigger: HTMLButtonElement) => void;
}) {
  return (
    <button type="button" className="glideboard-toolbar-button" data-glideboard-control="shape-library"
      data-isactive={open} aria-label="Shape libraries" title="Shape libraries" aria-expanded={open}
      aria-controls={open ? id : undefined} onClick={event => onToggle(event.currentTarget)}
      style={{
        position: 'absolute', zIndex: 102, right: 'var(--glideboard-shape-library-inset, 12px)',
        bottom: 'var(--glideboard-shape-library-bottom, 60px)', width: 40, height: 40, padding: 0,
        display: 'grid', placeItems: 'center', borderRadius: 9, cursor: 'pointer',
        border: `1px solid ${wbTheme.border}`, background: wbTheme.surface, color: wbTheme.text,
        boxShadow: wbTheme.shadow,
      }}>
      <FiBookOpen size={17} aria-hidden="true" />
    </button>
  );
}

export function ShapeLibraryPicker({ id, catalog, onChoose, onDragStart, onDragEnd, onClose }: {
  id: string;
  catalog: readonly GlideboardShapeLibrary[];
  onChoose: (entry: GlideboardShapeLibraryEntry) => void;
  onDragStart: (entry: GlideboardShapeLibraryEntry, event: React.DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
  onClose: () => void;
}) {
  const [libraryId, setLibraryId] = React.useState(catalog[0]?.id);
  const [query, setQuery] = React.useState('');
  const searchRef = React.useRef<HTMLInputElement>(null);
  const library = catalog.find(item => item.id === libraryId) ?? catalog[0];
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const entries = (library?.entries ?? []).filter(entry => {
    const text = [entry.name, ...entry.searchTerms].join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  });

  React.useEffect(() => { searchRef.current?.focus({ preventScroll: true }); }, []);

  return (
    <section id={id} data-glideboard-role="shape-library-picker" aria-label="Shape libraries"
      data-glideboard-ignore-shortcuts
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      style={{
        position: 'absolute', zIndex: 104, right: 'var(--glideboard-shape-library-inset, 12px)',
        bottom: 'calc(var(--glideboard-shape-library-bottom, 60px) + 48px)',
        width: 'min(320px, calc(100% - 24px))',
        maxHeight: 'min(420px, calc(100% - var(--glideboard-shape-library-bottom, 60px) - 68px))',
        overflowY: 'auto',
        boxSizing: 'border-box', padding: 12, background: wbTheme.surface, color: wbTheme.text,
        border: `1px solid ${wbTheme.border}`, borderRadius: 8, boxShadow: wbTheme.shadow,
      }}
    >
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <strong>Shape libraries</strong>
        <button type="button" className="glideboard-toolbar-button" aria-label="Close shape libraries" onClick={onClose}>
          <FiX size={16} />
        </button>
      </header>
      <div style={{ display: 'grid', gap: 4, marginBottom: 8 }}>
        <label htmlFor={`${id}-library`}>Library</label>
        <select id={`${id}-library`} value={library?.id ?? ''} onChange={event => {
          setLibraryId(event.target.value);
          setQuery('');
        }} style={fieldStyle}>
          {catalog.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </div>
      <label style={{ display: 'grid', gap: 4, marginBottom: 10 }}>
        Search shapes
        <input type="search" ref={searchRef} style={fieldStyle} value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      {entries.length ? (
        <ul aria-label="Matching shapes" style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(108px, 1fr))' }}>
          {entries.map(entry => (
            <li key={entry.id}>
              <button type="button" draggable onClick={() => onChoose(entry)}
                onDragStart={event => onDragStart(entry, event)} onDragEnd={onDragEnd} style={{
                ...fieldStyle, display: 'grid', gap: 4, justifyItems: 'center', width: '100%',
                cursor: 'grab', textAlign: 'center', minHeight: 84,
              }}>
                <img src={entry.preview} alt="" width="84" height="52" loading="lazy" draggable={false} style={{ objectFit: 'contain' }} />
                <span>{entry.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <p role="status" style={{ margin: '6px 0', color: wbTheme.textMuted }}>No matching shapes in this library.</p>}
    </section>
  );
}

const fieldStyle: React.CSSProperties = {
  minWidth: 0, minHeight: 34, boxSizing: 'border-box', padding: '5px 8px',
  border: `1px solid ${wbTheme.border}`, borderRadius: 6,
  background: wbTheme.surface, color: wbTheme.text, font: 'inherit',
};
