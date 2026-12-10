import type { CanvasNode } from '../types/strata';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GuideLine {
  orientation: 'vertical' | 'horizontal';
  pos: number;
  start: number;
  end: number;
}

export type AlignMode = 'left' | 'right' | 'top' | 'bottom' | 'center-x' | 'center-y';

export type NodeSizeFn = (node: CanvasNode) => { w: number; h: number };

export function defaultNodeSize(node: CanvasNode): { w: number; h: number } {
  if (node.kind === 'frame') {
    return { w: node.width ?? 480, h: node.height ?? 320 };
  }
  return {
    w: node.width ?? (node.kind === 'note' ? 256 : 292),
    h: node.height ?? (node.kind === 'note' ? 180 : 220),
  };
}

export function nodeRect(node: CanvasNode, getSize: NodeSizeFn = defaultNodeSize): Rect {
  const { w, h } = getSize(node);
  return { x: node.x, y: node.y, w, h };
}

export function normalizeRect(rect: Rect): Rect {
  const x = rect.w < 0 ? rect.x + rect.w : rect.x;
  const y = rect.h < 0 ? rect.y + rect.h : rect.y;
  return { x, y, w: Math.abs(rect.w), h: Math.abs(rect.h) };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** Return all nodes whose bounding rectangle intersects the marquee selection rectangle. */
export function nodesInMarquee(
  nodes: CanvasNode[],
  rect: Rect,
  getSize: NodeSizeFn = defaultNodeSize
): CanvasNode[] {
  const box = normalizeRect(rect);
  if (box.w === 0 && box.h === 0) return [];
  return nodes.filter((node) => rectsIntersect(nodeRect(node, getSize), box));
}

/**
 * Compute snap offsets and visual alignment guide lines when moving `movingRect` near `otherRects`.
 * Checks left/center/right edges on X and top/center/bottom edges on Y within `threshold` world units.
 */
export function computeAlignmentGuides(
  movingRect: Rect,
  otherRects: Rect[],
  threshold = 6
): { dx: number; dy: number; guides: GuideLine[] } {
  const movingX = [movingRect.x, movingRect.x + movingRect.w / 2, movingRect.x + movingRect.w];
  const movingY = [movingRect.y, movingRect.y + movingRect.h / 2, movingRect.y + movingRect.h];

  let bestDx = 0;
  let bestDistX = threshold + 1;
  let snappedXPos: number | null = null;

  let bestDy = 0;
  let bestDistY = threshold + 1;
  let snappedYPos: number | null = null;

  for (const other of otherRects) {
    const otherX = [other.x, other.x + other.w / 2, other.x + other.w];
    for (const mx of movingX) {
      for (const ox of otherX) {
        const dist = Math.abs(ox - mx);
        if (dist <= threshold && dist < bestDistX) {
          bestDistX = dist;
          bestDx = ox - mx;
          snappedXPos = ox;
        }
      }
    }

    const otherY = [other.y, other.y + other.h / 2, other.y + other.h];
    for (const my of movingY) {
      for (const oy of otherY) {
        const dist = Math.abs(oy - my);
        if (dist <= threshold && dist < bestDistY) {
          bestDistY = dist;
          bestDy = oy - my;
          snappedYPos = oy;
        }
      }
    }
  }

  const guides: GuideLine[] = [];
  const snappedMoving: Rect = {
    x: movingRect.x + bestDx,
    y: movingRect.y + bestDy,
    w: movingRect.w,
    h: movingRect.h,
  };

  if (snappedXPos !== null) {
    let minY = snappedMoving.y;
    let maxY = snappedMoving.y + snappedMoving.h;
    for (const other of otherRects) {
      const otherX = [other.x, other.x + other.w / 2, other.x + other.w];
      if (otherX.some((ox) => Math.abs(ox - snappedXPos!) < 0.5)) {
        minY = Math.min(minY, other.y);
        maxY = Math.max(maxY, other.y + other.h);
      }
    }
    guides.push({ orientation: 'vertical', pos: snappedXPos, start: minY, end: maxY });
  }

  if (snappedYPos !== null) {
    let minX = snappedMoving.x;
    let maxX = snappedMoving.x + snappedMoving.w;
    for (const other of otherRects) {
      const otherY = [other.y, other.y + other.h / 2, other.y + other.h];
      if (otherY.some((oy) => Math.abs(oy - snappedYPos!) < 0.5)) {
        minX = Math.min(minX, other.x);
        maxX = Math.max(maxX, other.x + other.w);
      }
    }
    guides.push({ orientation: 'horizontal', pos: snappedYPos, start: minX, end: maxX });
  }

  return {
    dx: snappedXPos !== null ? Math.round(bestDx) : 0,
    dy: snappedYPos !== null ? Math.round(bestDy) : 0,
    guides,
  };
}

/** Align a set of nodes along the requested edge or center axis. */
export function alignNodes(
  nodes: CanvasNode[],
  mode: AlignMode,
  getSize: NodeSizeFn = defaultNodeSize
): { id: string; x: number; y: number }[] {
  if (nodes.length < 2) {
    return nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));
  }

  const rects = nodes.map((n) => ({ node: n, rect: nodeRect(n, getSize) }));

  if (mode === 'left') {
    const minX = Math.min(...rects.map((r) => r.rect.x));
    return rects.map(({ node }) => ({ id: node.id, x: Math.round(minX), y: node.y }));
  }
  if (mode === 'right') {
    const maxRight = Math.max(...rects.map((r) => r.rect.x + r.rect.w));
    return rects.map(({ node, rect }) => ({ id: node.id, x: Math.round(maxRight - rect.w), y: node.y }));
  }
  if (mode === 'top') {
    const minY = Math.min(...rects.map((r) => r.rect.y));
    return rects.map(({ node }) => ({ id: node.id, x: node.x, y: Math.round(minY) }));
  }
  if (mode === 'bottom') {
    const maxBottom = Math.max(...rects.map((r) => r.rect.y + r.rect.h));
    return rects.map(({ node, rect }) => ({ id: node.id, x: node.x, y: Math.round(maxBottom - rect.h) }));
  }
  if (mode === 'center-x') {
    const minX = Math.min(...rects.map((r) => r.rect.x));
    const maxRight = Math.max(...rects.map((r) => r.rect.x + r.rect.w));
    const center = (minX + maxRight) / 2;
    return rects.map(({ node, rect }) => ({ id: node.id, x: Math.round(center - rect.w / 2), y: node.y }));
  }
  const minY = Math.min(...rects.map((r) => r.rect.y));
  const maxBottom = Math.max(...rects.map((r) => r.rect.y + r.rect.h));
  const center = (minY + maxBottom) / 2;
  return rects.map(({ node, rect }) => ({ id: node.id, x: node.x, y: Math.round(center - rect.h / 2) }));
}

