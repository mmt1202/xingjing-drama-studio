import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { useLocation, useSearch } from "wouter";
import { CreatorShell } from "@/xingjing_creator_home/CreatorShell";
import { NotificationCenter } from "@/xingjing_notifications/NotificationCenter";
import { createHomeApi, type HomeApi, type WorkspaceAccess } from "@/xingjing_creator_home/api";
import { readHomeReturn } from "@/xingjing_creator_home/return-state";
import { readAnalyticsReturn } from "@/xingjing_analytics/return-state";
import { readVersionReturn } from "@/xingjing_versions/return-state";
import { useAuthStore } from "@/stores/auth-store";
import { getTokenForSession } from "@/utils/auth";
import { createCreatorProjectsApi, CreatorApiError } from "./api";
import type { ProjectControl, ProjectControlApi } from "./control-api";
import { useControlTranslation } from "./control-i18n";
import { EpisodeJourneyHeader } from "./EpisodeJourneyHeader";
import { EpisodeWorkbench } from "./EpisodeWorkbench";
import { freeCanvasGate, rememberEpisode, rememberPosition, resumeTarget, stepForStage, stepTarget, type ProductionStep } from "./creator-journey";
import { useJourneyText } from "./journey-i18n";
import { productionNavigationQuery } from "./production-navigation";
import { useEpisodeWorkflowTranslation } from "./episode-workflow-i18n";
import { projectOwnerId, projectOwnerName } from "./project-owner";

export const controlButton = "inline-flex items-center justify-center gap-2 rounded-lg border border-[#2A2E3A] px-3 py-2 text-sm transition hover:border-[#FF6B4A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 disabled:cursor-not-allowed disabled:opacity-40";
const FlowContext = createContext<{ data: ProjectControl; ownerDisplayName: string; loading: boolean; refresh: () => void; go: (target: string, episode?: number | null) => void; registerGuard: (guard: () => boolean) => () => void } | null>(null);
export function useProjectNavigationBlocker(blocked: boolean) {
  const register = useContext(FlowContext)?.registerGuard;
  useEffect(() => register?.(() => !blocked), [register, blocked]);
}
export function useProjectFlow() {
  const context = useContext(FlowContext);
  if (!context) throw new Error("Project flow context is required");
  return context;
}
export function useOptionalProjectFlow() {
  return useContext(FlowContext);
}

function activeStage(slug: string) {
  if (slug === "version-history") return "versions";
  if (["control", "episodes", "episode-split-editor"].includes(slug)) return "control";
  if (["script-import", "script-lab", "source", "rewrite", "versions", "source-mapping"].includes(slug)) return "script";
  if (slug === "script-checkup") return "checkup";
  if (slug === "ai-director" || slug === "director-assets") return "director";
  if (slug.includes("asset")) return "assets";
  if (slug.startsWith("shots")) return "shots";
  if (slug === "prompts") return "shots";
  if (slug === "storyboard") return "storyboard";
  if (["generation", "tasks"].includes(slug)) return "generation";
  if (/audio|subtitle|lip-sync|bgm-sfx/.test(slug)) return "audio";
  if (/postproduction|editing|final-|timeline|watermark/.test(slug)) return "editing";
  if (slug === "collaboration") return "review";
  if (/export|release|cover|jianying|premiere|davinci/.test(slug)) return "export";
  if (/compliance|rights|provenance|aigc|authorization|risk|sensitive|likeness|ip-rights/.test(slug)) return "compliance";
  return "control";
}

