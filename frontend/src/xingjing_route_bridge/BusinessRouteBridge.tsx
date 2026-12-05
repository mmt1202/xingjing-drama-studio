import { AssetStepContinue } from "@/xingjing_creator_projects/AssetStepContinue";
import { paymentButton, usePaymentTranslation } from "@/xingjing_payments/i18n";
import { PaymentsWorkspace } from "@/xingjing_payments/PaymentsWorkspace";
import { VersionWorkspace } from "@/xingjing_versions/VersionWorkspace";
import { useCallback, useMemo } from "react";
import { useProductionHandoffTranslation } from "@/xingjing_assets_storyboard/handoff-i18n";
import type { StoryboardView } from "@/xingjing_assets_storyboard/StoryboardWorkspace";
import { activeAssetArtwork } from "@/xingjing_assets_storyboard/asset-artwork";
import { EpisodeWorkspace } from "@/xingjing_creator_projects/EpisodeWorkspace";
import { createEpisodesApi } from "@/xingjing_creator_projects/episodes-api";
import { ScriptLibraryPage } from "@/xingjing_creator_projects/ScriptLibraryPage";
import { createProjectControlApi } from "@/xingjing_creator_projects/control-api";
import { ProjectFlowShell, useOptionalProjectFlow } from "@/xingjing_creator_projects/ProjectFlowShell";
import { Redirect, useLocation, useSearch } from "wouter";
import { CreatorWorkspaceFrame } from "@/xingjing_creator_home/WorkspaceFrame";
import { CreatorHomePage, WorkspaceTasks } from "@/xingjing_creator_home/CreatorHomePage";
import { ModelOperationsPage } from "@/xingjing_model_operations/ModelOperationsPage";
import { createModelOperationsApi } from "@/xingjing_model_operations/api";
import { createRecoveryApi } from "@/xingjing_generation_recovery/api";
import { GenerationRecoveryPage } from "@/xingjing_generation_recovery/GenerationRecoveryPage";
import { CreatorAnalyticsPage } from "@/xingjing_analytics/CreatorAnalyticsPage";
import { CoverWorkspace } from "@/xingjing_cover/CoverWorkspace";
import { CoverReleaseLinks } from "@/xingjing_cover/CoverReleaseLinks";

import { useAuthStore } from "@/stores/auth-store";
import { getTokenForSession } from "@/utils/auth";
import {
  AiRewritePage,
  AiDirectorPage,
  DirectorAssetsPage,
  OriginalSourcePage,
  ProjectControlPage,
  ProjectEditorPage,
  ProjectLibraryPage,
  ScriptImportPage,
  ScriptCheckupPage,
  ScriptLabPage,
  ScriptVersionComparePage,
  SourceMappingPage,
  createCreatorProjectsApi,
} from "@/xingjing_creator_projects";
import {
  GenerationAudioWorkspace,
  createGenerationAudioApi,
  type AudioPageId,
} from "@/xingjing_generation_audio";
import {
  GenerationWorkbench,
  createGenerationCenterApi,
} from "@/xingjing_generation_center";
import {
  ComplianceDeliveryPage,
  createComplianceExportApi,
} from "@/xingjing_compliance";
import { AdminPlatform, OpenPlatform, createAdminApiClient } from "@/xingjing_admin_platform";
import {
  M08EditingWorkspace,
  createEditingApi,
} from "@/xingjing_postproduction";
import {
  assetsStoryboardRouteExports,
  createAssetsStoryboardApi,
} from "@/xingjing_assets_storyboard";
import {
  CollaborationCommercePage,
  collaborationCommerceRouteMap,
  createCollaborationCommerceApi,
} from "@/xingjing_collaboration_commerce";
import { PublicReviewPage, StaffReviewPage } from "@/xingjing_review_client";
import { InternalReviewPage } from "@/xingjing_internal_review/InternalReviewPage";
import { CommercialWorkspace } from "@/xingjing_commercial_workspace";
import {
  MarketplacePage,
  type MarketplacePageId,
} from "@/xingjing_marketplace_client";
import {
  CreatorSettingsPage,
  createPreferenceApi,
  type CreatorSettingsPageId,
} from "@/xingjing_creator_settings";

import { resolveAdminRoute, resolveProjectSurface } from "./route-resolution";

