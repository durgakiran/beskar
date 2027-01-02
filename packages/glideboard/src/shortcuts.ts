/** One entry of a shortcuts list. Labels, menus, key handling and a host's shortcuts panel all read the same entry. */
export interface Shortcut {
  readonly id: string;
  readonly label: string;
  readonly group: string;
  /** Such as `V`, `Mod+Shift+L` or `E 1` for one key after another. `Mod` is ⌘ on a Mac and Ctrl elsewhere. The first is the one to show. */
  readonly keys: readonly string[];
  /** Used on a Mac instead of `keys`. */
  readonly macKeys?: readonly string[];
  /** Older keys that still work, but that nothing shows. */
  readonly alsoKeys?: readonly string[];
  /** The tool that the key picks. */
  readonly tool?: string;
  /** Works on a board that cannot be changed. */
  readonly view?: boolean;
}

export const GLIDEBOARD_SHORTCUTS = [
  { id: 'select', label: 'Select', group: 'Tools', keys: ['V'], tool: 'select' },
  { id: 'hand', label: 'Hand', group: 'Tools', keys: ['H'], tool: 'hand' },
  { id: 'draw', label: 'Draw', group: 'Tools', keys: ['D'], tool: 'draw' },
  { id: 'pencil', label: 'Pencil', group: 'Tools', keys: ['P'], tool: 'pencil' },
  { id: 'highlighter', label: 'Highlighter', group: 'Tools', keys: ['M'], tool: 'highlighter' },
  { id: 'eraser', label: 'Eraser', group: 'Tools', keys: ['E'], alsoKeys: ['X'], tool: 'eraser' },
  { id: 'whole-stroke-eraser', label: 'Erase a whole stroke', group: 'Tools', keys: ['E 1'], alsoKeys: ['X 1'], tool: 'whole-stroke-eraser' },
  { id: 'partial-eraser', label: 'Erase part of a stroke', group: 'Tools', keys: ['E 2'], alsoKeys: ['X 2'], tool: 'partial-eraser' },
  { id: 'area-eraser', label: 'Erase an area', group: 'Tools', keys: ['E 3'], alsoKeys: ['X 3'], tool: 'area-eraser' },
  { id: 'text', label: 'Text', group: 'Tools', keys: ['T'], tool: 'text' },
  { id: 'sticky-note', label: 'Sticky note', group: 'Tools', keys: ['N'], alsoKeys: ['S'], tool: 'sticky-note' },
  { id: 'box', label: 'Rectangle', group: 'Tools', keys: ['R'], tool: 'box' },
  { id: 'ellipse', label: 'Ellipse', group: 'Tools', keys: ['O'], tool: 'ellipse' },
  { id: 'arrow', label: 'Arrow', group: 'Tools', keys: ['A'], tool: 'arrow' },
  { id: 'line', label: 'Line', group: 'Tools', keys: ['L'], tool: 'line' },
  { id: 'frame', label: 'Frame', group: 'Tools', keys: ['F'], tool: 'frame' },

  { id: 'undo', label: 'Undo', group: 'Editing', keys: ['Mod+Z'] },
  { id: 'redo', label: 'Redo', group: 'Editing', keys: ['Mod+Shift+Z', 'Mod+Y'], macKeys: ['Mod+Shift+Z'] },
  { id: 'copy', label: 'Copy', group: 'Editing', keys: ['Mod+C'] },
  { id: 'cut', label: 'Cut', group: 'Editing', keys: ['Mod+X'] },
  { id: 'paste', label: 'Paste', group: 'Editing', keys: ['Mod+V'] },
  { id: 'duplicate', label: 'Duplicate', group: 'Editing', keys: ['Mod+D'] },
  { id: 'delete', label: 'Delete', group: 'Editing', keys: ['Delete', 'Backspace'] },
  { id: 'select-all', label: 'Select all', group: 'Editing', keys: ['Mod+A'] },
  { id: 'deselect', label: 'Deselect', group: 'Editing', keys: ['Escape'] },
  { id: 'edit-text', label: 'Edit the text in a shape', group: 'Editing', keys: ['Enter'] },
  { id: 'nudge', label: 'Nudge', group: 'Editing', keys: ['Arrows'] },
  { id: 'nudge-far', label: 'Nudge further', group: 'Editing', keys: ['Shift+Arrows'] },
  { id: 'group', label: 'Group', group: 'Editing', keys: ['Mod+G'] },
  { id: 'ungroup', label: 'Ungroup', group: 'Editing', keys: ['Mod+Shift+G'] },
  { id: 'lock', label: 'Lock or unlock', group: 'Editing', keys: ['Mod+Shift+L'] },
  { id: 'hide', label: 'Hide or show', group: 'Editing', keys: ['Mod+Shift+H'] },
  { id: 'forward', label: 'Bring forward', group: 'Editing', keys: ['Mod+]'] },
  { id: 'backward', label: 'Send backward', group: 'Editing', keys: ['Mod+['] },
  { id: 'front', label: 'Bring to front', group: 'Editing', keys: ['Mod+Shift+]'], macKeys: ['Mod+Alt+]'] },
  { id: 'back', label: 'Send to back', group: 'Editing', keys: ['Mod+Shift+['], macKeys: ['Mod+Alt+['] },

  { id: 'zoom-in', label: 'Zoom in', group: 'View', keys: ['Mod++'], view: true },
  { id: 'zoom-out', label: 'Zoom out', group: 'View', keys: ['Mod+-'], view: true },
  { id: 'zoom-reset', label: 'Zoom to 100%', group: 'View', keys: ['Mod+0'], view: true },
  { id: 'fit', label: 'Fit to screen', group: 'View', keys: ['Shift+1'], view: true },
  { id: 'pan', label: 'Move the board', group: 'View', keys: ['Space+Drag'] },
] as const satisfies readonly Shortcut[];