export function ProjectFlowShell({ api, workspaceId, projectId, slug, itemId, children }: {
  api: ProjectControlApi; workspaceId: string; projectId: string; slug: string; itemId?: string; children: ReactNode;
}) {
  const { t } = useControlTranslation();
  const { t: journey } = useJourneyText();
  const { t: workflow } = useEpisodeWorkflowTranslation();
  const [location, navigate] = useLocation();
  const search = useSearch();
  const token = useAuthStore((state) => state.token);
  const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
  const workspaceApi = useMemo(() => createHomeApi(workspaceId, getTokenForSession(sessionEpoch)), [workspaceId, sessionEpoch]);
  const memberApi = useMemo(() => createCreatorProjectsApi({ workspaceId, getAccessToken: () => getTokenForSession(sessionEpoch) }), [workspaceId, sessionEpoch]);
  const [memberDirectory, setMemberDirectory] = useState<{ api: typeof memberApi; members: { id: string; name: string }[] }>();
  const [workspaceContext, setWorkspaceContext] = useState<{ api: HomeApi; access?: WorkspaceAccess; failed?: boolean }>();
  const [workspaceReload, setWorkspaceReload] = useState(0);
  const [data, setData] = useState<ProjectControl>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(true);
  const [loadedKey, setLoadedKey] = useState("");
  const [reload, setReload] = useState(0);
  const [navigationBlocked, setNavigationBlocked] = useState(false);
  const guards = useRef(new Set<() => boolean>());
  const registerGuard = useCallback((guard: () => boolean) => {
    guards.current.add(guard);
    return () => {
      guards.current.delete(guard);
      if ([...guards.current].every((check) => check())) setNavigationBlocked(false);
    };
  }, []);
  const params = new URLSearchParams(search);
  const episodeId = params.get("episodeId");
  const filters = slug === "control" ? new URLSearchParams({ days: params.get("days") ?? "0", q: params.get("q") ?? "", episodeState: params.get("episodeState") ?? "", offset: params.get("offset") ?? "0" }).toString() : "";
  const requestKey = `${projectId}:${filters}:${slug}:${itemId ?? ""}:${reload}`;
  useEffect(() => {
    const abort = new AbortController();
    void workspaceApi.context(abort.signal).then((access) => {
      if (!abort.signal.aborted) setWorkspaceContext({ api: workspaceApi, access });
    }).catch(() => {
      if (!abort.signal.aborted) setWorkspaceContext({ api: workspaceApi, failed: true });
    });
    return () => abort.abort();
  }, [workspaceApi, workspaceReload]);
  useEffect(() => {
    const abort = new AbortController();
    const query = new URLSearchParams(filters);
    void api.get(projectId, { days: Number(query.get("days") ?? 0), q: query.get("q") ?? "", episodeState: query.get("episodeState") ?? "", offset: Number(query.get("offset") ?? 0) }, abort.signal)
      .then((result) => { if (!abort.signal.aborted) { setData(result); setError(undefined); setLoading(false); setLoadedKey(requestKey); } })
      .catch((problem: unknown) => { if (!abort.signal.aborted) { setError(problem); setLoading(false); } });
    return () => abort.abort();
  }, [api, projectId, filters, requestKey]);
  const refresh = () => { setLoading(true); setReload((value) => value + 1); };
  const apiError = error instanceof CreatorApiError ? error : undefined;
  const validData = !error && data?.project.id === projectId && data.workspaceId === workspaceId ? data : undefined;
  const episode = validData?.episodes.find((e) => String(e.episode) === episodeId);
  const invalidEpisode = Boolean(episodeId && validData && !episode);
  const base = `/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}`;
  const workspaceBase = `/app/workspaces/${encodeURIComponent(workspaceId)}`;
  const workspaceAccess = workspaceContext?.api === workspaceApi ? workspaceContext.access : undefined;
  const workspaceUnavailable = workspaceContext?.api === workspaceApi && workspaceContext.failed;
  const ownerId = validData ? projectOwnerId(validData.project) : "";
  const needsMemberDirectory = Boolean(ownerId && workspaceAccess && ownerId !== workspaceAccess.actorId && validData?.permissions.includes("project.manage"));
  useEffect(() => {
    if (!needsMemberDirectory) return;
    let active = true;
    void memberApi.getProjectSetupOptions?.().then((options) => {
      if (active) setMemberDirectory({ api: memberApi, members: options.members });
    }).catch(() => {
      if (active) setMemberDirectory({ api: memberApi, members: [] });
    });
    return () => { active = false; };
  }, [memberApi, needsMemberDirectory, reload]);
  const ownerDisplayName = projectOwnerName(ownerId, workspaceAccess ? { id: workspaceAccess.actorId, name: workspaceAccess.userName } : undefined,
    needsMemberDirectory && memberDirectory?.api === memberApi ? memberDirectory.members : []) ?? t("ownerNameUnavailable");
  const filterKey = `control:${workspaceId}:${projectId}:filters`;
  function canLeave() {
    const allowed = [...guards.current].every((guard) => guard());
    setNavigationBlocked(!allowed);
    return allowed;
  }
  function go(target: string, number?: number | null) {
    if (!canLeave()) return;
    const [path, supplied = ""] = target.split("?");
    let query = new URLSearchParams(supplied);
    let restoringVersionReturn = false;
    if (path === "version-history" && slug !== "version-history" && number === undefined && !supplied && workspaceAccess) {
      const previous = readVersionReturn(workspaceAccess.actorId, workspaceId, projectId);
      restoringVersionReturn = previous.present;
      for (const [key, value] of new URLSearchParams(previous.query)) query.set(key, value);
    }
    if (slug === "control") sessionStorage.setItem(filterKey, filters);
    if (path === "control" && !supplied) {
      for (const [key, value] of new URLSearchParams(sessionStorage.getItem(filterKey) ?? "")) query.set(key, value);
    }
    query = productionNavigationQuery({ path, currentPath: slug, currentQuery: params, targetQuery: query,
      episodes: validData?.episodes ?? [], episodeOverride: number, inheritContext: !restoringVersionReturn,
      targetPlatform: validData?.project.targetPlatform ?? "douyin" });
    navigate(`${base}/${path}${query.size ? `?${query}` : ""}`);
  }
  function goWorkspace(target: string) {
    if (!canLeave() || !workspaceAccess) return;
    const [path, supplied = ""] = target.split("?");
    const query = supplied || (path === "home" ? readHomeReturn(workspaceAccess.actorId, workspaceId).query : path === "analytics" ? readAnalyticsReturn(workspaceAccess.actorId, workspaceId).query : "");
    navigate(`${workspaceBase}/${path}${query ? `?${query}` : ""}`);
  }
  const active = activeStage(slug);
  const selectedStep = slug === "tasks" ? undefined : stepForStage(active);
  const actor = workspaceAccess?.actorId;
  const resume = !slug || slug === "resume";
  const restored = validData ? resumeTarget(validData, actor, episode) : undefined;
  const workbenchEpisode = episode ?? restored?.episode;
  useEffect(() => {
    if (resume && actor && validData && episode && !validData.project.archived) rememberEpisode(actor, validData, episode);
  }, [resume, actor, validData, episode]);
  useEffect(() => {
    if (!validData || !episode || !actor || resume || validData.project.archived) return;
    const route = slug === "generation" && itemId ? slug + "/" + itemId : slug;
    rememberPosition(actor, validData, episode, route, search);
  }, [actor, episode, itemId, resume, search, slug, validData]);
  useEffect(() => {
    if (resume && validData && (validData.project.archived || validData.project.setupState === "draft")) {
      navigate(base + "/control", { replace: true });
    }
  }, [base, navigate, resume, validData]);
  function openStep(step: ProductionStep, chosen = episode) {
    if (!validData) return;
    const resumed = resumeTarget(validData, actor, chosen ?? (resume ? workbenchEpisode : undefined), step);
    go(resumed.target, resumed.episode?.episode);
  }
  const stages = validData?.stages.map((stage) => {
    if (stage.id === "storyboard" && (stage.reason === "shots" || (!stage.reason && episode && !episode.shots))) {
      return { ...stage, reason: "shots", recovery: "shots-smart" };
    }
    if (stage.reason || !episode) return stage;
    if (stage.id === "assets" && !episode.scriptVersionId) return { ...stage, reason: "frozen", recovery: "episodes" };
    if (["review", "export", "compliance"].includes(stage.id) && !episode.finalVersionId) return { ...stage, reason: "finals", recovery: "postproduction" };
    if (stage.id === "shots" && !episode.assetsReady && !episode.shots) return { ...stage, reason: "assets", recovery: "episodes" };
    return stage;
  }) ?? [];
  const readingScripts = slug === "script-import";
  const studio = slug === "storyboard" || (slug === "shots" && !itemId);
  const freeCanvas = studio && params.get("view") === "free";
  const isCover = slug === "cover-generate" || slug === "cover-title-ab-test";
  const coverReason = !validData ? null
    : !["project.view", "final.view", "settings.view"].every((permission) => validData.permissions.includes(permission)) ? "permission"
      : validData.project.archived ? "archived"
        : validData.project.setupState && validData.project.setupState !== "ready" ? "setup"
          : episode ? !episode.finalVersionId ? "finals" : null
            : !validData.episodes.some((item) => item.finalVersionId) ? "finals" : null;
  const pageGate = freeCanvas && validData ? freeCanvasGate(validData)
    : isCover ? coverReason ? { id: "export", reason: coverReason, recovery: coverReason === "setup" ? "guided-create" : coverReason === "finals" ? "postproduction" : null } : undefined
    : stages.find((s) => s.id === active && s.reason && !(slug === "assets-extract" && s.reason === "frozen")
      && !(slug === "shots-smart" && (s.reason === "assets" || s.reason === "frozen")));
  const emptyStudio = studio && !freeCanvas && validData && !freeCanvasGate(validData)
    && !!pageGate?.reason && ["shots", "assets", "source", "frozen"].includes(pageGate.reason);
  const defaultToFree = !invalidEpisode && emptyStudio && !params.has("view") && !params.has("shotId") && !params.has("boardId");
  useEffect(() => {
    if (!defaultToFree) return;
    const query = new URLSearchParams(search);
    query.set("view", "free");
    navigate(base + "/" + slug + "?" + query.toString(), { replace: true });
  }, [base, defaultToFree, navigate, search, slug]);
  const returnTo = episode && params.get("returnTo");
  const studioBack = episode && returnTo === "episodes" ? { label: workflow("back", { number: episode.episode }), open: () => go("episodes", episode.episode) }
    : episode && returnTo === "shots-smart" ? { label: t("returnToShots", { number: episode.episode }), open: () => go("shots-smart", episode.episode) }
    : { label: journey(episode ? "workbenchReturn" : "workbench"), open: () => go("resume", episode?.episode ?? null) };
  const journeyHeader = validData && <EpisodeJourneyHeader data={validData} selected={resume ? workbenchEpisode : episode} active={selectedStep} go={go} openStep={openStep}
    studioBack={studio ? studioBack : undefined} openLibrary={() => goWorkspace("projects")} switchEpisode={item => {
      if (resume) go("resume", item.episode);
      else if (studio) go(freeCanvas || !item.shots ? "storyboard?view=free" : params.get("view") === "table" ? "storyboard?view=table" : "storyboard?view=canvas", item.episode);
      else if (selectedStep) openStep(selectedStep, item);
      else { const position = resumeTarget(validData, actor, item); go(position.target, item.episode); }
    }} />;
  return <CreatorShell active="projects" studioContext={studio ? journeyHeader ?? null : undefined} title={resume ? journey("workbench") : selectedStep ? journey(selectedStep === "shots" && validData?.project.configuration?.generationMode === "reference_video" ? "pictures" : selectedStep) : journey("tools")} workspaceLabel={workspaceAccess?.workspaceName ?? ""} permissions={workspaceAccess?.permissions ?? []} notifications={workspaceAccess ? <NotificationCenter workspaceId={workspaceId} actorId={workspaceAccess.actorId} token={token} permissions={workspaceAccess.permissions} onNavigate={goWorkspace} registerNavigationGuard={registerGuard} /> : undefined} onNavigate={goWorkspace} onWorkspace={() => { if (canLeave()) navigate("/workspace-select"); }}>
    <div className="xj-project-layout" data-script-reading={readingScripts || undefined}>
      {!studio && journeyHeader}
      {workspaceUnavailable ? <p role="status" className="mt-4 text-xs leading-6 text-amber-200">{t("workspaceNavigationUnavailable")} <button className="underline underline-offset-4" onClick={() => setWorkspaceReload((value) => value + 1)}>{t("retry")}</button></p> : null}
      {navigationBlocked ? <p role="status" className="mt-4 rounded-xl border border-amber-500/20 bg-amber-500/[.04] p-3 text-sm text-amber-200">{t("saveBeforeNavigate")}</p> : null}
      <div className="xj-project-surface">
        {!studio && !resume && episode && <button type="button" className={controlButton + " mb-4"} onClick={() => go("resume", episode.episode)}><ArrowLeft size={15} aria-hidden="true" />{journey("workbenchReturn")}</button>}
        {!studio && episode && slug !== "episodes" && returnTo === "episodes" && <button type="button" className={controlButton + " mb-4"} onClick={() => go("episodes", episode.episode)}><ArrowLeft size={15} aria-hidden="true" />{workflow("back", { number: episode.episode })}</button>}
        {!studio && episode && slug !== "shots-smart" && returnTo === "shots-smart" ? <button type="button" className={controlButton + " mb-4"} onClick={() => go("shots-smart", episode.episode)}><ArrowLeft size={15}/>{t("returnToShots", {number:episode.episode})}</button> : null}
        {error ? <section role="alert" className="rounded-xl border border-red-400/30 p-6"><h1>{t("failed")}</h1><p className="my-3 text-sm text-slate-400">{t(apiError?.status === 403 ? "forbidden" : apiError?.status === 404 ? "missing" : "notSaved")}</p>{apiError?.requestId ? <details className="mb-3 text-xs"><summary>{journey("diagnostic")}</summary><code>{apiError.requestId}</code></details> : null}<button className={controlButton} onClick={refresh}><RefreshCw size={14} />{t("retry")}</button></section>
          : data?.project.id === projectId && data.workspaceId !== workspaceId ? <section role="alert" className="p-6"><p>{t("missing")}</p><button className={controlButton + " mt-4"} disabled={!workspaceAccess?.permissions.includes("project.view")} onClick={() => goWorkspace("projects")}>{t("library")}</button></section>
          : !validData || (resume && !actor && !workspaceUnavailable) ? <p role="status" className="p-12 text-center text-slate-400">{t("loading")}</p>
          : invalidEpisode ? <section role="alert" className="p-6"><p>{t("invalidEpisode")}</p><button className={controlButton + " mt-4"} onClick={() => go("control", null)}>{t("title")}</button></section>
          : resume ? <EpisodeWorkbench key={`${projectId}:${workbenchEpisode?.episode ?? ""}`} data={validData} episode={workbenchEpisode} actor={actor} next={restored?.target ?? "script-import"} nextStep={restored?.step} go={go}/>
          : defaultToFree ? <p role="status" className="p-6">{t("loading")}</p>
          : pageGate ? <section role="status" className="rounded-xl border border-amber-400/25 p-6">
            <h1 className="text-lg font-semibold">{selectedStep ? journey(selectedStep) : t(`stage.${pageGate.id}`)}</h1>
            <p className="my-4 text-sm text-amber-100">{pageGate.reason === "permission" ? journey("summary")
              : pageGate.id === "assets" && pageGate.reason === "frozen" ? journey("sourceGate")
              : pageGate.id === "export" && pageGate.reason === "finals" ? journey("exportGate") : t(`gate.${pageGate.reason}`)}</p>
            {pageGate.recovery && <button className={controlButton} onClick={() => go(pageGate.id === "assets" && pageGate.reason === "frozen" ? stepTarget("script", validData, episode) : pageGate.recovery!)}>
              {pageGate.id === "assets" && pageGate.reason === "frozen" ? journey("toScript") : pageGate.id === "export" && pageGate.reason === "finals" ? journey("toEdit") : t("recovery")}</button>}
            {episode && pageGate.id === "export" && pageGate.reason === "finals" && <button className={controlButton + " ml-2"} onClick={() => go("episodes", episode.episode)}>{journey("bindFinal")}</button>}
            {emptyStudio && <button type="button" className={controlButton + " ml-2"} onClick={() => go("storyboard?view=free", episode?.episode ?? null)}>{journey("openFreeCanvas")}</button>}
          </section>
          : <FlowContext.Provider value={{ data: validData, ownerDisplayName, loading: loading || loadedKey !== requestKey, refresh, go, registerGuard }}><div key={`${projectId}:${location}:${readingScripts || slug === "episodes" || slug === "episode-split-editor" ? "" : episodeId ?? ""}:${params.get("timelineId") ?? ""}`}>{children}</div></FlowContext.Provider>}
      </div>
    </div>
  </CreatorShell>;
}