function MissingSurface() {
  return (
    <main className="min-h-screen bg-slate-950 p-8 text-slate-100">
      <h1>业务页面不存在</h1>
      <p>该地址未映射到正式需求页面。</p>
    </main>
  );
}

export function WorkspaceProjectsRoute({
  workspaceId,
}: {
  workspaceId: string;
}) {
  const [, navigate] = useLocation();
  const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
  const api = useMemo(
    () => createCreatorProjectsApi({ workspaceId, getAccessToken: () => getTokenForSession(sessionEpoch) }),
    [workspaceId, sessionEpoch],
  );
  return (
    <CreatorWorkspaceFrame workspaceId={workspaceId} active="projects">
    <ProjectLibraryPage
      api={api}
      onNavigate={(target, projectId) => {
        const id = projectId ?? "_new";
        navigate(
          `/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(id)}/${target === "control" ? "resume" : target}`,
        );
      }}
    />
    </CreatorWorkspaceFrame>
  );
}

export function WorkspaceAssetsRoute({
  workspaceId,
  surface,
  assetId,
}: {
  workspaceId: string;
  surface: "assets" | "asset-market";
  assetId?: string;
}) {
  const [, navigate] = useLocation();
  const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
  const api = useMemo(
    () => createAssetsStoryboardApi({ getAccessToken: () => getTokenForSession(sessionEpoch) }),
    [sessionEpoch],
  );
  const pageId =
    surface === "assets"
      ? assetId
        ? "M04-ASSET-EDITOR"
        : "CR-045"
      : assetId
        ? "CR-005"
        : "CR-006";
  const route = assetsStoryboardRouteExports.find(
    (candidate) => candidate.pageId === pageId,
  );
  if (!route) return <MissingSurface />;
  const Page = route.component;
  const go = (
    view:
      | "extract"
      | "library"
      | "editor"
      | "turnaround"
      | "expressions"
      | "market"
      | "market-detail",
    nextAssetId?: string,
  ) => {
    if (view === "library")
      navigate(`/app/workspaces/${encodeURIComponent(workspaceId)}/assets`);
    else if (view === "editor" && nextAssetId)
      navigate(
        `/app/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(nextAssetId)}`,
      );
    else if (view === "market")
      navigate(
        `/app/workspaces/${encodeURIComponent(workspaceId)}/asset-market`,
      );
    else if (view === "market-detail" && nextAssetId)
      navigate(
        `/app/workspaces/${encodeURIComponent(workspaceId)}/asset-market/${encodeURIComponent(nextAssetId)}`,
      );
  };
  return (
    <CreatorWorkspaceFrame workspaceId={workspaceId} active="assets">
    <Page
      workspaceId={workspaceId}
      assetId={assetId}
      api={api}
      onNavigate={go}
    />
    </CreatorWorkspaceFrame>
  );
}

export function WorkspaceLandingRoute({ workspaceId, surface }: { workspaceId: string; surface: string }) {
  const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
  const preferenceApi = useMemo(() => createPreferenceApi({ workspaceId, accessToken: getTokenForSession(sessionEpoch) }), [workspaceId, sessionEpoch]);
  const commercePage = { templates: "CR-112", billing: "CR-009", commercial: "CR-013", team: "CR-107" }[surface];
  if (!["home", "tasks", "templates", "billing", "commercial", "team", "settings", "analytics"].includes(surface)) return <MissingSurface />;
  return <CreatorWorkspaceFrame workspaceId={workspaceId} active={surface}>
    {surface === "home" ? <CreatorHomePage /> : surface === "billing" ? <PaymentsWorkspace key={`${workspaceId}:${sessionEpoch}`} workspaceId={workspaceId} /> : surface === "analytics" ? <CreatorAnalyticsPage /> : surface === "tasks" ? <WorkspaceTasks /> : surface === "settings" ? <CreatorSettingsPage pageId="CR-096" api={preferenceApi} /> : commercePage ? <CollaborationBusinessContent workspaceId={workspaceId} pageId={commercePage} /> : null}
  </CreatorWorkspaceFrame>;
}

