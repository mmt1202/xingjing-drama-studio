import { ChevronDown, Link2, Pin } from "lucide-react";
import { CanvasMedia } from "./CanvasLibrary";
import { useCanvasText } from "./creation-canvas-i18n";
import type { CanvasNode, CanvasRole } from "./creation-canvas-model";
import type { ShotItem, WorkspaceProjectScope } from "./contracts";

export interface CardInput {
  id: string;
  name: string;
  role: CanvasRole | "output" | "expression";
  selector?: string;
  versionId?: string;
  versionNo?: number;
  excerpt?: string;
  preserve?: string;
  thumbnail?: { url: string; projectId: string; kind: "image" | "video" };
  original?: { url: string; projectId: string; kind: "image" | "video" };
}

export function chatSources(inputs: readonly CardInput[], t: ReturnType<typeof useCanvasText>) {
  return inputs.flatMap(input => {
    if (!input.original) return [];
    const detail = [t(input.role), input.versionNo !== undefined && t("briefVersion", { n: input.versionNo })].filter(Boolean).join(" · ");
    return [{ key: input.id + ":" + (input.versionId ?? input.original.url), name: input.name, detail, ...input.original }];
  });
}

export function cardWritingBrief(node: CanvasNode, inputs: readonly CardInput[]) {
  return {
    kind: node.kind,
    preserve: [...new Set([node.preserve, ...inputs.map(input => input.preserve)].map(text => text?.trim()).filter((text): text is string => !!text))],
    linkedInputs: inputs.map(({ name, role, versionId, versionNo, excerpt }) => ({
      name, role, versionId, version: versionNo, description: excerpt?.slice(0, 600),
    })),
  };
}

export function CanvasCardBrief({ scope, node, inputs, editable, onChange, onOpen, excluded = [], onToggle, previous }: {
  scope: WorkspaceProjectScope; node: CanvasNode; inputs: readonly CardInput[]; editable: boolean;
  onChange: (value: string) => void; onOpen: (id: string) => void;
  excluded?: readonly string[]; onToggle?: (selector: string) => void;
  previous?: ShotItem;
}) {
  const t = useCanvasText();
  const active = inputs.filter(input => !input.selector || !excluded.includes(input.selector));
  const inherited = [...new Set(active.flatMap(input => input.preserve?.trim() ? [input.preserve.trim()] : []))];
  const preview = node.preserve?.trim() || inherited[0] || active.find(input => input.role === "instruction" && input.excerpt)?.excerpt
    || active.map(input => input.name).slice(0, 2).join(" · ");
  return <details className="xj-card-brief">
    <summary><Pin size={14}/><strong>{t("cardContinuity")}</strong><span>{preview}</span><ChevronDown size={14}/></summary>
    {inputs.length > 0 && <ul>{inputs.map(input => <li key={input.id}>
      {onToggle && input.selector && <input type="checkbox" checked={!excluded.includes(input.selector)} disabled={!editable}
        aria-label={t("includeReference", { name: input.name })} onChange={() => onToggle(input.selector!)}/>}
      <button type="button" onClick={() => onOpen(input.id)}>
        <span className="xj-brief-thumb">{input.thumbnail ? <CanvasMedia scope={{ ...scope, projectId: input.thumbnail.projectId }}
          url={input.thumbnail.url} kind={input.thumbnail.kind} title={input.name}/> : <Link2 size={14}/>}</span>
        <span><strong>{input.name}</strong><small>{t(input.role)}{input.versionNo !== undefined && " · " + t("briefVersion", { n: input.versionNo })}</small></span>
      </button>
      {input.excerpt && <small className="xj-brief-excerpt">{input.excerpt}</small>}
    </li>)}</ul>}
    {previous && <div className="xj-brief-previous">
      <strong>{t("previousShot", { n: previous.shotNo })}</strong>
      {previous.assetReferences.length > 0 && <small>{previous.assetReferences.map(asset => asset.name).join(" · ")}</small>}
      {previous.prompt && <p>{previous.prompt}</p>}
    </div>}
    {inherited.map(text => <p key={text}>{t("linkedKeep", { text })}</p>)}
    <label>{t("keepOnCard")}<textarea rows={2} value={node.preserve ?? ""} readOnly={!editable} maxLength={1600}
      placeholder={t("keepExample")} onChange={event => onChange(event.target.value)}/></label>
  </details>;
}
