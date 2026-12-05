import { ChevronDown } from "lucide-react";
import { useState } from "react";
import type { AiModel, AiResolved } from "./api";
import { useAiTranslation } from "./i18n";
import type { AiOptions, AiSelection } from "./overrides";

const isMedia = (kind: string) => kind === "image" || kind === "video";
export const sourceKey = (source?: string) => source === "project" ? "projectSource" : source || "default";

export function modelsFor(kind: string, models: AiModel[]) {
  if (kind === "style") return models.filter(model => model.vision);
  if (kind === "assistant") return models.filter(model => model.assistant);
  return models.filter(model => model.media === (isMedia(kind) ? kind : "text"));
}

export function compatibleSelection(kind: string, resolved: AiResolved, patch: AiSelection, models: AiModel[]) {
  const config = { ...resolved.config, ...patch };
  const model = modelsFor(kind, models).find(option => option.id === config.model);
  return Boolean(model && (config.thinking === "off" ? !model.thinkingRequired : (model.thinking && model.efforts.includes(config.effort)))
    && (config.search === "off" || model.search));
}

export function selectionForModel(id: string, resolved: AiResolved, patch: AiSelection, choices: AiModel[]) {
  const config = { ...resolved.config, ...patch };
  const next: Partial<AiOptions> = { ...patch };
  if (id) next.model = id;
  else delete next.model;
  const model = choices.find(option => option.id === (id || resolved.config.model));
  if (model) {
    if (!model.thinking && config.thinking === "on") next.thinking = "off";
    if (model.thinkingRequired) next.thinking = "on";
    if (model.thinking && (next.thinking ?? config.thinking) === "on" && model.efforts.length && !model.efforts.includes(config.effort)) {
      next.effort = model.efforts[model.efforts.length - 1] as AiOptions["effort"];
    }
    if (!model.search && config.search !== "off") next.search = "off";
  }
  return next;
}

export function AiModelFields({ task, resolved, models, patch, onChange, disabled, action = false, draftSource = "task", advancedOnly = false }: {
  task: string; resolved: AiResolved; models: AiModel[]; patch: AiSelection;
  onChange: (patch: Partial<AiOptions>) => void; disabled?: boolean; action?: boolean; draftSource?: string; advancedOnly?: boolean;
}) {
  const { t } = useAiTranslation();
  const [adjustment, setAdjustment] = useState<{ task: string; model: string; baseline: string; fields: string[] }>();
  const config = { ...resolved.config, ...patch };
  const choices = modelsFor(task, models);
  const selected = choices.find(model => model.id === config.model);
  const valid = compatibleSelection(task, resolved, patch, models);
  const groups = [...new Set(choices.map(model => model.providerLabel || model.provider))];
  const efforts = (selected?.efforts.length ? selected.efforts : [config.effort]) as AiOptions["effort"][];
  function changeModel(id: string) {
    const next = selectionForModel(id, resolved, patch, choices);
    const changed = (["thinking", "effort", "search"] as const).filter(key => (next[key] ?? resolved.config[key]) !== config[key]);
    setAdjustment({ task, model: id || resolved.config.model, baseline: JSON.stringify(resolved.config), fields: changed });
    onChange(next);
  }
  function field<K extends Exclude<keyof AiOptions, "model">>(name: K, values: AiOptions[K][], inactive = false) {
    return <label className="xj-ai-field"><span>{t(name)}{!action && <small>{t(sourceKey(name in patch ? draftSource : resolved.sources[name]))}</small>}</span>
      <select disabled={disabled || inactive} value={config[name]} onChange={event => onChange({ ...patch, [name]: event.target.value })}>
        {!values.includes(config[name]) && <option value={config[name]} disabled>{t(config[name])} · {t("unsupported")}</option>}
        {values.map(value => <option key={value} value={value} disabled={
          (name === "thinking" && value === "on" && !selected?.thinking)
          || (name === "thinking" && value === "off" && selected?.thinkingRequired)
          || (name === "effort" && !selected?.efforts.includes(value))
          || (name === "search" && value !== "off" && !selected?.search)
        }>{t(value)}</option>)}
      </select>
    </label>;
  }
  const modelInput = <label className="xj-ai-field xj-ai-model"><span>{t("model")}{!action && <small>{t(sourceKey("model" in patch ? draftSource : resolved.sources.model))}</small>}</span>
    <select disabled={disabled || !choices.length} value={action ? patch.model ?? "" : config.model} onChange={event => changeModel(event.target.value)}>
      {action ? <option value="">{t("followModel", { model: resolved.model?.label || t("unavailable") })}</option> : <option value="" disabled>{t("choose")}</option>}
      {config.model && !selected && (!action || patch.model) && <option value={config.model} disabled>{t("unavailable")}</option>}
      {groups.map(group => <optgroup key={group} label={group}>
        {choices.filter(model => (model.providerLabel || model.provider) === group).map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
      </optgroup>)}
    </select>
  </label>;
  const bounds = { light: [1, 1, 3, 0], standard: [2, 3, 5, 3], deep: [3, 6, 8, 6] }[config.searchStrength];
  const limits = config.searchStrength === resolved.config.searchStrength ? resolved.searchLimits : {
    rounds: bounds[0], queries: bounds[1], results: bounds[2], fetches: bounds[3],
  };
  const advanced = !isMedia(task) && <>
    <div className="xj-ai-fields">
      {field("thinking", ["off", "on"], !selected?.thinking && config.thinking === "off")}
      {field("effort", efforts, config.thinking === "off" || !selected?.thinking)}
      {field("search", ["off", "auto", "required"], !selected?.search && config.search === "off")}
      {field("searchStrength", ["light", "standard", "deep"], config.search === "off")}
    </div>
    {selected?.thinkingRequired && <p className="xj-ai-help">{t("thinkingRequired")}</p>}
    {config.search !== "off" && <p className="xj-ai-help">{selected?.searchEngine === "openai"
      ? t("openaiSearchHelp", { calls: selected.searchScopes?.[config.searchStrength]?.toolCalls, scope: t(config.searchStrength) })
      : t("searchHelp", limits)}</p>}
  </>;
  return <div className="xj-ai-model-form">
    {!advancedOnly && modelInput}
    {selected && !isMedia(task) && <div className="xj-ai-model-summary">
      <span>{selected.providerLabel || selected.provider} · {selected.model}</span>
      <div><span>{t(selected.thinking ? "supportsThinking" : "plainText")}</span>{selected.search && <span>{t("supportsSearch")}</span>}{selected.vision && <span>{t("supportsVision")}</span>}</div>
    </div>}
    {adjustment?.task === task && adjustment.model === config.model && adjustment.baseline === JSON.stringify(resolved.config) && adjustment.fields.length > 0 && <p className="xj-ai-help" role="status">{t("optionsAdjusted", { fields: adjustment.fields.map(field => t(field)).join(" / ") })}</p>}
    {task === "assistant" && <p className="xj-ai-help">{t("agentCompatibility")}</p>}
    {!choices.length ? <p className="xj-ai-warning" role="status">{t("noModel")}</p>
      : !valid && <p className="xj-ai-warning" role="alert">{t("compatibility")}</p>}
    {advanced && (action && !advancedOnly ? <details className="xj-ai-advanced"><summary>{t("advancedOptions")}<ChevronDown size={14} aria-hidden="true" /></summary>{advanced}</details> : advanced)}
  </div>;
}
