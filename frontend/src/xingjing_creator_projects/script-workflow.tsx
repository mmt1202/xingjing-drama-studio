import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, CheckCircle2, RefreshCw } from "lucide-react";
import { AuthSessionError } from "@/utils/auth";
import { useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import type { AiSelection } from "@/xingjing_ai/overrides";
import { CreatorApiError } from "./api";
import { CreatorPage } from "./shared";
import { useStudioText } from "./script-studio-i18n";
import type { EpisodesApi } from "./episodes-api";
import { useOptionalProjectFlow, useProjectNavigationBlocker } from "./ProjectFlowShell";
import { useScriptTranslation } from "./script-i18n";
import { useLibraryTranslation } from "./script-library-i18n";
import type { ContentAiReadiness, CreatorProjectsPort, ScriptActionResult, ScriptAiKind, ScriptDocument, ScriptVersion, SessionContext } from "./types";
import { useScriptExperienceTranslation } from "./script-experience-i18n";
import { AI_CHARACTER_LIMIT } from "./source-input";

export interface ScriptPageProps { api: CreatorProjectsPort; episodesApi?: EpisodesApi; episodeNumber?: number; projectId: string; selectedScriptId?: string; selectedDirectorCandidateId?: string; showDirectorTools?: boolean; onNavigate?: (target: string) => void }
export const scriptSteps = [
  ["script-import", "import"], ["source", "source"], ["script-checkup", "checkup"], ["script-lab", "lab"], ["rewrite", "rewrite"], ["versions", "versions"], ["ai-director", "director"], ["director-assets", "assets"], ["source-mapping", "mapping"],
] as const;
export type ScriptStep = typeof scriptSteps[number][0];
export const scriptPanel = "rounded-[14px] border border-white/10 bg-[var(--xj-surface,#11141d)] p-5";
export const scriptButton = "inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-white/15 px-4 py-2 text-sm text-slate-200 hover:border-violet-300/50 focus-visible:outline-2 focus-visible:outline-violet-300 disabled:cursor-not-allowed disabled:opacity-40";
export const scriptPrimary = scriptButton + " xj-shell-button--primary text-white";
export const scriptField = "mt-2 w-full min-w-0 rounded-xl border border-white/15 bg-[var(--xj-bg-elevated,#0c1018)] px-3 py-2.5 text-sm text-slate-100 outline-none focus-visible:border-violet-300 disabled:opacity-50";
export const aiCharacterLimit = (script: ScriptDocument) => Number.isSafeInteger(script.aiInputLimitCharacters) && (script.aiInputLimitCharacters ?? 0) > 0 ? script.aiInputLimitCharacters! : AI_CHARACTER_LIMIT;
export const characterCount = (text: string) => Array.from(text).length;
export const currentVersion = (script: ScriptDocument): ScriptVersion | undefined => script.versions.at(-1);
export const contentOf = (script: ScriptDocument) => currentVersion(script)?.sourceContent ?? script.sourceDocument.content;
export function completeScript(value: unknown): value is ScriptDocument {
  if (!value || typeof value !== "object") return false;
  const script = value as Partial<ScriptDocument>;
  return typeof script.id === "string" && typeof script.projectId === "string" && typeof script.title === "string" && Number.isSafeInteger(script.revision)
    && Array.isArray(script.versions) && script.versions.every((version) => typeof version.number === "number" && typeof version.sourceContent === "string" && Array.isArray(version.validationErrors))
    && typeof script.sourceDocument?.content === "string" && Boolean(script.directorProfile);
}
export function generationReceipt(result: ScriptActionResult, source: ScriptDocument) {
  const candidate = "candidateReady" in result && result.candidateReady;
  const document = "script" in result ? result.script : result;
  if (completeScript(document) && document.id === source.id && document.projectId === source.projectId) {
    return { document, candidate };
  }
}
export function scriptAiTarget(scriptId: string, episode?: number, paragraph?: string) {
  return JSON.stringify([scriptId, episode ?? null, paragraph ?? null]);
}
export function scriptTarget(step: string, scriptId?: string) { return step + (scriptId ? "?" + new URLSearchParams({ scriptId }).toString() : ""); }
export function useScriptGuard(blocked: boolean) {
  useProjectNavigationBlocker(blocked);
  useEffect(() => {
    if (!blocked) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [blocked]);
}
export function useScriptMutation() {
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<{ scope: string; reason: unknown }>();
  const [saved, setSaved] = useState<string>();
  const latch = useRef(false), mounted = useRef(false);
  const original = useRef<(() => Promise<void>) | undefined>(undefined);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const run = async <T,>(scope: string, operation: () => Promise<T>, accept: (value: T) => void) => {
    if (latch.current) return;
    latch.current = true; setPending(scope); setError(undefined); setSaved(undefined);
    original.current = () => run(scope, operation, accept);
    try { const result = await operation(); if (mounted.current) { accept(result); setSaved(scope); original.current = undefined; } }
    catch (reason) { if (mounted.current) setError({ scope, reason }); }
    finally { latch.current = false; if (mounted.current) setPending(undefined); }
  };
  const terminalFailure = error?.reason instanceof CreatorApiError && ["CONTENT_AI_MODEL_FAILED", "CONTENT_AI_CONFIGURATION_UNAVAILABLE"].includes(error.reason.code);
  const uncertain = Boolean(error && !terminalFailure && (!(error.reason instanceof CreatorApiError) || error.reason.status >= 500 || error.reason.code === "CONTENT_AI_REQUEST_IN_PROGRESS"));
  return { pending, error, saved, uncertain, run, retry: () => original.current?.(), clear: () => { if (!latch.current) { setError(undefined); setSaved(undefined); original.current = undefined; } } };
}
export function ScriptError({ error, retry, reload }: { error: unknown; retry?: () => void; reload?: () => void }) {
  const { t } = useScriptTranslation();
  const { t: experience } = useScriptExperienceTranslation();
  const problem = error instanceof CreatorApiError ? error : undefined;
  const code = problem?.code;
  const key = code === "VERSION_CONFLICT" ? "conflict" : code === "SCRIPT_FROZEN" ? "frozenError" : code === "SCRIPT_NOT_FROZEN" ? "notFrozenError" : code === "CONTENT_AI_REQUEST_IN_PROGRESS" ? "inProgress"
    : code === "SCRIPT_VALIDATION_FAILED" ? "validationError" : code === "CONTENT_AI_INPUT_TOO_LARGE" ? problem?.details?.inputScope === "instruction" ? "instructionTooLarge" : "tooLarge" : problem?.status === 403 ? "forbidden" : problem?.status === 503 ? "unavailable" : "failed";
  const message = code === "CONTENT_AI_MODEL_FAILED" ? experience("modelFailed") : code === "CONTENT_AI_CONFIGURATION_UNAVAILABLE" ? experience("configurationFailed") : t(key, { limit: problem?.details?.maxCharacters ?? 2000 });
  const detail = error instanceof Error && !(error instanceof AuthSessionError) ? error.message.trim() : "";
  const readableDetail = detail && detail !== message && detail !== code && !/^[A-Z][A-Z0-9_]+$/.test(detail);
  return <div role="alert" className="rounded-xl border border-amber-400/30 bg-amber-400/[.04] p-4 text-sm leading-6 text-amber-100"><p>{error instanceof AuthSessionError ? error.message : message}</p>{readableDetail && <p className="mt-1 text-sm text-slate-300">{detail}</p>}{code || problem?.requestId ? <details className="mt-2 text-xs text-slate-500"><summary className="cursor-pointer">{experience("technicalDetails")}</summary>{code && <p>{t("diagnostic", { code })}</p>}{problem?.requestId && <p>{t("requestId", { id: problem.requestId })}</p>}</details> : null}<div className="mt-3 flex flex-wrap gap-2">{retry ? <button type="button" className={scriptButton} onClick={retry}>{t("retry")}</button> : null}{reload ? <button type="button" className={scriptButton} onClick={reload}>{t(code === "VERSION_CONFLICT" ? "conflictRead" : "refresh")}</button> : null}</div></div>;
}
export function MutationFeedback({ mutation, reload, allowRetry = true, showSaved = true }: { mutation: ReturnType<typeof useScriptMutation>; reload: () => void; allowRetry?: boolean; showSaved?: boolean }) {
  const { t } = useScriptTranslation();
  const [confirm, setConfirm] = useState(false);
  const conflict = mutation.error?.reason instanceof CreatorApiError && mutation.error.reason.code === "VERSION_CONFLICT";
  return <>{mutation.error ? <ScriptError error={mutation.error.reason} retry={conflict || mutation.pending || !allowRetry ? undefined : () => void mutation.retry()} reload={mutation.pending ? undefined : reload} /> : null}{mutation.uncertain && !mutation.pending ? <div className="mt-3">{confirm ? <><p className="text-xs leading-6 text-amber-200">{t("uncertainDiscard")}</p><div className="mt-3 flex gap-2"><button type="button" className={scriptButton} onClick={() => { setConfirm(false); mutation.clear(); }}>{t("acknowledgeResult")}</button><button type="button" className={scriptButton} onClick={() => setConfirm(false)}>{t("keep")}</button></div></> : <button type="button" className={scriptButton} onClick={() => setConfirm(true)}>{t("reviewRecovery")}</button>}</div> : null}{showSaved && mutation.saved && mutation.saved !== "compare" ? <SavedNotice /> : null}</>;
}

export function TextPreview({ text, label }: { text: string; label?: string }) {
  const { t } = useScriptTranslation();
  const [expanded, setExpanded] = useState(false);
  const characters = Array.from(text), clipped = characters.length > 1600;
  return <div><p className="mb-2 text-xs text-slate-500">{label} · {t("textLength", { count: characters.length })}</p><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-white/10 bg-black/10 p-4 font-sans text-sm leading-7 text-slate-300">{expanded ? text : characters.slice(0, 1600).join("")}</pre>{clipped ? <><p className="mt-2 text-xs text-slate-500">{t("preview", { count: 1600 })}</p><button type="button" className={scriptButton + " mt-2"} onClick={() => setExpanded(!expanded)}>{t(expanded ? "collapse" : "expand")}</button></> : null}</div>;
}
export function ValidationSummary({ script }: { script: ScriptDocument }) {
  const { t } = useScriptTranslation();
  const { t: experience } = useScriptExperienceTranslation();
  const version = currentVersion(script);
  if (!version) return <p className="text-sm text-amber-200">{t("detailPending")}</p>;
  return <section className="mt-4 rounded-xl border border-white/10 p-4"><h3 className="text-sm font-medium">{t("validation")} · {t("version", { number: version.number })}</h3><p className={"mt-2 text-sm " + (version.validationErrors.length ? "text-amber-200" : "text-emerald-300")}>{t(version.validationErrors.length ? "validationIssues" : "validationPass", { count: version.validationErrors.length })}</p>{version.validationErrors.length ? <ul className="mt-3 space-y-2 text-xs text-slate-400">{version.validationErrors.map((issue, index) => <li key={index}>{issue.code === "SCENE_HEADING_REQUIRED" ? experience("missingScene") : issue.code === "SCRIPT_PREFIX_CONTENT_UNPARSED" ? experience("unstructuredText") : issue.code === "PARAGRAPH_TEXT_REQUIRED" ? experience("emptyParagraph") : issue.message || issue.code}<details className="mt-1"><summary className="cursor-pointer text-slate-500">{experience("technicalDetails")}</summary><span className="font-mono">{issue.code}{issue.field ? " · " + issue.field : ""}</span></details></li>)}</ul> : null}</section>;
}
export function AiLimitNotice({ script }: { script: ScriptDocument }) {
  const { t } = useScriptTranslation();
  const count = characterCount(contentOf(script));
  return <div className="mt-4 text-xs leading-6 text-slate-400"><p>{t("textLength", { count })}</p>{count > aiCharacterLimit(script) ? <p role="status" className="mt-2 rounded-xl border border-amber-300/20 p-3 text-amber-200">{t("aiLimit", { limit: aiCharacterLimit(script) })}</p> : null}</div>;
}
export interface ScriptFrameContext {
  script?: ScriptDocument; scripts: ScriptDocument[]; context: SessionContext; canManage: boolean; reading: boolean; canNavigate: boolean; blocked: boolean;
  navigate: (step: string, scriptId?: string) => void; reload: () => void; accept: (document: ScriptDocument) => void;
}
export function useScriptAiAction(api: CreatorProjectsPort, workspaceId: string, projectId: string, kind: ScriptAiKind, target: string, enabled = true) {
  const choice = useActionAiOptions(workspaceId, projectId, kind, target);
  const options = choice.value;
  const [attempt, recheck] = useState(0);
  const [readiness, setReadiness] = useState<{
    api: CreatorProjectsPort; projectId: string; kind: ScriptAiKind; options: AiSelection; attempt: number; value?: ContentAiReadiness; error?: unknown;
  }>();
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    const scope = { api, projectId, kind, options, attempt };
    const load = async () => {
      try {
        const value = await api.getContentAiReadiness?.(projectId, abort.signal, kind, options);
        if (!value || !["ready", "configuration_unavailable", "temporarily_unavailable"].includes(value.status) || value.ready !== (value.status === "ready") || value.checksProviderConnection !== false) throw new Error("INVALID_CONTENT_AI_READINESS");
        if (!abort.signal.aborted) setReadiness({ ...scope, value });
      } catch (error) {
        if (!abort.signal.aborted) setReadiness({ ...scope, error });
      }
    };
    void load();
    return () => abort.abort();
  }, [api, projectId, kind, options, attempt, enabled]);
  const current = enabled && readiness?.api === api && readiness.projectId === projectId && readiness.kind === kind && readiness.options === options && readiness.attempt === attempt ? readiness : undefined;
  return { ...choice, settings: { workspaceId, projectId, kind, scopeKey: choice.key, value: options, onChange: choice.setValue },
    aiReadiness: current?.value, aiReady: Boolean(current?.value?.ready), readinessChecking: enabled && !current, readinessError: current?.error,
    recheckReadiness: () => recheck(value => value + 1) };
}
export function ScriptPageFrame({ api, projectId, episodeNumber, selectedScriptId: explicitId, onNavigate, page, blocked, studio = false, children }: ScriptPageProps & { page: Exclude<ScriptStep, "script-import">; studio?: boolean; blocked: boolean; children: (value: ScriptFrameContext) => ReactNode }) {
  const { t } = useScriptTranslation();
  const { t: library } = useLibraryTranslation();
  const { t: ui } = useStudioText();
  const flow = useOptionalProjectFlow();
  const episode = flow?.data.episodes.find(item => item.episode === episodeNumber);
  const selectedScriptId = explicitId ?? episode?.scriptId ?? episode?.scriptVersionId?.split("@")[0];
  const scoped = Boolean(flow);
  const mayEdit = (context: SessionContext) => (flow?.data.permissions ?? context.permissions).includes("script.manage");
  const [result, setResult] = useState<{ api: CreatorProjectsPort; projectId: string; items: ScriptDocument[]; total: number }>();
  const [explicitDetail, setDetail] = useState<{ api: CreatorProjectsPort; document: ScriptDocument }>();
  const [selection, setSelection] = useState<{ prop: string | undefined; id: string | undefined }>({ prop: selectedScriptId, id: selectedScriptId });
  const [error, setError] = useState<unknown>();
  const [reading, setReading] = useState(true);
  const [query, setQuery] = useState(""), [locked, setLocked] = useState("all");
  const [reload, setReload] = useState(0);
  const sequence = useRef(0);
  const itemsRef = useRef<ScriptDocument[]>([]);
  const items = result?.api === api && result.projectId === projectId ? result.items : undefined;
  useEffect(() => { itemsRef.current = items ?? []; }, [items]);
  const preferred = selection.prop === selectedScriptId ? selection.id : selectedScriptId;
  const selected = preferred !== undefined ? preferred : items?.length === 1 ? items[0].id : undefined;
  const detail = explicitDetail?.api === api ? explicitDetail.document : undefined;
  const script = items?.find((item) => item.id === selected) ?? (detail?.projectId === projectId && detail.id === selected ? detail : undefined);
  useScriptGuard(blocked);
  const read = useCallback(async (append = false) => {
    const request = ++sequence.current; setReading(true); setError(undefined);
    try {
      // An episode link already names its document. Read it without downloading other episodes and their histories.
      if (preferred && api.getScript && !append && !query.trim() && locked === "all") {
        const document = await api.getScript(projectId, preferred);
        if (request !== sequence.current) return;
        if (!completeScript(document) || document.projectId !== projectId || document.id !== preferred) throw new Error(t("invalidResponse"));
        setResult({ api, projectId, items: [document], total: 1 });
        return;
      }
      if (scoped && episodeNumber && !preferred) { setResult({ api, projectId, items: [], total: 0 }); return; }
      const page = await api.listScripts(projectId, { offset: append ? itemsRef.current.length : 0, limit: 50, query: query.trim() || undefined, locked: locked === "all" ? undefined : locked === "locked" });
      if (request !== sequence.current) return;
      if (page.items.some((item) => !completeScript(item) || item.projectId !== projectId)) throw new Error(t("invalidResponse"));
      setResult((previous) => ({ api, projectId, items: append && previous?.api === api && previous.projectId === projectId ? [...new Map([...previous.items, ...page.items].map((item) => [item.id, item])).values()] : page.items, total: page.total ?? page.items.length }));
    } catch (problem) {
      if (request === sequence.current) {
        if ((problem instanceof CreatorApiError || problem instanceof AuthSessionError) && [401, 403].includes(problem.status)) {
          setResult(undefined); setDetail(undefined);
        }
        setError(problem);
      }
    }
    finally { if (request === sequence.current) setReading(false); }
  }, [api, projectId, query, locked, preferred, scoped, episodeNumber, t]);
  useEffect(() => { const timer = window.setTimeout(() => { void read(); }, 0); return () => { window.clearTimeout(timer); sequence.current += 1; }; }, [read, reload]);
  useEffect(() => {
    if (!items || !selected || items.some((item) => item.id === selected) || !api.getScript || (preferred && !query.trim() && locked === "all")) return;
    const abort = new AbortController();
    void api.getScript(projectId, selected, abort.signal).then((document) => { if (!abort.signal.aborted) { if (!completeScript(document) || document.projectId !== projectId || document.id !== selected) throw new Error(t("invalidResponse")); setDetail({ api, document }); } }).catch((problem: unknown) => { if (!abort.signal.aborted) setError(problem); });
    return () => abort.abort();
  }, [api, projectId, selected, preferred, query, locked, items, reload, t]);
  const navigate = (step: string, id = script?.id) => { if (!blocked) onNavigate?.(scriptTarget(step, id)); };
  const accept = (document: ScriptDocument) => {
    if (!completeScript(document) || document.projectId !== projectId) { setReload((value) => value + 1); return; }
    sequence.current += 1; setReading(false); setError(undefined); setDetail({ api, document }); setSelection({ prop: selectedScriptId, id: document.id });
    setResult((previous) => ({ api, projectId, items: previous?.api === api && previous.projectId === projectId ? [document, ...previous.items.filter((item) => item.id !== document.id)] : [document], total: previous?.api === api && previous.projectId === projectId ? previous.total + (previous.items.some((item) => item.id === document.id) ? 0 : 1) : 1 }));
  };
  return <CreatorPage api={api} permission="script.view" title={studio ? ui("title") : t(scriptSteps.find(([step]) => step === page)![1])}>{(context) => <div className="space-y-5">
    {!scoped && <nav aria-label={t("workflow")} className="flex flex-wrap gap-2">{scriptSteps.map(([step, key]) => <button type="button" key={step} className={scriptButton + (step === page ? " border-violet-300/50 bg-violet-400/10 text-violet-100" : "")} aria-current={step === page ? "step" : undefined} disabled={blocked || !onNavigate} onClick={() => navigate(step)}>{step === "script-import" ? library("library") : t(key)}</button>)}</nav>}
    {blocked && !studio ? <p role="status" className="text-xs leading-6 text-amber-200">{t("unsaved")}</p> : null}
    {(!scoped || (!selectedScriptId && !episodeNumber)) && <div className="flex flex-wrap items-end gap-3"><label className="min-w-56 flex-1 text-xs text-slate-400">{t("choose")}<select className={scriptField} value={selected ?? ""} disabled={blocked || reading} onChange={(event) => { const id = event.target.value || undefined; setSelection({ prop: selectedScriptId, id }); setDetail(undefined); if (id) navigate(page, id); }}><option value="">{t("choosePlaceholder")}</option>{selected && !items?.some((item) => item.id === selected) ? <option value={selected}>{script?.title ?? t("loading")}</option> : null}{items?.map((item) => <option key={item.id} value={item.id}>{item.title} · v{currentVersion(item)?.number ?? "—"}</option>)}</select></label><button type="button" className={scriptButton} disabled={blocked || reading} onClick={() => setReload((value) => value + 1)}><RefreshCw size={15} aria-hidden="true" />{t("refresh")}</button></div>}
    {scoped && !studio && script ? <button type="button" className={scriptButton} disabled={blocked} onClick={() => navigate("source")}>{ui("returnEditor")}</button> : null}
    {script && !studio ? <section className={scriptPanel}><p className="text-xs text-slate-500">{t("current")}</p><h2 className="mt-2 break-words text-lg font-semibold">{script.title}</h2><p className="mt-2 text-xs text-slate-400">{t("textLength", { count: characterCount(contentOf(script)) })}</p><div className="mt-3 flex flex-wrap gap-3 text-xs text-slate-400"><span>{t("version", { number: currentVersion(script)?.number ?? "—" })}</span><span>{t("revision", { number: script.revision })}</span><span className={script.lockedVersionNumber ? "text-violet-200" : "text-amber-200"}>{script.lockedVersionNumber ? t("frozenVersion", { number: script.lockedVersionNumber }) : t("notFrozen")}</span></div></section> : null}
    {!mayEdit(context) ? <p role="status" className="text-sm text-slate-400">{ui("readonly")}</p> : null}
    {error ? <ScriptError error={error} reload={() => { void read(); }} /> : null}
    {!items && !error ? <p role="status" className="py-8 text-slate-400">{t("loading")}</p> : null}
    {!script && items ? <section className={scriptPanel}><p role="status" className="text-sm text-amber-100">{t(preferred !== undefined ? "unavailableSelection" : !items.length ? "noScripts" : "chooseHint")}</p><button type="button" className={scriptButton + " mt-4"} disabled={blocked || !onNavigate} onClick={() => navigate("script-import")}>{scoped ? ui("directory") : t("openImport")}</button></section> : null}
    {script ? children({ script, scripts: items ?? [], context, canManage: mayEdit(context) && !error && !reading, reading, canNavigate: Boolean(onNavigate), blocked, navigate, accept, reload: () => { void read(); } }) : null}
    {!scoped && <details className="text-xs text-slate-500"><summary className="cursor-pointer">{t("search")}</summary><div className="mt-3 flex flex-wrap gap-3"><label className="flex-1">{t("search")}<input className={scriptField} value={query} placeholder={t("searchHint")} disabled={blocked} onChange={(event) => setQuery(event.target.value)} /></label><label>{t("lockFilter")}<select className={scriptField} value={locked} disabled={blocked} onChange={(event) => setLocked(event.target.value)}><option value="all">{t("all")}</option><option value="editable">{t("editable")}</option><option value="locked">{t("frozen")}</option></select></label></div></details>}
    {!scoped && items && items.length < (result?.total ?? 0) ? <button type="button" className={scriptButton} disabled={blocked || reading} onClick={() => void read(true)}>{t(reading ? "loading" : "loadMore")}</button> : null}
  </div>}</CreatorPage>;
}
export function NextStep({ frame, step, label, scriptId }: { frame: ScriptFrameContext; step: string; label: string; scriptId?: string }) {
  const { t } = useScriptTranslation();
  return <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-white/10 pt-4"><span className="text-xs text-slate-500">{t("next")}</span><button type="button" className={scriptButton} disabled={!frame.canNavigate || frame.blocked} onClick={() => frame.navigate(step, scriptId)}>{t(label)}<ArrowRight size={15} aria-hidden="true" /></button></div>;
}
export function SavedNotice() { const { t } = useScriptTranslation(); return <p role="status" className="mt-4 flex items-center gap-2 text-sm text-emerald-300"><CheckCircle2 size={15} aria-hidden="true" />{t("updated")}</p>; }
