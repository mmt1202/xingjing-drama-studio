import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useCanvasText } from "./creation-canvas-i18n";

export type CanvasPoint = { x: number; y: number };

export function CanvasPaletteItem({ label, hint, disabled, onChoose, children }: {
  label: string; hint?: string; disabled?: boolean; onChoose: (screenPoint?: CanvasPoint) => void; children: ReactNode;
}) {
  const t = useCanvasText();
  const press = useRef<{ id: number; x: number; y: number; dragging: boolean }>(undefined);
  const skipClick = useRef(false);
  const [preview, setPreview] = useState<CanvasPoint>();
  function cancel() {
    press.current = undefined;
    setPreview(undefined);
  }
  return <>
    <button type="button" className="xj-canvas-palette-item" aria-label={label} title={hint ?? t("dragToCanvas")} disabled={disabled}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        skipClick.current = false;
        press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = press.current;
        if (!start || event.pointerId !== start.id) return;
        if (!start.dragging && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
        start.dragging = true;
        setPreview({ x: event.clientX, y: event.clientY });
      }}
      onPointerUp={event => {
        const start = press.current;
        if (!start || event.pointerId !== start.id) return;
        skipClick.current = start.dragging || Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5;
        cancel();
        if (skipClick.current) onChoose({ x: event.clientX, y: event.clientY });
      }}
      onPointerCancel={cancel} onLostPointerCapture={cancel}
      onClick={event => { if (!event.detail || !skipClick.current) onChoose(); }}
    >{children}</button>
    {preview && createPortal(<div aria-hidden="true" className="xj-canvas-drag-preview"
      style={{ left: preview.x + 12, top: preview.y + 12 }}>{label}</div>, document.body)}
  </>;
}
