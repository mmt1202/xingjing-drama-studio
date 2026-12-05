import { useCallback, useId, useMemo, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { getSessionEpoch } from "@/utils/auth";
import { AiModelFields, compatibleSelection, sourceKey } from "./AiModelFields";
import { useAiTranslation } from "./i18n";
import { actionChoiceKey, choiceTarget, consumeActionChoice, inheritedSelection, readActionChoice, sameAiOptions, subscribeActionChoices, writeActionChoice, type AiSelection } from "./overrides";
import { useAiSettings } from "./use-ai-settings";
import { useModelDialog } from "./use-model-dialog";
import "./ai.css";

export function useActionAiOptions(workspaceId: string, projectId: string | null | undefined, kind: string, targetKey: string) {
  const epoch = getSessionEpoch();
  const key = actionChoiceKey(epoch, workspaceId, projectId ?? "", kind, targetKey);
  const once = useSyncExternalStore(subscribeActionChoices, () => readActionChoice(key), () => inheritedSelection);
  const { actionChoices, choiceReadiness, load } = useAiSettings(projectId ? workspaceId : "", projectId);
  const savedTarget = choiceTarget(key);
  const remembered = actionChoices?.find(choice => choice.action === kind && choice.target === savedTarget)?.options;
  const value = useMemo(() => remembered && Object.keys(remembered).length ? Object.freeze({ ...remembered, ...once }) : once,
    [remembered, once]);
  const setValue = useCallback((next: AiSelection) => {
    if (epoch === getSessionEpoch() && workspaceId && projectId && targetKey) writeActionChoice(key, next);
  }, [epoch, key, workspaceId, projectId, targetKey]);
  const consume = useCallback((submitted: AiSelection) => {
    // A result may arrive after the creator picked a model for the next submission.
    if (getSessionEpoch() === epoch && sameAiOptions(value, submitted)) consumeActionChoice(key, once);
  }, [key, epoch, value, once]);
  return { key, value, setValue, consume, readiness: choiceReadiness ?? "loading", reload: load };
}

interface Props {
  workspaceId: string;
  projectId?: string | null;
  kind: string;
  label: string;
  scopeKey?: string;
  value: AiSelection;
  onChange: (selection: AiSelection) => void;
  disabled?: boolean;
}

export function AiActionSettings(props: Props) {
  const { workspaceId, projectId, kind, scopeKey, label, disabled } = props;
  if (!workspaceId || !projectId) return null;
  const identity = JSON.stringify([getSessionEpoch(), workspaceId, projectId, kind, scopeKey ?? label, !!disabled]);
  return <ActionPicker key={identity} {...props} />;
}

function ActionPicker({ workspaceId, projectId, kind, label, scopeKey, value, onChange, disabled }: Props) {
  const { t } = useAiTranslation();
  const { data, models, error, load, saveActionChoice } = useAiSettings(workspaceId, projectId);
  const [editing, setEditing] = useState<{ patch: AiSelection; remember: boolean }>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const title = useId();
  const resolved = data?.tasks[kind];
  const target = choiceTarget(scopeKey);
  const saved = data?.actionChoices?.find(choice => choice.action === kind && choice.target === target);
  const hasSaved = Boolean(saved && Object.keys(saved.options).length);
  const once = scopeKey && target ? readActionChoice(scopeKey) : value;
  const explicit = Object.keys(once).length > 0;
  const open = !!editing && !disabled;
  const model = data && !data.enabled ? t("selectionPaused")
    : value.model ? models.find(item => item.id === value.model)?.label : resolved?.model?.label;
  const entry = model ? t("actionEntry", { label, model }) : t("actionEntryEmpty", { label });
  const dialog = useModelDialog(open, () => { if (!saving) setEditing(undefined); });
  async function apply(selection: AiSelection) {
    if (disabled || saving || !editing) return;
    if (!editing.remember || !target || !data) {
      onChange(selection);
      setEditing(undefined);
      return;
    }
    setSaving(true);
    setSaveError(false);
    try {
      await saveActionChoice(kind, target, selection);
      onChange(inheritedSelection);
      setEditing(undefined);
    } catch {
      setSaveError(true);
    } finally { setSaving(false); }
  }
  const defaults = resolved && hasSaved && saved && !editing?.remember ? { ...resolved, config: { ...resolved.config, ...saved.options },
    model: models.find(item => item.id === saved.options.model) ?? resolved.model } : resolved;
  return <>
    <button type="button" className="xj-ai-picker" data-custom={explicit || undefined}
      disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? title + "-dialog" : undefined}
      aria-label={entry} title={entry}
      onClick={() => { setSaveError(false); setEditing({ patch: explicit ? once : saved?.options ?? value, remember: hasSaved && !explicit }); void load(); }}>
      <SlidersHorizontal size={14} aria-hidden="true" /><span>{model || t("chooseModel")}</span>
      {(explicit || hasSaved) && <small>{t(explicit ? "thisRun" : "thisObject")}</small>}<ChevronDown size={13} aria-hidden="true" />
    </button>
    {open && createPortal(<dialog ref={dialog} id={title + "-dialog"} className="xj-ai-picker-dialog" aria-labelledby={title} aria-describedby={title + "-scope"}>
      <div className="xj-ai-picker-surface">
        <header><h2 id={title}>{t("actionTitle", { label })}</h2>
          <button type="button" className="xj-ai-close" aria-label={t("close")} disabled={saving} onClick={() => setEditing(undefined)}><X size={18} aria-hidden="true" /></button>
        </header>
        {target ? <fieldset id={title + "-scope"} className="xj-ai-scope flex flex-wrap gap-x-4 gap-y-2" disabled={saving}>
          <legend className="sr-only">{t("rememberScope")}</legend>
          {[false, true].map(remember => <label key={String(remember)} className="inline-flex items-center gap-1.5">
            <input type="radio" name={title + "-scope"} checked={editing.remember === remember}
              onChange={() => setEditing({ patch: editing.patch, remember })}/>
            {t(remember ? "rememberAction" : "thisRun")}</label>)}
        </fieldset> : <p id={title + "-scope"} className="xj-ai-scope">{t("actionScope", { label })}</p>}
        {error ? <div role="status" className="xj-ai-unavailable"><p>{t(error, { defaultValue: t("readFailed") })}</p>
          <button type="button" onClick={() => void load()}>{t("retry")}</button></div>
          : !data ? <p role="status">{t("loading")}</p>
          : !data.enabled || !resolved || !defaults ? <p role="status" className="xj-ai-unavailable">{t("actionDisabled")}</p>
          : <>
            <p className="xj-ai-inheritance">{t("defaultForAction", { source: t(!editing.remember && saved?.options.model ? "thisObject" : sourceKey(resolved.sources.model)), model: defaults.model?.label || t("unavailable") })}</p>
            <AiModelFields task={kind} resolved={defaults} models={models} patch={editing.patch} action disabled={saving} onChange={patch => setEditing({ ...editing, patch })} />
          </>}
        {saveError && <p role="alert" className="xj-ai-unavailable">{t("saveChoiceFailed")}</p>}
        <footer>
          <button type="button" className="xj-ai-inherit" disabled={saving || !(editing.remember ? hasSaved : explicit) && !Object.keys(editing.patch).length} onClick={() => void apply(inheritedSelection)}>
            <RotateCcw size={14} aria-hidden="true" />{t("useDefault")}</button>
          <button type="button" className="xj-ai-apply" disabled={saving || !data?.enabled || !defaults || !compatibleSelection(kind, defaults, editing.patch, models)}
            onClick={() => void apply(editing.patch)}>{t(editing.remember ? "saveChoice" : "useForAction")}</button>
        </footer>
      </div>
    </dialog>, document.body)}
  </>;
}