/** Distribute 3+ nodes evenly along the horizontal or vertical axis while keeping outer nodes fixed. */
export function distributeNodes(
  nodes: CanvasNode[],
  axis: 'horizontal' | 'vertical',
  getSize: NodeSizeFn = defaultNodeSize
): { id: string; x: number; y: number }[] {
  if (nodes.length < 3) {
    return nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));
  }

  const items = nodes.map((n) => ({ node: n, rect: nodeRect(n, getSize) }));

  if (axis === 'horizontal') {
    const sorted = [...items].sort((a, b) => a.rect.x - b.rect.x);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const span = last.rect.x + last.rect.w - first.rect.x;
    const totalWidths = sorted.reduce((acc, it) => acc + it.rect.w, 0);
    const gap = (span - totalWidths) / (sorted.length - 1);

    let cursor = first.rect.x;
    const positions = new Map<string, { x: number; y: number }>();
    for (const it of sorted) {
      positions.set(it.node.id, { x: Math.round(cursor), y: it.node.y });
      cursor += it.rect.w + gap;
    }
    return nodes.map((n) => ({ id: n.id, ...positions.get(n.id)! }));
  }

  const sorted = [...items].sort((a, b) => a.rect.y - b.rect.y);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const span = last.rect.y + last.rect.h - first.rect.y;
  const totalHeights = sorted.reduce((acc, it) => acc + it.rect.h, 0);
  const gap = (span - totalHeights) / (sorted.length - 1);

  let cursor = first.rect.y;
  const positions = new Map<string, { x: number; y: number }>();
  for (const it of sorted) {
    positions.set(it.node.id, { x: it.node.x, y: Math.round(cursor) });
    cursor += it.rect.h + gap;
  }
  return nodes.map((n) => ({ id: n.id, ...positions.get(n.id)! }));
}

/** Return all non-frame nodes whose center lies inside the given frame bounds. */
export function nodesInsideFrame(
  nodes: CanvasNode[],
  frame: CanvasNode,
  getSize: NodeSizeFn = defaultNodeSize
): CanvasNode[] {
  const f = nodeRect(frame, getSize);
  return nodes.filter((node) => {
    if (node.id === frame.id || node.kind === 'frame') return false;
    const r = nodeRect(node, getSize);
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    return cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h;
  });
}
