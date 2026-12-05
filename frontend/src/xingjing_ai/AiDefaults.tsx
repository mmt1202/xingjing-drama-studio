import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, Settings2, SlidersHorizontal, X } from "lucide-react";
import { AiModelFields, compatibleSelection, sourceKey } from "./AiModelFields";
import type { AiSettings } from "./api";
import { useAiTranslation } from "./i18n";
import type { AiOptions } from "./overrides";
import { useAiSettings } from "./use-ai-settings";
import { useModelDialog } from "./use-model-dialog";
import "./ai.css";

const groups = {
  planning: ["script", "rewrite", "episode_plan", "director"],
  production: ["asset_description", "storyboard"],
  helpers: ["overview", "passage", "style", "assistant"],
  media: ["image", "video", "audio", "subtitles"],
} as const;
type Group = keyof typeof groups;
const categories = Object.keys(groups) as Group[];

interface DefaultsProps {
  workspaceId: string;
  projectId?: string;
  canManage: boolean;
  onDirty?: (dirty: boolean) => void;
}

type Draft = { version: number; patch: Partial<AiOptions> };

export function AiDefaultsCard(props: DefaultsProps) {
  const { t } = useAiTranslation();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const title = useId();
  return <section className="xj-ai-summary" aria-labelledby={title} id={props.projectId ? undefined : "settings-ai"}>
    <div><h2 id={title}><SlidersHorizontal size={18} aria-hidden="true" />{t(props.projectId ? "projectDefaults" : "workspaceDefaults")}</h2>
      <p>{t(props.projectId ? "projectDefaultsHelp" : "workspaceDefaultsHelp")}</p></div>
    <button ref={button} type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}><Settings2 size={15} aria-hidden="true" />{t("manageDefaults")}</button>
    {open && <AiDefaultsDialog {...props} onClose={() => { setOpen(false); button.current?.focus({ preventScroll: true }); }} />}
  </section>;
}

