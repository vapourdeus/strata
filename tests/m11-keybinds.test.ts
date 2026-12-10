import { describe, expect, it } from 'vitest';
import { figmaCommand, fitView, stepZoom, zoomAt } from '../src/lib/keybinds';

const key = (key: string, code: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {}) =>
  figmaCommand({ key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });

describe('figma keybinds', () => {
  it('maps tools, zoom, clipboard and nudge keys', () => {
    expect(key('v', 'KeyV')).toBe('move');
    expect(key('v', 'KeyV', { metaKey: true })).toBe('paste');
    expect(key('c', '', { ctrlKey: true })).toBe('copy');
    expect(key('м', 'KeyV')).toBe('move');
    expect(key('h', 'KeyH')).toBe('hand');
    expect(key('z', 'KeyZ', { ctrlKey: true })).toBe('undo');
    expect(key('Z', 'KeyZ', { metaKey: true, shiftKey: true })).toBe('redo');
    expect(key('d', 'KeyD', { ctrlKey: true })).toBe('duplicate');
    expect(key('!', 'Digit1', { shiftKey: true })).toBe('zoomFit');
    expect(key(')', 'Digit0', { shiftKey: true })).toBe('zoom100');
    expect(key('=', 'Equal', { ctrlKey: true })).toBe('zoomIn');
    expect(key('N', 'KeyN', { shiftKey: true })).toBe('previous');
    expect(key('ArrowLeft', 'ArrowLeft', { shiftKey: true })).toEqual({ nudge: [-10, 0] });
    expect(key('r', 'KeyR', { ctrlKey: true })).toBeNull();
    expect(key('v', 'KeyV', { altKey: true })).toBeNull();
  });

  it('zooms around the pointer and fits cards', () => {
    expect([stepZoom(0.8, 1), stepZoom(0.8, -1), stepZoom(1, 1), stepZoom(1, -1), stepZoom(4, 1), stepZoom(0.1, -1)]).toEqual([1, 0.5, 2, 0.5, 4, 0.1]);
    const v = zoomAt({ x: 10, y: 20, zoom: 1 }, 2, 110, 120);
    expect(v).toEqual({ zoom: 2, x: -90, y: -80 });
    expect(zoomAt(v, 100, 0, 0).zoom).toBe(4);
    expect(fitView([{ x: 100, y: 100, w: 200, h: 100 }], 1000, 800)).toEqual({ zoom: 1, x: 300, y: 250 });
  });
});
