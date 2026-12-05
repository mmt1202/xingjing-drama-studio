import type { CanvasGraph, CanvasNode } from "./creation-canvas-model";

export type MediaRatios = Readonly<Record<string, number>>;
export const canvasCard = { width: 308, height: 192 };
export interface OpenCardSize { id: string; width: number; height: number; portY?: number }

export function cardSize(node: CanvasNode, ratios: MediaRatios = {}, open?: OpenCardSize) {
  if (open?.id === node.id) return { width: open.width, height: open.height };
  const ratio = ratios[node.candidateId ?? node.id];
  if (node.kind === "candidate" || (ratio && (node.kind === "asset" || node.kind === "image" || node.kind === "video"))) {
    const aspect = ratio || (node.mediaType === "video" ? 16 / 9 : 9 / 16);
    const width = aspect < 0.85 ? 268 : aspect > 1.2 ? 352 : 310;
    const picture = Math.round(Math.min(385, Math.max(155, (width - 2) / aspect)));
    const chrome = node.kind === "candidate" ? 88 : node.kind === "asset" ? 44 : 78;
    return { width, height: chrome + picture };
  }
  if (node.kind === "asset") return { width: 276, height: 214 };
  if (node.kind === "blocking") return { width: 288, height: 211 };
  if (node.id === "direction") return { width: 322, height: 202 };
  if (node.kind === "text" && !node.text.trim()) return { width: 270, height: 128 };
  return canvasCard;
}

export function contentBounds(nodes: readonly CanvasNode[], ratios: MediaRatios, open?: OpenCardSize) {
  if (!nodes.length) return { left: 0, top: 0, width: 0, height: 0 };
  const left = Math.min(...nodes.map(n => n.x));
  const top = Math.min(...nodes.map(n => n.y));
  return {
    left, top,
    width: Math.max(...nodes.map(n => n.x + cardSize(n, ratios, open).width)) - left,
    height: Math.max(...nodes.map(n => n.y + cardSize(n, ratios, open).height)) - top,
  };
}

type Bounds = { x: number; y: number; width: number; height: number };
const overlaps = (a: number, length: number, b: number, other: number) => a < b + other + 18 && b < a + length + 18;
const intersects = (a: Bounds, b: Bounds) => overlaps(a.x, a.width, b.x, b.width) && overlaps(a.y, a.height, b.y, b.height);

function nearestClearPosition(node: CanvasNode, size: ReturnType<typeof cardSize>, occupied: Bounds[]) {
  const box = { x: node.x, y: node.y, ...size };
  if (!occupied.some(other => intersects(box, other))) return node;
  let { x, y } = node;
  const row = occupied.filter(other => overlaps(y, size.height, other.y, other.height)).sort((a, b) => a.x - b.x);
  for (const other of row) if (overlaps(x, size.width, other.x, other.width)) x = other.x + other.width + 18;
  const column = occupied.filter(other => overlaps(node.x, size.width, other.x, other.width)).sort((a, b) => a.y - b.y);
  for (const other of column) if (overlaps(y, size.height, other.y, other.height)) y = other.y + other.height + 18;
  return x - node.x < y - node.y ? { ...node, x } : { ...node, y };
}

/** Make space around adjacent cards; explicitly stacked cards keep their stacking order. */
export function spaceCanvasCards(nodes: readonly CanvasNode[], ratios: MediaRatios) {
  const placed = new Map<string, CanvasNode>();
  const occupied: (Bounds & { origin: CanvasNode })[] = [];
  for (const node of [...nodes].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const size = cardSize(node, ratios);
    const neighbors = occupied.filter(({ origin }) => Math.abs(origin.x - node.x) > 90 || Math.abs(origin.y - node.y) > 80);
    const result = nearestClearPosition(node, size, neighbors);
    occupied.push({ x: result.x, y: result.y, ...size, origin: node });
    placed.set(node.id, result);
  }
  return nodes.map(node => placed.get(node.id) ?? node);
}

