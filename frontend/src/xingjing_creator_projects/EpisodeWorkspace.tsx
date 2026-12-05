import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, GripVertical, Plus, RefreshCw } from "lucide-react";
import { CreatorApiError } from "./api";
import { CreatorPage } from "./shared";
import type { CreatorProjectsPort } from "./types";
import { episodeDraft, plannedEpisode, type Episode, type EpisodeCosts, type EpisodesApi, type EpisodesSnapshot, type ProductionCatalog } from "./episodes-api";
import { useEpisodesTranslation } from "./episodes-i18n";
import { EPISODE_PAGE_SIZE, EpisodePagination, useEpisodeListPage } from "./EpisodePagination";
import { EpisodeDetails, episodeButton as button, episodeInput as input } from "./EpisodeDetails";
import { useEpisodeProductionTranslation } from "./episode-production-i18n";
import { EpisodeProductionPanel } from "./EpisodeProductionPanel";
import { EpisodeBatchActions } from "./EpisodeBatchActions";
import { useEpisodeWorkflowTranslation } from "./episode-workflow-i18n";
import { SourcePlanPanel } from "@/xingjing_source_planning/SourcePlanPanel";
import { useEpisodeHandoffTranslation } from "./episode-handoff-i18n";
import { useBudgetTranslation } from "@/xingjing_budget/i18n";
import { useOptionalProjectFlow, useProjectNavigationBlocker } from "./ProjectFlowShell";

interface Props { api: EpisodesApi; creatorApi: CreatorProjectsPort; projectId: string; initialEpisodeId?: number; selectedScriptId?: string; onCommitted?: () => void; mode: "editor" | "library"; onNavigate: (target: string) => void }
export function EpisodeWorkspace(props: Props) {
  const { t } = useEpisodesTranslation();
  return <CreatorPage api={props.creatorApi} permission="project.view" title={t(props.mode)}>{(context) => <Workspace key={`${context.workspace.id}:${props.projectId}:${props.mode}`} {...props} workspaceId={context.workspace.id} actorId={context.user.id} storagePrefix={`episodes:${context.user.id}:${context.workspace.id}:${props.projectId}`} canManage={context.permissions.includes("project.manage")} />}</CreatorPage>;
}

const budgetProblem = (error: unknown) => error instanceof CreatorApiError && /^(BUDGET_|PROJECT_BUDGET_|EPISODE_BUDGET_)/.test(error.code);
const signature = (items: Episode[]) => JSON.stringify(items.map(episodeDraft));
function validItems(items: Episode[], sources: EpisodesSnapshot["sources"], original: Episode[] = []) {
  return items.every((item) => item.title.trim() && Number.isInteger(item.targetDuration) && item.targetDuration >= 1 && item.targetDuration <= 3600
    && (item.budgetMinor === null || Number.isSafeInteger(item.budgetMinor) && item.budgetMinor >= 0 && item.budgetMinor <= 1_000_000_000)
    && (!item.sourceRange || Number.isInteger(item.sourceRange.start) && Number.isInteger(item.sourceRange.end) && item.sourceRange.start >= 0 && item.sourceRange.end > item.sourceRange.start && (sources.some((doc) => doc.path === item.sourceRange?.source_file) ? item.sourceRange.end <= (sources.find((doc) => doc.path === item.sourceRange?.source_file)?.length ?? -1) : JSON.stringify(original.find((entry) => entry.episode === item.episode)?.sourceRange) === JSON.stringify(item.sourceRange))));
}
function totals(values: Record<string, Record<string, number>> | undefined) {
  const amounts: Record<string, number> = {};
  for (const breakdown of Object.values(values ?? {})) for (const [currency, value] of Object.entries(breakdown)) amounts[currency] = (amounts[currency] ?? 0) + value;
  return Object.entries(amounts).map(([currency, value]) => `${currency} ${value.toFixed(2)}`).join(" · ");
}

