import type { ComponentType } from "react";

import { AssetsWorkspace, type AssetsWorkspaceProps } from "./AssetsWorkspace";
import type { AssetsStoryboardPort } from "./contracts";
import { StoryboardWorkspace, type StoryboardWorkspaceProps } from "./StoryboardWorkspace";

export interface AssetsStoryboardRouteProps {
  readonly workspaceId: string;
  readonly projectId?: string;
  readonly projectPermissions?: readonly string[];
  readonly episodeId?: string;
  readonly assetId?: string;
  readonly drawing?: string;
  readonly shotId?: string;
  readonly boardId?: string;
  readonly projectName?: string;
  readonly api?: AssetsStoryboardPort;
  readonly onNavigate?: AssetsWorkspaceProps["onNavigate"];
  readonly onOpenShot?: AssetsWorkspaceProps["onOpenShot"];
  readonly onNavigateStoryboard?: StoryboardWorkspaceProps["onNavigate"];
  readonly fromEpisodeAssets?: boolean;
  readonly studioSurface?: StoryboardWorkspaceProps["studioSurface"];
  readonly productionOpen?: boolean;
  readonly preferredAsset?: StoryboardWorkspaceProps["preferredAsset"];
  readonly onUpdateShotLocation?: StoryboardWorkspaceProps["onUpdateShotLocation"];
  readonly scriptVersionId?: string;
  readonly scriptId?: string;
  readonly episodeBindings?: AssetsWorkspaceProps["episodeBindings"];
  readonly episodeActions?: AssetsWorkspaceProps["episodeActions"];
  readonly onReviewScripts?: AssetsWorkspaceProps["onReviewScripts"];
  readonly assetSnapshotId?: string;
  readonly onOpenSmart?: StoryboardWorkspaceProps["onOpenSmart"];
  readonly onSmartChange?: () => void;
}

function assetProps(props: AssetsStoryboardRouteProps): AssetsWorkspaceProps {
  return { scope: { workspaceId: props.workspaceId, projectId: props.projectId, episodeId: props.episodeId }, assetId: props.assetId, projectName: props.projectName, api: props.api, onNavigate: props.onNavigate, onOpenShot: props.onOpenShot, initialScriptVersionId: props.scriptVersionId, initialScriptId: props.scriptId, episodeBindings: props.episodeBindings, onReviewScripts: props.onReviewScripts, episodeActions: props.episodeActions };
}

function shotProps(props: AssetsStoryboardRouteProps): StoryboardWorkspaceProps {
  return { scope: { workspaceId: props.workspaceId, projectId: props.projectId, episodeId: props.episodeId }, projectPermissions: props.projectPermissions, shotId: props.shotId, initialBoardId: props.boardId, projectName: props.projectName, api: props.api, onNavigate: props.onNavigateStoryboard, initialScriptVersionId: props.scriptVersionId, initialAssetSnapshotId: props.assetSnapshotId, onOpenSmart: props.onOpenSmart, onSmartChange: props.onSmartChange, fromEpisodeAssets: props.fromEpisodeAssets, preferredAsset: props.preferredAsset, studioSurface: props.studioSurface, productionOpen: props.productionOpen, onUpdateShotLocation: props.onUpdateShotLocation };
}

export const AssetExtractionPage = (props: AssetsStoryboardRouteProps) => <AssetsWorkspace {...assetProps(props)} view="extract" />;
export const GlobalAssetLibraryPage = (props: AssetsStoryboardRouteProps) => <AssetsWorkspace {...assetProps(props)} view="library" />;
export const AssetLibraryPage = (props: AssetsStoryboardRouteProps) => <AssetsWorkspace {...assetProps(props)} view="library" />;
export const AssetEditorPage = (props: AssetsStoryboardRouteProps) => <AssetsWorkspace {...assetProps(props)} view="editor" productionOpen={props.productionOpen} />;
export const CharacterTurnaroundPage = (props: AssetsStoryboardRouteProps) => <AssetsWorkspace {...assetProps(props)} view="turnaround" productionOpen={props.productionOpen}
  initialDrawing={props.drawing === "reference" || props.drawing === "sheet" ? props.drawing : undefined} />;
export const ExpressionSetPage = (props: AssetsStoryboardRouteProps) => <AssetsWorkspace {...assetProps(props)} view="expressions" productionOpen={props.productionOpen} />;
export const AssetMarketPage = (props: AssetsStoryboardRouteProps) => <AssetsWorkspace {...assetProps(props)} view="market" />;
export const AssetMarketDetailPage = (props: AssetsStoryboardRouteProps) => <AssetsWorkspace {...assetProps(props)} view="market-detail" />;

