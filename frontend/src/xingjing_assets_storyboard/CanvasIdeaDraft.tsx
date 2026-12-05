import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { CanvasNode } from "./creation-canvas-model";
import { useCanvasText } from "./creation-canvas-i18n";

export function CanvasIdeaDraft({ node, editable, onEdit }: {
  node: CanvasNode;
  editable: boolean;
  onEdit: (text: string) => void;
}) {
  const t = useCanvasText();
  const fieldId = useId();
  const [expanded, setExpanded] = useState(false);
  return <section className="xj-card-idea" aria-label={t("ideaDraft")}>
    <button type="button" className="xj-idea-toggle" aria-expanded={expanded} aria-controls={fieldId}
      onClick={() => setExpanded(value => !value)}>
      <span>{t("ideaDraft")}</span>
      {!expanded && <small>{node.text || t("draftEmpty")}</small>}
      <ChevronDown size={15}/>
    </button>
    <div id={fieldId} hidden={!expanded}>
      <textarea aria-label={t("ideaDraft")} placeholder={t("ideaHint")} rows={3} maxLength={24000}
        readOnly={!editable} value={node.text} onChange={event => onEdit(event.target.value)}/>
    </div>
  </section>;
}
