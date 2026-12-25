/* Figma's shortcuts for the things the Strata canvas can do, plus the pan and zoom math. */
export type CanvasCommand =
  | 'move' | 'hand' | 'text' | 'comment' | 'delete' | 'deselect' | 'next' | 'previous'
  | 'zoomIn' | 'zoomOut' | 'zoom100' | 'zoomFit' | 'zoomSelection'
  | 'copy' | 'cut' | 'paste' | 'duplicate' | 'undo' | 'redo'
  | { nudge: [number, number] };

type Key = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

export function figmaCommand(e: Key): CanvasCommand | null {
  if (e.altKey) return null;
  const mod = e.ctrlKey || e.metaKey;
  // The typed letter follows the keyboard layout; non-Latin layouts fall back to the physical key.
  const letter = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : e.code.replace(/^Key/, '').toLowerCase();
  if (e.key === '+' || e.key === '=') return 'zoomIn';
  if (e.key === '-' || e.key === '_') return 'zoomOut';
  if (mod) {
    if (letter === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (e.shiftKey) return null;
    if (letter === 'y') return 'redo';
    if (e.code === 'Digit0') return 'zoom100';
    return ({ c: 'copy', x: 'cut', v: 'paste', d: 'duplicate' } as const)[letter as 'c'] ?? null;
  }
  // Shifted digits report symbols in `key`, so match the physical key.
  if (e.shiftKey && e.code === 'Digit0') return 'zoom100';
  if (e.shiftKey && e.code === 'Digit1') return 'zoomFit';
  if (e.shiftKey && e.code === 'Digit2') return 'zoomSelection';
  const step = e.shiftKey ? 10 : 1;
  const arrow = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key];
  if (arrow) return { nudge: [arrow[0] * step, arrow[1] * step] };
  if (e.key === 'Delete' || e.key === 'Backspace') return 'delete';
  if (e.key === 'Escape') return 'deselect';
  if (letter === 'n') return e.shiftKey ? 'previous' : 'next';
  if (e.shiftKey) return null;
  return ({ v: 'move', h: 'hand', t: 'text', c: 'comment' } as const)[letter as 'v'] ?? null;
}

export interface View {
  x: number;
  y: number;
  zoom: number;
}

export const clampZoom = (z: number) => Math.min(4, Math.max(0.1, z));

const STOPS = [0.1, 0.25, 0.5, 1, 2, 4];

/** The next stop up or down, shared by the +/- keys and the on-screen buttons. */
export const stepZoom = (z: number, direction: 1 | -1) =>
  direction === 1 ? (STOPS.find((s) => s > z + 0.001) ?? 4) : ([...STOPS].reverse().find((s) => s < z - 0.001) ?? 0.1);

/** Zoom while keeping the surface point (px, py) where it is. */
export function zoomAt(v: View, zoom: number, px: number, py: number): View {
  const z = clampZoom(zoom);
  return { zoom: z, x: px - (px - v.x) * (z / v.zoom), y: py - (py - v.y) * (z / v.zoom) };
}

/** Centre these world rectangles in a w by h surface, never zooming past 100%. */
export function fitView(rects: { x: number; y: number; w: number; h: number }[], w: number, h: number): View {
  if (!rects.length) return { x: 0, y: 0, zoom: 1 };
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const width = Math.max(1, Math.max(...rects.map((r) => r.x + r.w)) - left);
  const height = Math.max(1, Math.max(...rects.map((r) => r.y + r.h)) - top);
  const zoom = clampZoom(Math.min(1, (w - 120) / width, (h - 200) / height));
  return { zoom, x: (w - width * zoom) / 2 - left * zoom, y: (h - height * zoom) / 2 - top * zoom };
}