export function ProjectBusinessRoute({
  workspaceId, projectId, surface, itemId,
}: { workspaceId: string; projectId: string; surface: string; itemId?: string }) {
  const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
  const controlApi = useMemo(() => createProjectControlApi(() => getTokenForSession(sessionEpoch)), [sessionEpoch]);
  if (surface === "home") return <Redirect to={`/app/workspaces/${encodeURIComponent(workspaceId)}/home`} />;
  const page = <ProjectBusinessContent workspaceId={workspaceId} projectId={projectId} surface={surface} itemId={itemId} />;
  if (["create", "guided-create"].includes(surface)) return <CreatorWorkspaceFrame workspaceId={workspaceId} active="projects">{page}</CreatorWorkspaceFrame>;
  if (["projects", "home"].includes(surface)) return page;
  return <ProjectFlowShell key={`${workspaceId}:${projectId}:${sessionEpoch}`} api={controlApi} workspaceId={workspaceId} projectId={projectId} slug={surface} itemId={itemId}>{page}</ProjectFlowShell>;
}

function ProjectBusinessContent({
  workspaceId,
  projectId,
  surface: slug,
  itemId,
}: {
  workspaceId: string;
  projectId: string;
  surface: string;
  itemId?: string;
}) {
  const [, navigate] = useLocation();
  const search = useSearch();
  const projectFlow = useOptionalProjectFlow();
  const { t: handoff } = useProductionHandoffTranslation();
  const surface = resolveProjectSurface(slug, itemId);
  const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
  const creatorApi = useMemo(
    () =>
      createCreatorProjectsApi({ workspaceId, getAccessToken: () => getTokenForSession(sessionEpoch) }),
    [workspaceId, sessionEpoch],
  );
  const generationApi = useMemo(
    () => createGenerationAudioApi({ getAccessToken: () => getTokenForSession(sessionEpoch) }),
    [sessionEpoch],
  );
  const episodesApi = useMemo(() => createEpisodesApi(() => getTokenForSession(sessionEpoch)), [sessionEpoch]);
  const generationCenterApi = useMemo(
    () => createGenerationCenterApi({ getAccessToken: () => getTokenForSession(sessionEpoch) }),
    [sessionEpoch],
  );
  const complianceApi = useMemo(
    () => createComplianceExportApi({ getAccessToken: () => getTokenForSession(sessionEpoch) }),
    [sessionEpoch],
  );
  const editingApi = useMemo(
    () => createEditingApi({ getAccessToken: () => getTokenForSession(sessionEpoch) }),
    [sessionEpoch],
  );
  const assetsStoryboardApi = useMemo(
    () => createAssetsStoryboardApi({ getAccessToken: () => getTokenForSession(sessionEpoch) }),
    [sessionEpoch],
  );
  const preferenceApi = useMemo(
    () =>
      createPreferenceApi({
        workspaceId,
        accessToken: getTokenForSession(sessionEpoch),
      }),
    [workspaceId, sessionEpoch],
  );
  const complianceQuery = useMemo(
    () => new URLSearchParams(search),
    [search],
  );
  const replaceTaskQuery = useCallback((params: URLSearchParams) => {
    const path = `/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/tasks`;
    navigate(params.size ? `${path}?${params}` : path, { replace: true });
  }, [workspaceId, projectId, navigate]);
  const go = (target: string, nextProjectId = projectId) => {
    if (projectFlow && nextProjectId === projectId) { projectFlow.go(target); return; }
    const [path, rawQuery = ""] = target.split("?");
    const query = new URLSearchParams(rawQuery);
    const episode = complianceQuery.get("episodeId");
    if (nextProjectId === projectId && episode && !query.has("episodeId")) query.set("episodeId", episode);
    if (nextProjectId === projectId) for (const key of ["scriptId", "scriptVersionId", "assetSnapshotId"]) { const value = complianceQuery.get(key); if (value && !query.has(key)) query.set(key, value); }
    navigate(`/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(nextProjectId)}/${path}${query.size ? `?${query}` : ""}`);
  };
  const currentEpisode = projectFlow?.data.episodes.find(item => String(item.episode) === complianceQuery.get("episodeId"));
  const scriptPageProps = {
    api: creatorApi,
    projectId,
    episodesApi,
    episodeNumber: currentEpisode?.episode,
    showDirectorTools: complianceQuery.get("directorTools") === "1",
    selectedScriptId: complianceQuery.get("scriptId") ?? currentEpisode?.scriptId ?? undefined,
    selectedDirectorCandidateId: complianceQuery.get("directorCandidateId") ?? undefined,
    onNavigate: (target: string) => {
      if (projectFlow) projectFlow.go(target);
      else go(target);
    },
  };

  if (slug === "collaboration") return <CollaborationBusinessContent workspaceId={workspaceId} projectId={projectId} pageId={itemId ?? "CR-085"} />;
  if (!surface) return <MissingSurface />;
  switch (surface.kind) {
    case "project-library":
      return <WorkspaceProjectsRoute workspaceId={workspaceId} />;
    case "project-create":
      return (
        <ProjectEditorPage
          api={creatorApi}
          mode={surface.mode}
          projectId={projectId === "_new" ? undefined : projectId}
          onDraftSaved={(id) => go(slug, id)}
          onBack={() => navigate(`/app/workspaces/${encodeURIComponent(workspaceId)}/projects`)}
          onCreated={(id) => go("resume", id)}
        />
      );
    case "project-control":
      return (
        <ProjectControlPage
          api={creatorApi}
        />
      );
    case "episodes":
      return <EpisodeWorkspace api={episodesApi} creatorApi={creatorApi} projectId={projectId} initialEpisodeId={complianceQuery.has("episodeId") ? Number(complianceQuery.get("episodeId")) : undefined} selectedScriptId={complianceQuery.get("scriptId") ?? undefined} onCommitted={projectFlow?.refresh} mode={surface.mode} onNavigate={go} />;
    case "script-import": {
      const change = (updates: Record<string, string | number | null>, replace = false) => {
        const query = new URLSearchParams(complianceQuery);
        for (const [key, value] of Object.entries(updates)) {
          if (value === null) query.delete(key);
          else query.set(key, String(value));
        }
        if (query.get("episodeId") !== complianceQuery.get("episodeId")) {
          for (const key of ["scriptVersionId", "assetSnapshotId", "directorCandidateId"]) query.delete(key);
          if (!query.has("episodeId")) query.delete("returnTo");
        }
        navigate(`/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/script-import?${query}`, { replace });
      };
      if (complianceQuery.get("library") === "import") return <ScriptImportPage {...scriptPageProps} selectedScriptId={undefined}
        onReturnLibrary={() => change({ library: complianceQuery.get("backView"), backView: null })}
        onDocumentSelected={(id, replace, candidateReady) => {
          const query = new URLSearchParams({ scriptId: id, library: "document" });
          if (candidateReady) query.set("candidateScript", id);
          navigate(`/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/script-import?${query}`, { replace });
        }}/>;
      return <ScriptLibraryPage api={creatorApi} projectId={projectId} episodesApi={episodesApi} query={complianceQuery}
        change={change} manage={projectFlow?.data.permissions.includes("script.manage")} navigate={(target, episode) => projectFlow ? projectFlow.go(target, episode) : go(target)}/>;
    }
    case "ai-director":
      return <AiDirectorPage {...scriptPageProps} />;
    case "director-assets":
      return <DirectorAssetsPage {...scriptPageProps} />;
    case "script-checkup":
      return <ScriptCheckupPage {...scriptPageProps} />;
    case "script-lab":
      return <ScriptLabPage {...scriptPageProps} />;
    case "source":
      return <OriginalSourcePage {...scriptPageProps} />;
    case "source-mapping":
      return <SourceMappingPage {...scriptPageProps} />;
    case "rewrite":
      return <AiRewritePage {...scriptPageProps} />;
    case "script-versions":
      return (
        <ScriptVersionComparePage {...scriptPageProps} />
      );
    case "generation":
      return (
        <GenerationWorkbench
          key={`${workspaceId}:${projectId}:${surface.view}:${sessionEpoch}`}
          scope={{ workspaceId, projectId, projectName: projectFlow?.data.project.name, episodeId: surface.view === "tasks" ? undefined : currentEpisode?.episode }}
          view={surface.view}
          api={generationCenterApi}
          initialTaskId={complianceQuery.get("taskId") ?? undefined}
          query={slug === "tasks" ? complianceQuery : undefined}
          replaceQuery={slug === "tasks" ? replaceTaskQuery : undefined}
        />
      );
    case "audio": {
      const episode = projectFlow?.data.episodes.find(item => String(item.episode) === complianceQuery.get("episodeId"));
      return (
        <GenerationAudioWorkspace
          workspaceId={workspaceId}
          projectId={projectId}
          projectName={projectFlow?.data.project.name}
          episode={episode ? { number: episode.episode, title: episode.title } : undefined}
          shotsApi={assetsStoryboardApi}
          onEditFilm={() => go("editing-suite")}
          pageId={surface.pageId as AudioPageId}
          api={generationApi}
        />
      );
    }
    case "postproduction":
      return (
        <M08EditingWorkspace
          api={editingApi}
          projectId={projectId}
          timelineId={itemId ?? complianceQuery.get("timelineId") ?? undefined}
          initialEpisodeId={complianceQuery.get("episodeId") ?? undefined}
          pageId={surface.pageId}
        />
      );
    case "compliance-delivery":
      return (
        <>
        {!(surface.pageId === "CR-031" && currentEpisode) && <CoverReleaseLinks projectVersion={complianceQuery.get("projectVersion") ?? undefined} target={complianceQuery.get("target") ?? undefined} selectionId={complianceQuery.get("coverSelectionId") ?? undefined} />}
        <ComplianceDeliveryPage
          pageId={surface.pageId}
          projectId={projectId}
          projectVersion={surface.pageId === "CR-031" && currentEpisode ? currentEpisode.finalVersionId ?? undefined : complianceQuery.get("projectVersion") ?? currentEpisode?.finalVersionId ?? undefined}
          target={complianceQuery.get("target") ?? (currentEpisode ? projectFlow?.data.project.targetPlatform : undefined)}
          coverSelectionId={complianceQuery.get("coverSelectionId") ?? undefined}
          api={complianceApi}
        />
        </>
      );
    case "cover":
      return <CoverWorkspace key={`${workspaceId}:${projectId}:${sessionEpoch}`} workspaceId={workspaceId} projectId={projectId} mode={surface.mode} />;
    case "version-history":
      return <VersionWorkspace key={`${workspaceId}:${projectId}:${sessionEpoch}`} workspaceId={workspaceId} projectId={projectId} />;
    case "creator-settings":
      return (
        <>
          <CreatorSettingsPage
            pageId={surface.pageId as CreatorSettingsPageId}
            api={preferenceApi}
            projectId={projectId}
          />
        </>
      );
    case "assets-storyboard": {
      const selectedEpisode = projectFlow?.data.episodes.find((episode) => String(episode.episode) === complianceQuery.get("episodeId"));
      const fromEpisodeAssets = Boolean(selectedEpisode && complianceQuery.get("from") === "episode-assets");
      const studioSurface = complianceQuery.get("view");
      const referenceAsset = complianceQuery.get("referenceAsset");
      const referenceVersion = complianceQuery.get("referenceVersion");
      const assetSourcePage = surface.pageId === "CR-027" || surface.pageId === "M04-ASSET-LIST";
      const smartPage = surface.pageId === "CR-103";
      const episodeSource = assetSourcePage && complianceQuery.has("episodeId");
      const staleBinding = selectedEpisode && (["scriptVersionId", "assetSnapshotId"] as const).some((key) => complianceQuery.has(key) && complianceQuery.get(key) !== (selectedEpisode[key] ?? ""));
      const studioPage = ["CR-104", "M05-SHOT-LIST"].includes(surface.pageId);
      if (staleBinding && !smartPage && !(studioPage && studioSurface === "free")) return <section role="status" className="rounded-xl border border-amber-300/30 p-6"><p className="text-sm leading-7 text-amber-100">{handoff("staleBinding")}</p><button type="button" className="mt-4 rounded-lg border border-white/15 px-4 py-2 text-sm" onClick={() => go(`episodes?episodeId=${selectedEpisode.episode}`)}>{handoff("returnEpisodes")}</button></section>;
      const route = assetsStoryboardRouteExports.find(
        (candidate) => candidate.pageId === surface.pageId,
      );
      if (!route) return <MissingSurface />;
      const Page = route.component;
      const assetId =
        surface.pageId.startsWith("CR-0") &&
        ["CR-010", "CR-034", "CR-005"].includes(surface.pageId)
          ? itemId
          : surface.pageId === "M04-ASSET-EDITOR" ? itemId : undefined;
      const shotId = surface.pageId === "CR-099" ? itemId : undefined;
      const navigateAsset = (
        view:
          | "extract"
          | "library"
          | "editor"
          | "turnaround"
          | "expressions"
          | "market"
          | "market-detail",
        nextAssetId?: string,
        productionOpen?: boolean,
      ) => {
        const encodedAsset = nextAssetId
          ? `/${encodeURIComponent(nextAssetId)}`
          : "";
        const panel = productionOpen ? "?panel=production" : "";
        if (view === "extract") go("assets-extract");
        else if (view === "library") go("assets");
        else if (view === "editor") go(`asset-editor${encodedAsset}${panel}`);
        else if (view === "turnaround") go(`asset-turnaround${encodedAsset}${panel}`);
        else if (view === "expressions") go(`asset-expressions${encodedAsset}${panel}`);
        else if (view === "market")
          navigate(
            `/app/workspaces/${encodeURIComponent(workspaceId)}/asset-market`,
          );
        else if (view === "market-detail" && nextAssetId)
          navigate(
            `/app/workspaces/${encodeURIComponent(workspaceId)}/asset-market/${encodeURIComponent(nextAssetId)}`,
          );
      };
      const navigateStoryboard = (view: StoryboardView, nextShotId?: string, board?: string) => {
        const targets: Record<StoryboardView, string> = { list: "shots", batch: "shots-batch", quality: "shots-quality", replace: "shots-replace", export: "shots-export", import: "shots-import", smart: "shots-smart", storyboard: "storyboard", compare: "shots-compare", prompts: "prompts" };
        const query = board ? "?" + new URLSearchParams({ boardId: board }).toString() : "";
        go(targets[view] + (nextShotId ? `/${encodeURIComponent(nextShotId)}` : "") + query);
      };
      return (
        <Page
          workspaceId={workspaceId}
          projectId={projectId}
          assetId={assetId}
          shotId={shotId ?? complianceQuery.get("shotId") ?? undefined}
          fromEpisodeAssets={fromEpisodeAssets}
          preferredAsset={fromEpisodeAssets && referenceAsset && referenceVersion ? { id: referenceAsset, versionId: referenceVersion } : undefined}
          studioSurface={studioSurface === "table" || studioSurface === "canvas" || studioSurface === "free" ? studioSurface : undefined}
          productionOpen={complianceQuery.get("panel") === "production"}
          onUpdateShotLocation={studioPage ? (board, shot, view, production, replace, resolvedEpisode) => {
            const query = new URLSearchParams(complianceQuery);
            if (!query.has("episodeId") && resolvedEpisode && projectFlow?.data.episodes.some(item => String(item.episode) === resolvedEpisode)) {
              query.set("episodeId", resolvedEpisode);
            }
            if (shot !== (query.get("shotId") ?? undefined)) {
              query.delete("referenceAsset");
              query.delete("referenceVersion");
            }
            if (board) query.set("boardId", board); else query.delete("boardId");
            query.delete("storyboardId");
            if (shot) query.set("shotId", shot); else query.delete("shotId");
            query.set("view", view);
            if (production) query.set("panel", "production"); else query.delete("panel");
            if (query.toString() === complianceQuery.toString()) return;
            navigate(`/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/${slug}?${query}`, { replace: !!replace });
          } : undefined}
          drawing={complianceQuery.get("drawing") ?? undefined}
          boardId={complianceQuery.get("boardId") ?? complianceQuery.get("storyboardId") ?? undefined}
          episodeId={complianceQuery.get("episodeId") ?? undefined}
          scriptVersionId={smartPage ? complianceQuery.get("scriptVersionId") ?? undefined : episodeSource ? selectedEpisode?.scriptVersionId || undefined : complianceQuery.get("scriptVersionId") ?? selectedEpisode?.scriptVersionId ?? undefined}
          scriptId={complianceQuery.get("scriptId") ?? undefined}
          episodeBindings={projectFlow?.data.episodes}
          projectPermissions={projectFlow?.data.permissions}
          episodeActions={selectedEpisode && projectFlow && projectId && <AssetStepContinue key={selectedEpisode.episode} api={episodesApi} episode={selectedEpisode} projectId={projectId} canBind={projectFlow.data.permissions.includes("project.manage")}
            open={target => {
              if (target === "next") projectFlow.refresh();
              go(target === "episodes" ? "episodes" : target === "extract" ? "assets-extract"
                : projectFlow.data.project.configuration?.generationMode === "reference_video" ? "generation/video"
                : selectedEpisode.shots ? "storyboard?from=episode-assets" : "shots-smart?from=episode-assets");
            }} />}
          onOpenShot={projectFlow?.data.permissions.includes("shot.view") ? (boardId, targetShot, asset, impactEpisode) => {
            if (impactEpisode) {
              const query = new URLSearchParams({ boardId, shotId: targetShot, episodeId: impactEpisode, view: "table", panel: "production" });
              navigate(`/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/storyboard?${query}`);
              return;
            }
            if (!selectedEpisode) return;
            const query = new URLSearchParams({ boardId, shotId: targetShot, from: "episode-assets" });
            const referenceVersion = asset.type === "character" && asset.adoptedArtwork
              ? activeAssetArtwork(asset, "image_generation")?.versionId : asset.currentVersionId;
            const usesLinkedImage = Boolean(asset.metadata.continuityAnchorId) && asset.metadata.continuityImagePolicy !== "local";
            if (referenceVersion && asset.type !== "voice" && !usesLinkedImage) {
              query.set("referenceAsset", asset.id);
              query.set("referenceVersion", referenceVersion);
            }
            go("storyboard?" + query.toString());
          } : undefined}
          onReviewScripts={() => {
            const scriptId = complianceQuery.get("scriptId");
            go(episodeSource ? (selectedEpisode?.scriptId ? "source" : "script-import") : scriptId ? `versions?${new URLSearchParams({ scriptId })}` : "versions");
          }}
          assetSnapshotId={complianceQuery.get("assetSnapshotId") ?? (smartPage ? undefined : selectedEpisode?.assetSnapshotId ?? undefined)}
          onOpenSmart={(target, number) => {
            const [path, raw] = target.split("?");
            const query = new URLSearchParams(raw);
            if (smartPage && fromEpisodeAssets && path === "storyboard" && (!number || number === selectedEpisode?.episode)) {
              query.set("from", "episode-assets");
            }
            if (projectFlow) { projectFlow.go(path + (query.size ? "?" + query.toString() : ""), number); return; }
            if (number) query.set("episodeId", String(number));
            navigate(`/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/${path}${query.size ? "?" + query.toString() : ""}`);
          }}
          onSmartChange={projectFlow?.refresh}
          api={assetsStoryboardApi}
          onNavigate={navigateAsset}
          onNavigateStoryboard={navigateStoryboard}
        />
      );
    }
  }
}

