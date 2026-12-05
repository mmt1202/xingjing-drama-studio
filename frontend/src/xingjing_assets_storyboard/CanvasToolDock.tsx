import { useState, type ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useCanvasText } from "./creation-canvas-i18n";

const labelsPreference = "xingjing.canvas.showToolLabels";

export function CanvasToolDock({ children }: { children: ReactNode }) {
  const t = useCanvasText();
  const [pinned, setPinned] = useState(() => {
    try { return localStorage.getItem(labelsPreference) === "true"; }
    catch { return false; }
  });
  const Pin = pinned ? PanelLeftClose : PanelLeftOpen;
  return <div className="xj-canvas-dock-anchor">
    <nav className="xj-canvas-toolbox" aria-label={t("canvasTools")} data-pinned={pinned}>
      <div className="xj-canvas-dock-pin">
        <button type="button" aria-label={t("toolLabels")} aria-pressed={pinned}
          title={t(pinned ? "unpinToolLabels" : "toolLabels")} onClick={() => {
            const next = !pinned;
            setPinned(next);
            try { localStorage.setItem(labelsPreference, String(next)); }
            catch { /* The dock can still expand locally. */ }
          }}>
          <Pin size={17} aria-hidden="true"/>
          <span>{t("toolLabels")}</span>
        </button>
      </div>
      {children}
    </nav>
  </div>;
}
