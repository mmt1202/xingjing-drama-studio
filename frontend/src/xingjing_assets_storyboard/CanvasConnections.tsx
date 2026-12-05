import { useMemo } from "react";
import type { CanvasEdge, CanvasNode } from "./creation-canvas-model";
import { cardSize, wirePath, type MediaRatios, type OpenCardSize } from "./creation-canvas-layout";
import { useCanvasText } from "./creation-canvas-i18n";
import type { CanvasPoint } from "./CanvasPaletteItem";

export function sameConnection(a: CanvasEdge | undefined, b: CanvasEdge) {
  return a?.source === b.source && a.target === b.target;
}

export function CanvasConnections({ edges, positions, ratios, openCard, width, height, draft, selected, selectedNodes,
  hand, nodeName, onSelect }: {
  edges: readonly CanvasEdge[];
  positions: ReadonlyMap<string, CanvasNode>;
  ratios: MediaRatios;
  openCard?: OpenCardSize;
  width: number;
  height: number;
  draft?: { source: CanvasNode; x: number; y: number; target?: string };
  selected?: CanvasEdge;
  selectedNodes: ReadonlySet<string>;
  hand: boolean;
  nodeName: (n: CanvasNode) => string;
  onSelect: (edge: CanvasEdge, point: CanvasPoint) => void;
}) {
  const t = useCanvasText();
  const boxes = useMemo(() => Array.from(positions.values(), n => ({ id: n.id, x: n.x, y: n.y,
    ...cardSize(n, ratios, openCard), portY: n.id === openCard?.id ? openCard.portY : undefined })), [positions, ratios, openCard]);
  const byId = useMemo(() => new Map(boxes.map(item => [item.id, item])), [boxes]);
  const curves = useMemo(() => edges.flatMap(edge => {
    const outlet = byId.get(edge.source), inlet = byId.get(edge.target);
    if (!outlet || !inlet) return [];
    return [{ edge, outlet, inlet, path: wirePath(outlet, inlet, boxes) }];
  }), [edges, byId, boxes]);
  const previewSource = draft && byId.get(draft.source.id);
  const previewTarget = draft?.target && byId.get(draft.target);
  function midpoint(group: SVGGElement) {
    const path = group.querySelector("path")!;
    return path.getPointAtLength(path.getTotalLength() / 2);
  }
  return (
    <svg className="xj-canvas-wires" width={width} height={height} role="group" aria-label={t("connections")}
      data-emphasis={!!selected || curves.some(({ edge }) => selectedNodes.has(edge.source) || selectedNodes.has(edge.target))}>
      {curves.map(({ edge, outlet, inlet, path }) => {
        const source = positions.get(edge.source)!, target = positions.get(edge.target)!;
        const active = sameConnection(selected, edge);
        const label = t("edgeLabel", { from: nodeName(source), to: nodeName(target), role: t(edge.role) });
        return (
          <g key={JSON.stringify([edge.source, edge.target])} data-canvas-edge={edge.role}
            data-edge-source={edge.source} data-edge-target={edge.target}
            data-related={!selected && (selectedNodes.has(edge.source) || selectedNodes.has(edge.target))}
            data-selected={active} role="button" tabIndex={hand ? -1 : 0} aria-label={label} aria-pressed={active}
            onPointerDown={e => { if (!hand && e.button === 0) e.preventDefault(); }}
            onClick={e => {
              if (hand) return;
              e.stopPropagation();
              e.currentTarget.focus({ preventScroll: true });
              const transform = e.currentTarget.ownerSVGElement?.getScreenCTM();
              const point = transform && e.detail
                ? new DOMPoint(e.clientX, e.clientY).matrixTransform(transform.inverse())
                : midpoint(e.currentTarget);
              onSelect(edge, point);
            }}
            onKeyDown={e => {
              if (!hand && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault(); onSelect(edge, midpoint(e.currentTarget));
              }
            }}>
            <title>{label}</title>
            <path className="xj-canvas-edge-line" d={path} />
            <path className="xj-canvas-edge-hit" d={path} />
            <circle className="xj-canvas-edge-terminal" cx={outlet.x + outlet.width} cy={outlet.y + (outlet.portY ?? outlet.height / 2)} r={4} aria-hidden="true" />
            <circle className="xj-canvas-edge-terminal" cx={inlet.x} cy={inlet.y + (inlet.portY ?? inlet.height / 2)} r={4} aria-hidden="true" />
          </g>
        );
      })}
      {draft && previewSource && <path className="xj-canvas-drawing" data-snapped={!!previewTarget}
        d={wirePath(previewSource, previewTarget || { id: "", x: draft.x, y: draft.y, width: 0, height: 0 }, [])} />}
    </svg>
  );
}