export function AdminBusinessRoute({
  workspaceId,
  surface,
}: {
  workspaceId: string;
  surface: string;
}) {
  const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
  const [location, navigate] = useLocation();
  const search = useSearch();
  const { t } = usePaymentTranslation();
  const route = resolveAdminRoute(surface);
  const modelApi = useMemo(() => createModelOperationsApi(workspaceId, getTokenForSession(sessionEpoch) ?? ""), [workspaceId, sessionEpoch]);
  const recoveryApi = useMemo(() => createRecoveryApi(workspaceId, getTokenForSession(sessionEpoch) ?? ""), [workspaceId, sessionEpoch]);
  const api = useMemo(
    () => createAdminApiClient({ sessionToken: getTokenForSession(sessionEpoch) ?? "", workspaceId }),
    [sessionEpoch, workspaceId],
  );
  if (route?.id === "AD-034" && new URLSearchParams(search).get("legacy") === "compensation") return <section className="xj-payments-page"><div className="xj-payments-notice"><p>{t("legacyCompensationHelp")}</p><button type="button" className={paymentButton} onClick={() => navigate(location)}>{t("backToRefunds")}</button></div><AdminPlatform routeId="AD-034" api={api} /></section>;
  if (route?.id === "AD-047") return <GenerationRecoveryPage key={`${workspaceId}:${sessionEpoch}`} workspaceId={workspaceId} api={recoveryApi} />;
  return route?.id === "AD-026" || route?.id === "AD-034" ? <PaymentsWorkspace key={`${workspaceId}:${sessionEpoch}:${route.id}`} workspaceId={workspaceId} initialTab={route.id === "AD-034" ? "refunds" : "orders"} mode="admin" /> : route?.id === "AD-023" ? <ModelOperationsPage key={`${workspaceId}:${sessionEpoch}`} workspaceId={workspaceId} api={modelApi} /> : route?.id === "AD-002" ? (
    <OpenPlatform api={api} />
  ) : route ? (
    <AdminPlatform routeId={route.id} api={api} />
  ) : (
    <MissingSurface />
  );
}