export function AiDefaultsDialog({ workspaceId, projectId, canManage, onDirty, onClose }: DefaultsProps & { onClose: () => void }) {
  const { t } = useAiTranslation();
  const { data, models, error, request, path, load, setData } = useAiSettings(workspaceId, projectId);
  const [group, setGroup] = useState<Group>("planning");
  const [task, setTask] = useState<string>(groups.planning[0]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [confirmClose, setConfirmClose] = useState(false);
  const dialog = useModelDialog(true, close);
  const saving = useRef(false);
  const title = useId();
  const dirty = Object.keys(drafts).length > 0;
  useEffect(() => { onDirty?.(dirty || busy); }, [onDirty, dirty, busy]);
  useEffect(() => () => { onDirty?.(false); }, [onDirty]);
  const resolved = data?.tasks[task];
  const draft = drafts[task];
  function clearDraft(key: string) {
    setDrafts(previous => { const next = { ...previous }; delete next[key]; return next; });
  }
  function close() {
    if (saving.current) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  }
  async function reviewConflict() {
    const latest = await load();
    if (!latest) return;
    setDrafts(previous => previous[task] ? { ...previous, [task]: { ...previous[task], version: latest.version } } : previous);
    setFeedback("");
  }
  async function save(change: { tasks?: Record<string, Partial<AiOptions> | null>; enabled?: boolean }) {
    if (!data || !canManage || saving.current) return;
    saving.current = true;
    setBusy(true);
    setFeedback("");
    const version = change.tasks && draft ? draft.version : data.version;
    try {
      const saved = await request<AiSettings>(path, { version, ...change }, "PUT");
      setData(saved);
      setDrafts(previous => {
        const next = { ...previous };
        if (change.tasks) delete next[task];
        for (const [key, item] of Object.entries(next)) {
          if (item.version === version) next[key] = { ...item, version: saved.version };
        }
        return next;
      });
      setFeedback("saved");
    } catch (e) {
      const code = e instanceof Error ? e.message : "error";
      setFeedback(code === "AI_SETTINGS_CONFLICT" ? "conflict" : code);
    } finally { saving.current = false; setBusy(false); }
  }
  const modelFor = (kind: string) => models.find(model => model.id === drafts[kind]?.patch.model)?.label || data?.tasks[kind]?.model?.label || t("unavailable");
  return createPortal(<dialog className="xj-ai-dialog xj-ai-defaults" ref={dialog} aria-labelledby={title}>
    <div className="xj-ai-defaults-body">
      <header className="xj-ai-defaults-heading"><div><h2 id={title}>{t(projectId ? "projectDefaults" : "workspaceDefaults")}</h2>
        <p>{t(projectId ? "projectDefaultsHelp" : "workspaceDefaultsHelp")}</p></div>
        <button type="button" className="xj-ai-close" onClick={close} disabled={busy} aria-label={t("close")}><X size={19} aria-hidden="true" /></button></header>
      {confirmClose && dirty && <div className="xj-ai-confirm"><p role="status">{t("unsaved")}</p>
        <button type="button" onClick={() => setConfirmClose(false)}>{t("continueEditing")}</button>
        <button type="button" disabled={busy} onClick={onClose}>{t("discardAll")}</button></div>}
      {!data ? <div className="xj-ai-defaults-empty"><p role="status">{error ? t(error, { defaultValue: t("readFailed") }) : t("loading")}</p>
        {error && <button type="button" onClick={() => void load()}>{t("retry")}</button>}</div>
        : <div className="xj-ai-panel" aria-busy={busy}>
          <div className="xj-ai-policy">
            {!projectId && <label className="xj-ai-enabled"><input type="checkbox" checked={data.enabled} disabled={!canManage || busy}
              onChange={event => void save({ enabled: event.target.checked })} />{t("enabled")}</label>}
            {!canManage && <span className="xj-ai-badge">{t("readonly")}</span>}
            {!data.enabled && <p className="xj-ai-warning">{t("disabledHint")}</p>}
          </div>
          <div className="xj-ai-tabs xj-ai-categories" role="group" aria-label={t("modelGroups")}>
            {categories.map(category => <button key={category} type="button" aria-pressed={group === category}
              onClick={() => { setGroup(category); setTask(groups[category][0]); setFeedback(""); }}>{t(category)}</button>)}
          </div>
          <div className="xj-ai-defaults-layout">
            <div className="xj-ai-defaults-steps" role="group" aria-label={t("stepList")}>
              {groups[group].map(kind => <button type="button" key={kind} aria-pressed={task === kind} onClick={() => { setTask(kind); setFeedback(""); }}>
                <span><strong>{t(kind)}</strong><small>{modelFor(kind)}{drafts[kind] && " · " + t("unsaved")}</small></span><ChevronRight size={15} aria-hidden="true" /></button>)}
            </div>
            <section className="xj-ai-defaults-editor" aria-label={t(task)}>
              <h3>{t(task)}</h3>
              {!resolved || ["audio", "subtitles"].includes(task) ? <p className="xj-ai-help">{t("unavailable")}</p> : <>
                <p className="xj-ai-help">{t("defaultForAction", { model: resolved.model?.label ?? t("unavailable"), source: t(sourceKey(resolved.sources.model)) })}</p>
                <AiModelFields task={task} resolved={resolved} models={models} patch={draft?.patch ?? {}} disabled={!canManage || busy} draftSource={projectId ? "project" : "workspace"}
                  onChange={patch => { setDrafts(previous => ({ ...previous, [task]: { version: previous[task]?.version ?? data.version, patch } })); setFeedback(""); }} />
                <div className="xj-ai-actions">
                  <button type="button" className="xj-ai-apply" disabled={!canManage || busy || !draft || !compatibleSelection(task, resolved, draft.patch, models)}
                    onClick={() => void save({ tasks: { [task]: { ...data.overrides[task], ...draft?.patch } } })}><Check size={14} aria-hidden="true" />{t("save")}</button>
                  {draft && <button type="button" disabled={busy} onClick={() => clearDraft(task)}>{t("discard")}</button>}
                  <button type="button" disabled={!canManage || busy || !data.overrides[task]} onClick={() => void save({ tasks: { [task]: null } })}>{t("reset")}</button>
                </div>
              </>}
              {feedback && <p role="status" className="xj-ai-feedback">{t(feedback, { defaultValue: t("error") })}
                {feedback === "conflict" && <button type="button" onClick={() => void reviewConflict()}>{t("retry")}</button>}</p>}
            </section>
          </div>
        </div>}
    </div>
  </dialog>, document.body);
}