export type GlideboardShortcutId = typeof GLIDEBOARD_SHORTCUTS[number]['id'];

const MODIFIERS = new Set(['Mod', 'Shift', 'Alt']);
const MAC_SIGNS: Record<string, string> = { Mod: '⌘', Shift: '⇧', Alt: '⌥' };
/** With a modifier, these keys report other characters, which differ between keyboards and systems. */
const KEY_CODES: Record<string, string> = { BracketLeft: '[', BracketRight: ']', Quote: "'", Digit0: '0', Digit1: '1' };
const SHIFTED: Record<string, string> = { '{': '[', '}': ']', '"': "'", '!': '1' };

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/** `Mod++` is Mod and the plus key. */
const split = (keys: string): string[] => keys === '+' ? ['+'] : keys.endsWith('++') ? [...keys.slice(0, -2).split('+'), '+'] : keys.split('+');

/** The keys as caps to draw, one list for each way to press the shortcut. */
export function shortcutCaps(shortcut: Shortcut, mac = isMac()): string[][] {
  return ((mac && shortcut.macKeys) || shortcut.keys).map(keys => keys.split(' ').flatMap(split).map(part =>
    part === 'Mod' && !mac ? 'Ctrl' : (mac && MAC_SIGNS[part]) || (part === 'Arrows' ? 'Arrow keys' : part === 'Escape' ? 'Esc' : part)));
}

/** The keys as text for a label, such as `Ctrl+Shift+L` or `⌘⇧L`. */
export function shortcutText(shortcut: Shortcut, mac = isMac()): string {
  const keys = ((mac && shortcut.macKeys) || shortcut.keys)[0]!;
  if (keys.includes(' ')) return keys.replace(' ', ' then ');
  const caps = shortcutCaps(shortcut, mac)[0]!;
  return mac && caps.length > 1 && MODIFIERS.has(split(keys)[0]!) ? caps.join('') : caps.join('+');
}

export function findShortcut(id: GlideboardShortcutId): Shortcut {
  return GLIDEBOARD_SHORTCUTS.find(shortcut => shortcut.id === id)!;
}

/** A label with its key, for a button's tooltip. */
export function withShortcut(label: string, id: GlideboardShortcutId): string {
  return `${label} (${shortcutText(findShortcut(id))})`;
}

type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

function pressedKey({ key, code, ctrlKey, metaKey, shiftKey }: KeyPress): string {
  // Keyboards for other scripts, such as Hindi, report their own letter. Use the key's place instead.
  if (!/^[ -~]$/.test(key) && /^Key[A-Z]$/.test(code ?? '')) return code.slice(-1);
  if ((ctrlKey || metaKey || shiftKey) && KEY_CODES[code]) return KEY_CODES[code]!;
  if (shiftKey && SHIFTED[key]) return SHIFTED[key]!;
  if (key.startsWith('Arrow')) return 'Arrows';
  if (key === '=' && (ctrlKey || metaKey)) return '+';
  return key.length === 1 ? key.toUpperCase() : key;
}

/** Whether a key press is this one, such as `Mod+Shift+L`. */
export function matchesKeys(event: KeyPress, keys: string): boolean {
  const parts = split(keys);
  const key = parts[parts.length - 1]!;
  // These signs sit behind Shift on some keyboards only.
  const anyShift = key === '?' || key === '+';
  return pressedKey(event) === key
    && (event.ctrlKey || event.metaKey) === parts.includes('Mod')
    && event.altKey === parts.includes('Alt')
    && (anyShift || event.shiftKey === parts.includes('Shift'));
}

/** Finds the shortcut for a key press. `after` is the key pressed just before, for shortcuts of two keys. */
export function matchShortcut<T extends Shortcut>(event: KeyPress, shortcuts: readonly T[], after = ''): T | undefined {
  return shortcuts.find(({ keys, macKeys = [], alsoKeys = [] }) => [...keys, ...macKeys, ...alsoKeys].some(press => {
    const [first, second] = press.split(' ') as [string, string?];
    return second ? after === first && matchesKeys(event, second) : matchesKeys(event, first);
  }));
}