export function CollaborationBusinessRoute({
  workspaceId, projectId, reviewToken, pageId,
}: { workspaceId?: string; projectId?: string; reviewToken?: string; pageId: string }) {
  if (workspaceId && projectId && !reviewToken) return <ProjectBusinessRoute workspaceId={workspaceId} projectId={projectId} surface="collaboration" itemId={pageId} />;
  if (workspaceId && !reviewToken) return <CreatorWorkspaceFrame workspaceId={workspaceId} active={pageId === "CR-009" ? "billing" : ["CR-111", "CR-112"].includes(pageId) ? "templates" : pageId.startsWith("TM-") || pageId === "CR-107" ? "team" : "commercial"}><CollaborationBusinessContent workspaceId={workspaceId} projectId={projectId} pageId={pageId} /></CreatorWorkspaceFrame>;
  return <CollaborationBusinessContent workspaceId={workspaceId} projectId={projectId} reviewToken={reviewToken} pageId={pageId} />;
}

function CollaborationBusinessContent({
  workspaceId,
  projectId,
  reviewToken,
  pageId,
}: {
  workspaceId?: string;
  projectId?: string;
  reviewToken?: string;
  pageId: string;
}) {
  const token = useAuthStore((state) => state.token) ?? undefined;
  const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
  const marketplacePages: MarketplacePageId[] = [
    "AD-015", "AD-020", "AD-049", "CR-108", "CR-109", "CR-110",
    "CR-024", "CR-040", "CR-041", "CR-043", "CR-111", "CR-112",
  ];
  const route = collaborationCommerceRouteMap.get(pageId);
  const api = useMemo(
    () => createCollaborationCommerceApi({ accessToken: getTokenForSession(sessionEpoch) ?? undefined }),
    [sessionEpoch],
  );
  if (marketplacePages.includes(pageId as MarketplacePageId)) {
    return <MarketplacePage pageId={pageId as MarketplacePageId} accessToken={token} />;
  }
  if (
    workspaceId &&
    [
      "AD-005",
      "AD-006",
      "AD-007",
      "AD-008",
      "CR-012",
      "CR-013",
      "CR-014",
      "CR-015",
      "CR-016",
    ].includes(pageId)
  ) {
    return (
      <CommercialWorkspace
        pageId={
          pageId as
            | "AD-005"
            | "AD-006"
            | "AD-007"
            | "AD-008"
            | "CR-012"
            | "CR-013"
            | "CR-014"
            | "CR-015"
            | "CR-016"
        }
        workspaceId={workspaceId}
        accessToken={token}
      />
    );
  }
  if (
    reviewToken &&
    ["CL-001", "CL-002", "CL-003", "CL-004", "CL-005"].includes(pageId)
  ) {
    return (
      <PublicReviewPage
        pageId={pageId as "CL-001" | "CL-002" | "CL-003" | "CL-004" | "CL-005"}
        reviewToken={reviewToken}
      />
    );
  }
  if (pageId === "CR-009" && workspaceId) return <PaymentsWorkspace key={`${workspaceId}:${sessionEpoch}`} workspaceId={workspaceId} />;
  if (pageId === "CR-085") {
    return <InternalReviewPage workspaceId={workspaceId} projectId={projectId} accessToken={token} />;
  }
  if (["CR-011", "TM-002", "TM-003"].includes(pageId)) {
    return (
      <StaffReviewPage
        pageId={pageId as "CR-011" | "CR-085" | "TM-002" | "TM-003"}
        workspaceId={workspaceId}
        projectId={projectId}
        accessToken={token}
      />
    );
  }
  if (!route) return <MissingSurface />;
  const context = { workspaceId, projectId, reviewToken };
  if (route.requiredContext.some((key) => !context[key]))
    return <MissingSurface />;
  return (
    <CollaborationCommercePage pageId={pageId} api={api} context={context} />
  );
}