function Workspace({ api, projectId, initialEpisodeId, selectedScriptId, onCommitted, mode, onNavigate, canManage, storagePrefix, workspaceId, actorId }: Props & { canManage: boolean; storagePrefix: string; workspaceId: string; actorId: string }) {
  const { t } = useEpisodesTranslation();
  const { t: handoff } = useEpisodeHandoffTranslation();
  const { t: budgetText } = useBudgetTranslation();
  const { t: workflow } = useEpisodeWorkflowTranslation();
  const projectFlow = useOptionalProjectFlow();
  const [activatePlans, setActivatePlans] = useState(false);
  const [data, setData] = useState<EpisodesSnapshot>();
  const [draft, setDraft] = useState<Episode[]>([]);
  const routeSelection = JSON.stringify([initialEpisodeId, selectedScriptId]);
  const [localSelection, setLocalSelection] = useState<{ route: string; number: number }>();
  const active = localSelection?.route === routeSelection ? localSelection.number : initialEpisodeId ?? (selectedScriptId ? draft.find(item => item.workingScript?.scriptId === selectedScriptId)?.episode : undefined);
  const [selected, setSelected] = useState<number[]>([]);
  const [dirty, setDirty] = useState(false);
  const [workspaceBusy, setBusy] = useState(true);
  const { t: productionText } = useEpisodeProductionTranslation();
  const [catalogRead, setCatalogRead] = useState<{ revision: string; attempt: number; catalog?: ProductionCatalog; failed?: boolean }>();
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const latestRead = catalogRead?.revision === data?.revision && catalogRead?.attempt === catalogAttempt ? catalogRead : undefined;
  const productionCatalog = latestRead?.catalog;
  const [productionBusy, setProductionBusy] = useState(false);
  const [planningBusy, setPlanningBusy] = useState(false);
  const [planningBlocked, setPlanningBlocked] = useState(false);
  const busy = workspaceBusy || productionBusy || planningBusy;
  const [error, setError] = useState<Error>();
  const [search, setSearch] = useState(() => sessionStorage.getItem(`${storagePrefix}:search`) ?? "");
  const [status, setStatus] = useState(() => sessionStorage.getItem(`${storagePrefix}:status`) ?? "");
  const source = selectedScriptId ? data?.sources.find(item => item.scriptId === selectedScriptId)?.path ?? "" : "";
  useProjectNavigationBlocker(dirty || busy || Boolean(planningBlocked));
  const [checking, setChecking] = useState(false);
  const [costs, setCosts] = useState<EpisodeCosts>();
  const [costError, setCostError] = useState(false);
  const [costBusy, setCostBusy] = useState(false);
  const draftRef = useRef(draft);
  const mounted = useRef(false);
  const saving = useRef(false);
  const dragging = useRef<number | undefined>(undefined);
  const tableStart = useRef<HTMLTableElement>(null);
  const guide = useRef<HTMLDivElement>(null);
  const shouldFocusGuide = useRef(false);
  const lastGuidedEpisode = useRef<number | undefined>(undefined);
  const readSequence = useRef(0);
  const readSource = useCallback((sourceId: string, signal: AbortSignal) => api.source(projectId, sourceId, signal), [api, projectId]);

  const load = useCallback(async () => {
    const sequence = ++readSequence.current;
    await Promise.resolve();
    if (!mounted.current || sequence !== readSequence.current) return;
    setBusy(true);
    try {
      const result = await api.list(projectId);
      if (!mounted.current || sequence !== readSequence.current) return;
      setError(undefined); setData(result); setDraft(result.items); draftRef.current = result.items; setDirty(false); setActivatePlans(false);
      setSelected(previous => previous.filter(number => result.items.some(item => item.episode === number)));
      setChecking(false); setActivatePlans(false);
    } catch (reason) { if (mounted.current && sequence === readSequence.current) setError(reason as Error); }
    finally { if (mounted.current && sequence === readSequence.current) setBusy(false); }
  }, [api, projectId]);
  useEffect(() => { mounted.current = true; const timer = window.setTimeout(() => void load(), 0); return () => { mounted.current = false; window.clearTimeout(timer); readSequence.current += 1; }; }, [load]);
  const revision = data?.revision;
  useEffect(() => {
    if (!revision) return;
    let reading = true;
    void api.production(projectId).then(catalog => {
      if (reading) setCatalogRead({ revision, attempt: catalogAttempt, catalog });
    }).catch(() => { if (reading) setCatalogRead({ revision, attempt: catalogAttempt, failed: true }); });
    return () => { reading = false; };
  }, [api, projectId, revision, catalogAttempt]);
  function refreshProduction() {
    if (!dirty && !saving.current) void load();
    setCatalogAttempt(attempt => attempt + 1);
  }
  useEffect(() => {
    if (!dirty && !busy && !planningBlocked) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty, busy, planningBlocked]);

  const canManageBudget = data?.permissions?.canManageBudget === true;
  const budgetDirty = canManageBudget && (activatePlans || draft.some((item) => item.budgetMinor !== (data?.items.find((old) => old.episode === item.episode)?.budgetMinor ?? null)));
  const plannedBudgets = data?.items.some((item) => item.budgetMinor !== null && item.budgetConfirmed === false);
  const save = useCallback(async () => {
    if (!data || saving.current || !canManage || !validItems(draftRef.current, data.sources, data.items)) return;
    saving.current = true; setBusy(true); setError(undefined);
    const sent = draftRef.current;
    try {
      const result = await api.save(projectId, data.revision, sent, { budgetAccess: canManageBudget, applyBudgetLimits: budgetDirty });
      if (!mounted.current) return;
      setData((current) => ({ ...current, ...result }));
      if (signature(sent) === signature(draftRef.current)) {
        setDraft(result.items); draftRef.current = result.items; setDirty(false); setActivatePlans(false);
      }
      setCosts(undefined); onCommitted?.();
    } catch (reason) { if (mounted.current) setError(reason as Error); }
    finally { saving.current = false; if (mounted.current) setBusy(false); }
  }, [api, projectId, data, canManage, canManageBudget, budgetDirty, onCommitted]);
  useEffect(() => {
    if (!dirty || busy || error || planningBlocked || budgetDirty) return;
    const timer = window.setTimeout(() => void save(), 1100);
    return () => window.clearTimeout(timer);
  }, [draft, dirty, busy, error, planningBlocked, budgetDirty, save]);

  function edit(items: Episode[]) {
    if (productionBusy || planningBlocked || planningBusy) return;
    draftRef.current = items; setDraft(items); setDirty(true); setChecking(false);
    if (!(error instanceof CreatorApiError && error.status === 409 && !budgetProblem(error))) setError(undefined);
  }
  function inspect(number: number) {
    if (busy) return;
    if (number === active) { guide.current?.focus({ preventScroll: true }); guide.current?.scrollIntoView({ block: "start" }); return; }
    shouldFocusGuide.current = true;
    if (!dirty && !planningBlocked && draft.some((item) => item.episode === number)) {
      const item = draft.find((entry) => entry.episode === number);
      const query = new URLSearchParams({ episodeId: String(number), ...(item?.workingScript ? { scriptId: item.workingScript.scriptId } : {}) });
      setLocalSelection(undefined);
      onNavigate(`${mode === "editor" ? "episode-split-editor" : "episodes"}?${query.toString()}`);
    } else setLocalSelection({ route: routeSelection, number });
  }
  function go(target: string) {
    if (dirty || busy || planningBlocked) return;
    const [path, supplied = ""] = target.split("?");
    const query = new URLSearchParams(supplied);
    const currentItem = draft.find((entry) => entry.episode === active);
    const item = !query.has("episodeId") || query.get("episodeId") === String(currentItem?.episode) ? currentItem : undefined;
    if (item && !query.has("episodeId")) query.set("episodeId", String(item.episode));
    if (item?.workingScript && !query.has("scriptId")) query.set("scriptId", item.workingScript.scriptId);
    if (item?.production?.scriptVersionId && !query.has("scriptVersionId")) query.set("scriptVersionId", item.production.scriptVersionId);
    if (item?.production?.assetSnapshotId && !query.has("assetSnapshotId")) query.set("assetSnapshotId", item.production.assetSnapshotId);
    onNavigate(`${path}${query.size ? `?${query.toString()}` : ""}`);
  }
  function acceptedWorking(snapshot: EpisodesSnapshot) {
    setData(snapshot); setDraft(snapshot.items); draftRef.current = snapshot.items; setDirty(false); onCommitted?.();
  }
  function move(from: number, to: number) {
    if (!canManage || productionBusy || planningBlocked || from === to || to < 0 || to >= draft.length) return;
    const items = [...draft]; const [item] = items.splice(from, 1); items.splice(to, 0, item); edit(items);
  }
  function add(copy = false) {
    if (!data) return;
    const number = Math.max(data.nextEpisode, ...draft.map((item) => item.episode + 1));
    const previous = draft[draft.length - 1];
    const item = plannedEpisode({ episode: number, title: t("untitled", { number }), hook: copy ? previous?.hook ?? "" : "", storyBeats: copy ? [...(previous?.storyBeats ?? [])] : [], nextEpisodeTeaser: copy ? previous?.nextEpisodeTeaser ?? "" : "", targetDuration: copy ? previous?.targetDuration ?? data.defaultDuration : data.defaultDuration, budgetMinor: copy ? previous?.budgetMinor ?? null : null, sourceRange: null });
    edit([...draft, item]); inspect(number); setSearch(""); setStatus("");
    sessionStorage.removeItem(`${storagePrefix}:search`); sessionStorage.removeItem(`${storagePrefix}:status`);
    setPage(Math.ceil((draft.length + 1) / EPISODE_PAGE_SIZE));
  }
  async function readCosts() {
    setCostBusy(true); setCostError(false);
    try { const result = await api.costs(projectId); if (mounted.current) setCosts(result); }
    catch { if (mounted.current) setCostError(true); }
    finally { if (mounted.current) setCostBusy(false); }
  }
  function downloadDraft() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ projectId, revision: data?.revision, items: draft.map(episodeDraft) }, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = `episodes-${projectId}.json`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const productionItems = productionCatalog?.revision === data?.revision ? productionCatalog?.items : undefined;
  const productionFor = (item: Episode) => productionItems?.find((entry) => entry.episode === item.episode);
  const stateFor = (item: Episode) => { const state = productionFor(item)?.state; return state && state !== "unbound" ? state : item.status; };
  const shotsFor = (item: Episode) => { const boards = productionFor(item)?.boards; return boards?.length ? boards.reduce((count, board) => count + board.shots, 0) : item.shots; };
  const filtered = draft.filter((item) => (!status || stateFor(item) === status) && `${item.episode} ${item.title} ${item.hook}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  const entryIndex = filtered.findIndex(item => initialEpisodeId !== undefined
    ? item.episode === initialEpisodeId : selectedScriptId !== undefined && item.workingScript?.scriptId === selectedScriptId);
  const episodePage = useEpisodeListPage(filtered, EPISODE_PAGE_SIZE, `${storagePrefix}:${mode}:page:${initialEpisodeId ?? selectedScriptId ?? ""}`, Math.floor(Math.max(0, entryIndex) / EPISODE_PAGE_SIZE) + 1);
  const { items: visible, setPage } = episodePage;
  const current = draft.find((item) => item.episode === active);
  useEffect(() => {
    if (!current || !guide.current) return;
    const enteredEpisode = mode === "library" && current.episode === initialEpisodeId && current.episode !== lastGuidedEpisode.current;
    if (!shouldFocusGuide.current && !enteredEpisode) return;
    shouldFocusGuide.current = false;
    lastGuidedEpisode.current = current.episode;
    guide.current.focus({ preventScroll: true });
    guide.current.scrollIntoView({ block: "center" });
  }, [current, localSelection, initialEpisodeId, mode]);
  useEffect(() => {
    if (localSelection?.route !== routeSelection || dirty || busy || planningBlocked || !current || current.episode === initialEpisodeId || !data?.items.some((item) => item.episode === current.episode)) return;
    const query = new URLSearchParams({ episodeId: String(current.episode), ...(current.workingScript ? { scriptId: current.workingScript.scriptId } : {}) });
    const timer = window.setTimeout(() => {
      setLocalSelection(undefined);
      onNavigate(`${mode === "editor" ? "episode-split-editor" : "episodes"}?${query.toString()}`);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [localSelection, routeSelection, dirty, busy, planningBlocked, current, initialEpisodeId, data, onNavigate, mode]);
  const canAdd = canManage && !planningBlocked && !busy && draft.length < 500 && !(data?.contentMode === "ad" && draft.length > 0);
  const visibleCatalog = productionItems ? productionCatalog : undefined;
  const frozenIds = new Set(visibleCatalog?.scripts.map(script => script.id));
  const episodeIds = new Set(draft.map(item => String(item.episode)));
  const summary = [
    ["total", draft.length],
    ["finalScripts", visibleCatalog?.permissions.includes("script.view") ? draft.filter(item => Boolean(item.workingScript?.lockedVersionNumber) || frozenIds.has(item.production?.scriptVersionId ?? "")).length : null],
    ["plannedShots", visibleCatalog?.permissions.includes("shot.view") ? visibleCatalog.items.filter(item => item.boards.some(board => board.shots > 0)).length : null],
    ["rendered", visibleCatalog?.permissions.includes("final.view") ? new Set(visibleCatalog.finals.filter(film => episodeIds.has(film.episodeId)).map(film => film.episodeId)).size : null],
  ] as const;
  const invalid = data && !validItems(draft, data.sources, data.items);
  const errorCode = error instanceof CreatorApiError ? error.code : "";
  const errorMessage = errorCode.startsWith("EPISODE_") ? handoff(errorCode, { defaultValue: t(errorCode, { defaultValue: error?.message ?? t("error") }) }) : errorCode === "VERSION_CONFLICT" || errorCode === "IDEMPOTENCY_CONFLICT" ? t("conflict") : error?.message ?? t("error");
  const statusLabel = (value: string) => {
    if (value === "script_frozen") return workflow("finalScripts");
    if (value === "completed" || value === "scripted") return t(`${value}Status`);
    if (value === "in_production" || value === "draft") return t(value);
    return productionText(value);
  };
  const issuesFor = (item: Episode) => [...(item.hook.trim() ? [] : ["hook_missing"]), ...(item.issues.includes("source_restricted") ? ["source_restricted"] : [...(item.sourceRange ? [] : ["source_missing"]), ...(item.issues.includes("source_changed") ? ["source_changed"] : []), ...(item.scriptStatus === "generated" || item.production?.scriptVersionId ? [] : ["script_missing"])])];

  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-lg font-semibold">{data?.projectName}</p><p className="mt-1 text-sm text-slate-400">{workflow("overviewHelp")}</p></div><div className="flex flex-wrap items-center gap-2"><button className={button} onClick={() => go("control")}>{t("control")}</button><button className={button} onClick={() => go(mode === "editor" ? "episodes" : "episode-split-editor")}>{t(mode === "editor" ? "library" : "editor")}</button><span role="status" className={`px-2 text-xs ${error || invalid ? "text-amber-300" : dirty || busy ? "text-slate-400" : "text-emerald-300"}`}>{workspaceBusy ? t(dirty ? "saving" : "loading") : dirty ? t("unsaved") : data ? t("saved") : t("loading")}</span></div></div>
    {!canManage && <p className="text-sm text-amber-200">{t("readonly")}</p>}
    {canManageBudget && plannedBudgets ? <label className="flex items-center gap-3 rounded-xl border border-amber-400/20 p-3 text-sm text-amber-100"><input type="checkbox" checked={activatePlans} disabled={busy} onChange={(event) => { setActivatePlans(event.target.checked); setDirty(true); }} />{budgetText("activatePlans")}</label> : null}
    {budgetDirty ? <p role="status" className="text-xs text-amber-200">{budgetText("explicitSave")}</p> : null}
    {error && <div role="alert" className="rounded-xl border border-amber-700/60 bg-amber-950/30 p-4 text-sm text-amber-100"><p>{errorMessage}</p>{error instanceof CreatorApiError && <p className="mt-2 font-mono text-xs">{error.code}{error.requestId ? ` · ${error.requestId}` : ""}</p>}<div className="mt-3 flex gap-2">{data && <button className={button} onClick={downloadDraft}>{t("downloadDraft")}</button>}<button disabled={busy} className={button} onClick={() => { if (!dirty || window.confirm(t("discard"))) void load(); }}>{t("reload")}</button>{data && !(error instanceof CreatorApiError && error.status === 409 && !budgetProblem(error)) && <button className={button} disabled={busy || !!invalid} onClick={() => void save()}>{t("retry")}</button>}</div></div>}
    {!data && !error && <p className="p-8 text-center text-slate-400">{t("loading")}</p>}
    {data && <>
      <div className="grid grid-cols-2 divide-x divide-[#2A2E3A] rounded-xl border border-[#2A2E3A] bg-[#12141B] py-4 md:grid-cols-4">{summary.map(([label, value]) => <div key={label} className="px-5"><p className="text-xs text-slate-400">{workflow(label)}</p><p className="mt-1 text-2xl font-semibold tabular-nums">{value ?? "—"}</p></div>)}</div>
      {mode === "editor" && <SourcePlanPanel key={selectedScriptId ?? ""} workspaceId={workspaceId} actorId={actorId} projectId={projectId} episodes={data} initialSource={source}
        blocked={dirty || workspaceBusy || productionBusy} canManage={canManage && data.permissions?.canCreateWorkingScript === true}
        onBusy={setPlanningBusy} onBlocked={setPlanningBlocked} onRefresh={load} onNavigate={go} />}
      {initialEpisodeId !== undefined && !draft.some(item => item.episode === initialEpisodeId) && <p role="alert" className="text-sm text-amber-200">{handoff("selectedUnavailable")}</p>}
      <div ref={guide} tabIndex={-1} className="scroll-mt-4 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-violet-300">
        <EpisodeProductionPanel key={active ?? "none"} api={api} projectId={projectId} data={data} items={draft} current={current} catalog={productionCatalog}
          disabled={dirty || busy || planningBlocked} dirty={dirty} loadFailed={Boolean(latestRead?.failed)} canCreate={Boolean(canManage && data.permissions?.canCreateWorkingScript)}
          onBusy={setProductionBusy} onAccepted={acceptedWorking} onRefresh={refreshProduction} onNavigate={go}
          update={production => edit(draft.map(item => item.episode === active ? { ...item, production } : item))}
          plan={current && <EpisodeDetails readSource={readSource} canReadSources={Boolean(data.permissions?.canReadSources)} canManageBudget={canManageBudget} episode={current} sources={data.sources} disabled={!canManage || productionBusy || planningBlocked} update={patch => edit(draft.map(item => item.episode === active ? { ...item, ...patch } : item))} />} />
      </div>
      <div className="flex flex-wrap items-center gap-2"><input aria-label={t("search")} placeholder={t("search")} className={`${input} !mt-0 !w-auto min-w-60 flex-1`} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); sessionStorage.setItem(`${storagePrefix}:search`, e.target.value); }} /><select aria-label={t("all")} className={`${input} !mt-0 !w-auto`} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); sessionStorage.setItem(`${storagePrefix}:status`, e.target.value); }}><option value="">{t("all")}</option>{["draft", "scripted", "in_production", "completed", "script_frozen", "storyboard_ready", "final_ready", "pending_review", "review_blocked", "package_ready"].map((value) => <option key={value} value={value}>{statusLabel(value)}</option>)}</select><button className={button} disabled={!canAdd} onClick={() => add()}><Plus size={15} className="mr-1 inline" />{t("add")}</button><button className={button} title={t("copyHelp")} disabled={!canAdd || draft.length === 0} onClick={() => add(true)}>{t("copy")}</button><button className={button} disabled={!canManage || !dirty || busy || !!planningBlocked || !!invalid || (error instanceof CreatorApiError && error.status === 409 && !budgetProblem(error))} onClick={() => void save()}>{budgetDirty ? budgetText("saveLimits") : t("save")}</button></div>
      {invalid && <p role="status" className="text-sm text-amber-300">{t("invalid")}</p>}
        <section className="min-w-0 overflow-clip rounded-xl border border-[#2A2E3A] bg-[#12141B]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2A2E3A] p-4"><div><h2 className="font-semibold">{workflow("list")}</h2><p className="mt-1 text-xs text-slate-400">{workflow("selectHint")}</p></div><div className="flex gap-2">{selected.length > 0 && <button className={button} disabled={dirty || busy} onClick={() => setChecking(value => !value)}>{t("health")}</button>}<button className={button} disabled={costBusy || dirty} onClick={() => void readCosts()}><RefreshCw size={14} className={`mr-1 inline ${costBusy ? "animate-spin" : ""}`} />{t("refreshCosts")}</button></div></div>
          {selected.length > 0 && <EpisodeBatchActions api={api} workspaceId={workspaceId} projectId={projectId} revision={data.revision} selected={selected} items={draft} catalog={productionCatalog}
            disabled={dirty || busy || planningBlocked || !productionItems} storagePrefix={storagePrefix} defaultTarget={projectFlow?.data.project.targetPlatform ?? ""}
            onBusy={setProductionBusy} onRefresh={refreshProduction} onInspect={inspect} onClear={() => { setSelected([]); setChecking(false); }} />}
          {checking && selected.length > 0 && <section className="border-b border-white/10 p-4"><h3 className="font-semibold">{t("healthTitle")}</h3><p className="mt-2 text-xs text-slate-400">{t("healthHelp")}</p><ul className="mt-3 max-h-64 space-y-2 overflow-y-auto">{draft.filter(item => selected.includes(item.episode)).map(item => <li key={item.episode} className="flex flex-wrap gap-3 text-sm"><strong>{item.episode} · {item.title}</strong><span className={issuesFor(item).length ? "text-amber-300" : "text-emerald-300"}>{issuesFor(item).map(issue => t(issue)).join(" · ") || t("healthy")}</span></li>)}</ul></section>}
          <div className="overflow-x-auto"><table ref={tableStart} className="w-full scroll-mt-3 text-left text-sm"><thead className="border-b border-[#2A2E3A] text-xs text-slate-400"><tr><th className="p-3"><input type="checkbox" disabled={productionBusy} aria-label={t("selectAll")} checked={visible.length > 0 && visible.every((item) => selected.includes(item.episode))} onChange={(e) => setSelected(e.target.checked ? [...new Set([...selected, ...visible.map((item) => item.episode)])] : selected.filter((id) => !visible.some((item) => item.episode === id)))} /></th><th className="p-3">{t("order")}</th><th className="min-w-48 p-3">{t("title")}</th><th className="p-3">{workflow("status")}</th><th className="p-3">{t("progress")}</th><th className="min-w-36 p-3">{t("costs")}</th></tr></thead><tbody>{visible.map((item) => {
            const position = draft.findIndex((candidate) => candidate.episode === item.episode);
            const cost = costs?.episodes.find((candidate) => candidate.episode === item.episode);
            return <tr key={item.episode} className={`border-b border-[#252936] ${active === item.episode ? "bg-[#FF6B4A]/8" : "hover:bg-white/3"}`} onDragOver={(e) => { if (canManage) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); if (dragging.current !== undefined) move(draft.findIndex((entry) => entry.episode === dragging.current), position); dragging.current = undefined; }}><td className="p-3"><input type="checkbox" disabled={productionBusy} aria-label={t("select", { number: item.episode })} checked={selected.includes(item.episode)} onChange={(e) => setSelected(e.target.checked ? [...selected, item.episode] : selected.filter((number) => number !== item.episode))} /></td><td className="p-3"><div className="flex items-center gap-1"><button draggable={canManage && !planningBlocked} aria-label={t("drag")} className="cursor-grab text-slate-500" disabled={!canManage || !!planningBlocked} onDragStart={(event) => { event.dataTransfer.setData("text/plain", String(item.episode)); event.dataTransfer.effectAllowed = "move"; dragging.current = item.episode; }} onDragEnd={() => { dragging.current = undefined; }}><GripVertical size={16} /></button><span className="w-5 font-mono tabular-nums">{position + 1}</span><div className="flex flex-col"><button aria-label={`${t("up")} ${item.episode}`} disabled={!canManage || !!planningBlocked || position === 0} className="p-1 disabled:opacity-20" onClick={() => move(position, position - 1)}><ArrowUp size={12} /></button><button aria-label={`${t("down")} ${item.episode}`} disabled={!canManage || !!planningBlocked || position === draft.length - 1} className="p-1 disabled:opacity-20" onClick={() => move(position, position + 1)}><ArrowDown size={12} /></button></div></div></td><td className="p-3"><button className="text-left hover:text-[#FF9B83]" disabled={busy} aria-current={active === item.episode ? "true" : undefined} aria-label={t("inspect", { number: item.episode })} onClick={() => inspect(item.episode)}><span className="block max-w-72 truncate font-medium">{item.title}</span><span className="mt-1 block text-xs text-slate-500">{t("episode")} {item.episode} · {item.targetDuration}s · {shotsFor(item)} {t("shots")}</span></button></td><td className="whitespace-nowrap p-3 text-xs text-slate-300">{statusLabel(stateFor(item))}</td><td className="p-3 text-xs tabular-nums text-slate-400"><p>{data.generationMode === "reference_video" ? "—" : `${item.storyboards.completed}/${item.storyboards.total}`}</p><p className="mt-1">{item.videos.completed}/{item.videos.total}</p></td><td className="p-3 text-xs tabular-nums text-slate-400"><p>{totals(cost?.totals.estimate) || t("unknown")}</p><p className="mt-1">{totals(cost?.totals.actual) || t("unknown")}</p></td></tr>;
          })}</tbody></table></div>
          {!visible.length && <div className="p-10 text-center"><p>{t(draft.length ? "noMatch" : "empty")}</p>{!draft.length && <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-slate-400">{t("emptyHelp")}</p>}</div>}
          <div className="sticky bottom-0 z-10 bg-[#12141b] px-4"><EpisodePagination list={episodePage} label="episodePages" listStart={tableStart} /></div>
        </section>
      <p className="text-xs leading-6 text-slate-500">{t("estimateHelp")}{data.generationMode === "reference_video" ? ` ${t("reference")}` : ""}</p>{costError && <p role="alert" className="text-sm text-amber-300">{t("costsFailed")}</p>}
    </>}
  </div>;
}
