import type { CanvasGraph, CanvasNode } from "./creation-canvas-model";
import type { CanvasPoint } from "./CanvasPaletteItem";

export const canvasNodeLimit = 500;
const edgeLimit = 1500;
export const canvasGroupLimit = 100;
const positionLimit = 32768;

let clipboard: { scope: string; fragment: CanvasGraph } | undefined;

export function readCanvasClipboard(scope: string) {
  return clipboard?.scope === scope ? clipboard.fragment : undefined;
}

export function copyCanvasNodes(scope: string, graph: CanvasGraph, ids: ReadonlySet<string>, copyNode: (node: CanvasNode) => CanvasNode) {
  const nodes = graph.nodes.filter(node => ids.has(node.id)).map(copyNode);
  if (!nodes.length) return 0;
  const groups = new Set(nodes.map(node => node.group));
  clipboard = {
    scope,
    fragment: {
      nodes,
      edges: graph.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)),
      groups: graph.groups.filter(group => groups.has(group.id)),
    },
  };
  return nodes.length;
}

export function pasteCanvasNodes(graph: CanvasGraph, fragment: CanvasGraph, at: CanvasPoint) {
  if (graph.nodes.length + fragment.nodes.length > canvasNodeLimit ||
      graph.edges.length + fragment.edges.length > edgeLimit ||
      graph.groups.length + fragment.groups.length > canvasGroupLimit) return undefined;

  const xs = fragment.nodes.map(node => node.x), ys = fragment.nodes.map(node => node.y);
  const left = Math.min(...xs), top = Math.min(...ys);
  const dx = Math.max(-positionLimit - left, Math.min(positionLimit - Math.max(...xs), Math.round(at.x - left)));
  const dy = Math.max(-positionLimit - top, Math.min(positionLimit - Math.max(...ys), Math.round(at.y - top)));
  const ids = new Map(fragment.nodes.map(node => [node.id, crypto.randomUUID()]));
  const groups = new Map(fragment.groups.map(group => [group.id, crypto.randomUUID()]));
  const nodes = fragment.nodes.map(node => ({
    ...node,
    id: ids.get(node.id)!,
    chatTaskId: undefined,
    x: node.x + dx,
    y: node.y + dy,
    group: node.group ? groups.get(node.group) : undefined,
  }));
  const edges = fragment.edges.map(edge => ({ ...edge, source: ids.get(edge.source)!, target: ids.get(edge.target)! }));
  return {
    nodes,
    graph: {
      nodes: [...graph.nodes, ...nodes],
      edges: [...graph.edges, ...edges],
      groups: [...graph.groups, ...fragment.groups.map(group => ({ ...group, id: groups.get(group.id)! }))],
    },
  };
}