/** Reserve room for one open editor without changing any saved card position. */
export function makeRoomForEditor(nodes: readonly CanvasNode[], ratios: MediaRatios, open?: OpenCardSize): readonly CanvasNode[] {
  const owner = open && nodes.find(n => n.id === open.id);
  if (!owner || !open) return nodes;
  const editor = { x: owner.x, y: owner.y, width: open.width, height: open.height };
  const occupied = [editor];
  const pending: CanvasNode[] = [];
  for (const node of nodes) {
    if (node.id === owner.id) continue;
    const size = cardSize(node, ratios);
    if (intersects(editor, { x: node.x, y: node.y, ...size })) pending.push(node);
    else occupied.push({ x: node.x, y: node.y, ...size });
  }
  if (!pending.length) return nodes;
  const moved = new Map<string, CanvasNode>();
  for (const node of pending) {
    const size = cardSize(node, ratios);
    const placed = nearestClearPosition(node, size, occupied);
    moved.set(node.id, placed);
    occupied.push({ x: placed.x, y: placed.y, ...size });
  }
  return nodes.map(node => moved.get(node.id) ?? node);
}

export function openRow(nodes: readonly CanvasNode[], node: CanvasNode, x: number, y: number, ratios: MediaRatios) {
  const size = cardSize(node, ratios);
  for (const other of [...nodes].sort((a, b) => a.y - b.y)) {
    const neighbor = cardSize(other, ratios);
    if (x < other.x + neighbor.width + 18 && x + size.width + 18 > other.x &&
        y < other.y + neighbor.height + 18 && y + size.height + 18 > other.y) {
      y = other.y + neighbor.height + 28;
    }
  }
  return y;
}

/** Follow actual input → generation → output links. Independent chains keep separate rows. */
export function arrangeCanvas(graph: CanvasGraph, ratios: MediaRatios): CanvasNode[] {
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const parents = new Map<string, string[]>(), neighbors = new Map<string, string[]>();
  for (const { source, target } of graph.edges) {
    parents.set(target, [...(parents.get(target) ?? []), source]);
    neighbors.set(source, [...(neighbors.get(source) ?? []), target]);
    neighbors.set(target, [...(neighbors.get(target) ?? []), source]);
  }
  const ranks = new Map<string, number>();
  function rank(n: CanvasNode): number {
    const known = ranks.get(n.id);
    if (known !== undefined) return known;
    const base = n.kind === "candidate" ? 2 : n.kind === "image" || n.kind === "video" ? 1 : 0;
    ranks.set(n.id, base);
    const incoming = (parents.get(n.id) ?? []).map(id => byId.get(id)).filter(n => n !== undefined);
    const result = Math.max(base, ...incoming.map(p => rank(p) + 1));
    ranks.set(n.id, result);
    return result;
  }
  const visited = new Set<string>();
  const components: Map<number, CanvasNode[]>[] = [];
  const laneWidths: number[] = [];
  const gap = 24;
  const columns = (list: CanvasNode[]) => list.length >= 4 ? Math.ceil(Math.sqrt(list.length)) : 1;
  for (const node of graph.nodes) {
    if (visited.has(node.id)) continue;
    const lanes = new Map<number, CanvasNode[]>(), queue = [node];
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (visited.has(item.id)) continue;
      visited.add(item.id);
      const depth = rank(item);
      lanes.set(depth, [...(lanes.get(depth) ?? []), item]);
      for (const id of neighbors.get(item.id) ?? []) {
        const next = byId.get(id);
        if (next && !visited.has(id)) queue.push(next);
      }
    }
    for (const [depth, list] of lanes) {
      const cols = columns(list);
      const width = Math.max(...list.map(n => cardSize(n, ratios).width));
      laneWidths[depth] = Math.max(laneWidths[depth] ?? 0, cols * width + (cols - 1) * gap);
    }
    components.push(lanes);
  }
  const laneX = (depth: number) => laneWidths.slice(0, depth).reduce((x, width) => x + width + 86, 32);
  const placed = new Map<string, CanvasNode>(), nextY = new Map<number, number>();
  for (const lanes of components) {
    const top = Math.max(32, ...Array.from(lanes.keys(), k => nextY.get(k) ?? 32));
    const stacks = Array.from(lanes, ([depth, list]) => {
      const cols = columns(list), rows: CanvasNode[][] = [];
      for (let i = 0; i < list.length; i += cols) rows.push(list.slice(i, i + cols));
      const heights = rows.map(row => Math.max(...row.map(n => cardSize(n, ratios).height)));
      return { depth, rows, heights, height: heights.reduce((sum, h) => sum + h + gap, -gap) };
    });
    const height = Math.max(...stacks.map(stack => stack.height));
    for (const stack of stacks) {
      let y = Math.round(top + (height - stack.height) / 2);
      stack.rows.forEach((row, i) => {
        let x = laneX(stack.depth);
        for (const node of row) {
          placed.set(node.id, { ...node, x, y });
          x += cardSize(node, ratios).width + gap;
        }
        y += stack.heights[i] + gap;
      });
      nextY.set(stack.depth, top + height + 54);
    }
  }
  const arranged = graph.nodes.map(n => placed.get(n.id) ?? n);
  if (arranged.some(n => n.x > 32768 || n.y > 32768)) {
    // Wrap unusually long chains into reading order within the document's coordinate range.
    const ordered = [...arranged].sort((a, b) => a.x - b.x || a.y - b.y);
    const columns = Math.ceil(Math.sqrt(ordered.length));
    const stepX = Math.max(...ordered.map(n => cardSize(n, ratios).width)) + 76;
    const stepY = Math.max(...ordered.map(n => cardSize(n, ratios).height)) + 48;
    ordered.forEach((n, i) => placed.set(n.id, { ...n, x: 32 + i % columns * stepX, y: 32 + Math.floor(i / columns) * stepY }));
    return graph.nodes.map(n => placed.get(n.id)!);
  }
  return arranged;
}

