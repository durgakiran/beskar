import { expect, it } from 'vitest';
import { findShortcut, GLIDEBOARD_SHORTCUTS, matchShortcut, shortcutText } from './shortcuts';

const press = (key: string, init: Partial<KeyboardEvent> = {}, after = '') => matchShortcut(
  { key, code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...init }, GLIDEBOARD_SHORTCUTS, after)?.id;

it('matches keys however the keyboard reports them', () => {
  expect(press('D')).toBe('draw'); // Caps Lock
  expect(press('D', { ctrlKey: true })).toBe('duplicate');
  expect(press('ी', { code: 'KeyD' })).toBe('draw'); // a Hindi keyboard
  expect(press('!', { code: 'Digit1', shiftKey: true })).toBe('fit');
  expect(press('}', { code: 'BracketRight', ctrlKey: true, shiftKey: true })).toBe('front');
  expect(press('‘', { code: 'BracketRight', metaKey: true, altKey: true })).toBe('front');
  expect(press('+', { ctrlKey: true, shiftKey: true })).toBe('zoom-in');
  expect(press('=', { metaKey: true })).toBe('zoom-in');
  expect(press('0', { ctrlKey: true })).toBe('zoom-reset');
});

it('leaves other combinations alone', () => {
  expect(press('l', { ctrlKey: true })).toBeUndefined();
  expect(press('1')).toBeUndefined();
  expect(press('1', {}, 'E')).toBe('whole-stroke-eraser');
  expect(press('e', { altKey: true })).toBeUndefined();
  expect(press('[', { ctrlKey: true, altKey: true, code: 'Digit8' })).toBe('back');
});

it('shows the keys of the computer in use', () => {
  expect(shortcutText(findShortcut('lock'), false)).toBe('Ctrl+Shift+L');
  expect(shortcutText(findShortcut('lock'), true)).toBe('⌘⇧L');
  expect(shortcutText(findShortcut('front'), true)).toBe('⌘⌥]');
  expect(shortcutText(findShortcut('zoom-in'), false)).toBe('Ctrl++');
  expect(shortcutText(findShortcut('area-eraser'), false)).toBe('E then 3');
});

it('gives each key one meaning', () => {
  const keys = GLIDEBOARD_SHORTCUTS.flatMap(({ keys, alsoKeys = [] }: any) => [...keys, ...alsoKeys]);
  expect(new Set(keys).size).toBe(keys.length);
});