export const PromptCenterPage = (props: AssetsStoryboardRouteProps) => <StoryboardWorkspace {...shotProps(props)} view="prompts" />;
export const ShotListPage = (props: AssetsStoryboardRouteProps) => <StoryboardWorkspace {...shotProps(props)} view="storyboard" />;
export const ShotBatchEditPage = (props: AssetsStoryboardRouteProps) => <StoryboardWorkspace {...shotProps(props)} view="batch" />;
export const ShotQualityCheckPage = (props: AssetsStoryboardRouteProps) => <StoryboardWorkspace {...shotProps(props)} view="quality" />;
export const ShotReplacePage = (props: AssetsStoryboardRouteProps) => <StoryboardWorkspace {...shotProps(props)} view="replace" />;
export const ShotTableExportPage = (props: AssetsStoryboardRouteProps) => <StoryboardWorkspace {...shotProps(props)} view="export" />;
export const ShotTableImportPage = (props: AssetsStoryboardRouteProps) => <StoryboardWorkspace {...shotProps(props)} view="import" />;
export const SmartStoryboardPage = (props: AssetsStoryboardRouteProps) => <StoryboardWorkspace {...shotProps(props)} view="smart" />;
export const StoryboardPage = (props: AssetsStoryboardRouteProps) => <StoryboardWorkspace {...shotProps(props)} view="storyboard" />;
export const ShotVersionComparePage = (props: AssetsStoryboardRouteProps) => <StoryboardWorkspace {...shotProps(props)} view="compare" />;

export interface AssetsStoryboardRouteExport {
  readonly pageId: string;
  readonly path: string;
  readonly component: ComponentType<AssetsStoryboardRouteProps>;
}

export const assetsStoryboardRouteExports: readonly AssetsStoryboardRouteExport[] = [
  { pageId: "CR-045", path: "/workspaces/:workspaceId/assets", component: GlobalAssetLibraryPage },
  { pageId: "CR-027", path: "/workspaces/:workspaceId/projects/:projectId/assets/extract", component: AssetExtractionPage },
  { pageId: "M04-ASSET-LIST", path: "/workspaces/:workspaceId/projects/:projectId/assets", component: AssetLibraryPage },
  { pageId: "CR-010", path: "/workspaces/:workspaceId/projects/:projectId/assets/:assetId/turnaround", component: CharacterTurnaroundPage },
  { pageId: "CR-034", path: "/workspaces/:workspaceId/projects/:projectId/assets/:assetId/expressions", component: ExpressionSetPage },
  { pageId: "M04-ASSET-EDITOR", path: "/workspaces/:workspaceId/projects/:projectId/assets/:assetId", component: AssetEditorPage },
  { pageId: "CR-006", path: "/workspaces/:workspaceId/asset-market", component: AssetMarketPage },
  { pageId: "CR-005", path: "/workspaces/:workspaceId/asset-market/:assetId", component: AssetMarketDetailPage },
  { pageId: "CR-079", path: "/workspaces/:workspaceId/projects/:projectId/prompts", component: PromptCenterPage },
  { pageId: "M05-SHOT-LIST", path: "/workspaces/:workspaceId/projects/:projectId/shots", component: ShotListPage },
  { pageId: "CR-097", path: "/workspaces/:workspaceId/projects/:projectId/shots/batch", component: ShotBatchEditPage },
  { pageId: "CR-098", path: "/workspaces/:workspaceId/projects/:projectId/shots/quality", component: ShotQualityCheckPage },
  { pageId: "CR-099", path: "/workspaces/:workspaceId/projects/:projectId/shots/replace", component: ShotReplacePage },
  { pageId: "CR-100", path: "/workspaces/:workspaceId/projects/:projectId/shots/export", component: ShotTableExportPage },
  { pageId: "CR-101", path: "/workspaces/:workspaceId/projects/:projectId/shots/import", component: ShotTableImportPage },
  { pageId: "CR-103", path: "/workspaces/:workspaceId/projects/:projectId/shots/smart", component: SmartStoryboardPage },
  { pageId: "CR-104", path: "/workspaces/:workspaceId/projects/:projectId/storyboard", component: StoryboardPage },
  { pageId: "CR-102", path: "/workspaces/:workspaceId/projects/:projectId/shots/compare", component: ShotVersionComparePage },
];