export interface CardBox extends Bounds { id: string; portY?: number }
type Point = { x: number; y: number };

function roundedPath(points: Point[]) {
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1];
    const d1 = Math.hypot(a.x - b.x, a.y - b.y), d2 = Math.hypot(c.x - b.x, c.y - b.y);
    if (!d1 || !d2) continue;
    const radius = Math.min(10, d1 / 2, d2 / 2);
    path += ` L ${b.x + (a.x - b.x) * radius / d1} ${b.y + (a.y - b.y) * radius / d1}`;
    path += ` Q ${b.x} ${b.y} ${b.x + (c.x - b.x) * radius / d2} ${b.y + (c.y - b.y) * radius / d2}`;
  }
  return path + ` L ${points.at(-1)!.x} ${points.at(-1)!.y}`;
}

export function wirePath(a: CardBox, b: CardBox, boxes: readonly CardBox[]) {
  const x1 = a.x + a.width, x2 = b.x, y1 = a.y + (a.portY ?? a.height / 2), y2 = b.y + (b.portY ?? b.height / 2);
  const bend = Math.max(32, Math.min(240, Math.abs(x2 - x1) * 0.5));
  const obstacles = boxes.filter(n => n.id !== a.id && n.id !== b.id &&
    n.x < x2 && n.x + n.width > x1 && n.y < Math.max(y1, y2) + 4 && n.y + n.height > Math.min(y1, y2) - 4);
  const blockers = obstacles.filter(n => {
    for (let i = 1; i < 16; i++) {
      const t = i / 16, u = 1 - t;
      const x = u ** 3 * x1 + 3 * u * u * t * (x1 + bend) + 3 * u * t * t * (x2 - bend) + t ** 3 * x2;
      const y = (u ** 3 + 3 * u * u * t) * y1 + (3 * u * t * t + t ** 3) * y2;
      if (x > n.x - 3 && x < n.x + n.width + 3 && y > n.y - 3 && y < n.y + n.height + 3) return true;
    }
    return false;
  });
  if (x2 > x1 && !blockers.length)
    return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
  const around = blockers.length ? blockers : [a, b];
  const above = Math.min(...around.map(n => n.y)) - 12;
  const below = Math.max(...around.map(n => n.y + n.height)) + 12;
  const mid = (y1 + y2) / 2;
  let lane = Math.abs(mid - above) <= Math.abs(mid - below) ? above : below;
  if (!blockers.length && (a.y + a.height < b.y || b.y + b.height < a.y)) {
    lane = (Math.max(a.y, b.y) + Math.min(a.y + a.height, b.y + b.height)) / 2;
  }
  const exit = x1 + Math.max(6, Math.min(22, ...blockers.map(n => (n.x - x1) / 2)));
  const entry = x2 - Math.max(6, Math.min(22, ...blockers.map(n => (x2 - n.x - n.width) / 2)));
  return roundedPath([{ x: x1, y: y1 }, { x: exit, y: y1 }, { x: exit, y: lane },
    { x: entry, y: lane }, { x: entry, y: y2 }, { x: x2, y: y2 }]);
}
