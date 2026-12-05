import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { CanvasPoint } from "./CanvasPaletteItem";

export interface CanvasMenuAction<Id extends string> {
  id: Id;
  label: string;
  icon: ReactNode;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
}

export function CanvasContextMenu<Id extends string>({ at, label, actions, onClose, onAction }: {
  at: CanvasPoint;
  label: string;
  actions: readonly CanvasMenuAction<Id>[];
  onClose: (restoreFocus?: boolean) => void;
  onAction: (action: Id) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current, stage = menu?.parentElement;
    if (!menu || !stage) return;
    menu.style.left = Math.max(8, Math.min(at.x, stage.clientWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(at.y, stage.clientHeight - menu.offsetHeight - 8)) + "px";
    (menu.querySelector<HTMLButtonElement>("button:enabled") ?? menu).focus({ preventScroll: true });
  }, [at]);

  return <div
    className="xj-canvas-context xj-dropdown-panel"
    ref={ref}
    role="menu"
    tabIndex={-1}
    aria-label={label}
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
      if (!buttons.length) return;
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
        (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next].focus();
    }}
  >
    {actions.map(action => <button
      key={action.id}
      type="button"
      role="menuitem"
      className="xj-dropdown-option"
      data-danger={action.danger || undefined}
      disabled={action.disabled}
      onClick={() => { onClose(true); onAction(action.id); }}
    >
      {action.icon}<span>{action.label}</span>{action.shortcut && <kbd>{action.shortcut}</kbd>}
    </button>)}
  </div>;
}
