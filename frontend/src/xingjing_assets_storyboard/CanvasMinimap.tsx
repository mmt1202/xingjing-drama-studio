import { useLayoutEffect, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { cardSize, contentBounds, type MediaRatios, type OpenCardSize } from "./creation-canvas-layout";
import { useCanvasText } from "./creation-canvas-i18n";
import type { CanvasNode } from "./creation-canvas-model";

const mapWidth = 160;
const mapHeight = 96;
const padding = 8;
const clampToMap = (n: number, length: number) => Math.min(length, Math.max(0, n));
const arrows = { ArrowUp: [0, -1], ArrowRight: [1, 0], ArrowDown: [0, 1], ArrowLeft: [-1, 0] } as const;

interface Props {
  nodes: readonly CanvasNode[];
  selected: ReadonlySet<string>;
  ratios: MediaRatios;
  openCard?: OpenCardSize;
  viewport: RefObject<HTMLDivElement | null>;
  world: RefObject<HTMLDivElement | null>;
  zoom: number;
}

export function CanvasMinimap({ nodes, selected, ratios, openCard, viewport, world, zoom }: Props) {
  const t = useCanvasText();
  const bounds = contentBounds(nodes, ratios, openCard);
  const scale = Math.min((mapWidth - padding * 2) / Math.max(1, bounds.width), (mapHeight - padding * 2) / Math.max(1, bounds.height));
  const xOffset = (mapWidth - bounds.width * scale) / 2 - bounds.left * scale;
  const yOffset = (mapHeight - bounds.height * scale) / 2 - bounds.top * scale;
  const [frame, setFrame] = useState<{ x: number; y: number; width: number; height: number }>();

  useLayoutEffect(() => {
    const view = viewport.current;
    const space = world.current;
    if (!view || !space) return;
    function measure() {
      if (!view || !space) return;
      const viewRect = view.getBoundingClientRect();
      const worldRect = space.getBoundingClientRect();
      const next = {
        x: (viewRect.left - worldRect.left) / zoom,
        y: (viewRect.top - worldRect.top) / zoom,
        width: view.clientWidth / zoom,
        height: view.clientHeight / zoom,
      };
      setFrame(previous => previous && previous.x === next.x && previous.y === next.y &&
        previous.width === next.width && previous.height === next.height ? previous : next);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    observer.observe(space.parentElement ?? space);
    view.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      view.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [viewport, world, zoom, bounds.width, bounds.height, bounds.left, bounds.top]);

  function moveTo(mapX: number, mapY: number) {
    const view = viewport.current;
    const space = world.current;
    if (!view || !space) return;
    const viewRect = view.getBoundingClientRect();
    const worldRect = space.getBoundingClientRect();
    view.scrollBy(worldRect.left - viewRect.left + (mapX - xOffset) / scale * zoom - view.clientWidth / 2,
      worldRect.top - viewRect.top + (mapY - yOffset) / scale * zoom - view.clientHeight / 2);
  }
  function moveToPointer(event: PointerEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    moveTo((event.clientX - rect.left) / rect.width * mapWidth, (event.clientY - rect.top) / rect.height * mapHeight);
  }
  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (!(event.key in arrows)) return;
    const view = viewport.current;
    if (!view) return;
    event.preventDefault();
    event.stopPropagation();
    const [x, y] = arrows[event.key as keyof typeof arrows];
    view.scrollBy(x * view.clientWidth / 4, y * view.clientHeight / 4);
  }

  const x = frame ? frame.x * scale + xOffset : 0;
  const y = frame ? frame.y * scale + yOffset : 0;
  const viewLeft = clampToMap(x, mapWidth - 3);
  const viewTop = clampToMap(y, mapHeight - 3);
  return <button type="button" className="xj-canvas-minimap" aria-label={t("minimap")} title={t("minimapHint")}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      moveToPointer(event);
    }}
    onPointerMove={event => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) moveToPointer(event);
    }}
    onKeyDown={handleKey} onClick={event => { if (event.detail === 0) moveTo(mapWidth / 2, mapHeight / 2); }}>
    <svg viewBox={`0 0 ${mapWidth} ${mapHeight}`} aria-hidden="true">
      {nodes.map(node => {
        const size = cardSize(node, ratios, openCard);
        return <rect className="xj-canvas-map-node" key={node.id} data-kind={node.kind} data-selected={selected.has(node.id)}
          x={node.x * scale + xOffset} y={node.y * scale + yOffset} width={Math.max(2, size.width * scale)}
          height={Math.max(2, size.height * scale)} rx={1.5}/>;
      })}
      {frame && <rect className="xj-canvas-map-view" x={viewLeft} y={viewTop} rx={2}
        width={Math.max(3, clampToMap(x + frame.width * scale, mapWidth) - viewLeft)}
        height={Math.max(3, clampToMap(y + frame.height * scale, mapHeight) - viewTop)}/>}
    </svg>
  </button>;
}
