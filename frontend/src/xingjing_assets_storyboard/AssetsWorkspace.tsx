import { useProductionText } from "./production-i18n";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuthStore } from "@/stores/auth-store";
import { getTokenForSession } from "@/utils/auth";
import { useOptionalProjectFlow } from "@/xingjing_creator_projects/ProjectFlowShell";
import { generationQuote } from "@/xingjing_generation_center/services";
import { AiActionSettings, useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import type { AiOptions } from "@/xingjing_ai/overrides";

import { AssetLibrary, LIBRARY_PAGE_SIZE, recallLibrary, rememberLibrary, RightsSummary } from "./AssetLibrary";
import { AssetPermissionDialog, type PermissionDraft } from "./AssetPermissionDialog";
import { AssetProfileSuggestions, profileInput } from "./AssetProfileSuggestions";
import { AssetChatHeading, FullTextField, ProfileCardFrame, SavedAssetCards, type ProfileCardKind } from "./AssetConversationCards";
import { activeAssetArtwork } from "./asset-artwork";
import type { ReviewPhase } from "./asset-review";
import { AssetProfileLinks } from "./AssetProfileLinks";
import { AssetContinuitySettings } from "./AssetContinuitySettings";
import { AssetReferenceImpact } from "./AssetReferenceImpact";
import { CharacterArtworkLink, AssetProfileHistory } from "./AssetProfilePanels";
import { useAssetEditorTranslation } from "./editor-i18n";
import "./asset-editor.css";
import { CharacterTurnaroundStudio } from "./CharacterTurnaroundStudio";
import { useTurnaroundTranslation } from "./turnaround-i18n";
import { profileDetails, profileLabel, useAssetProfileTranslation } from "./asset-profile-i18n";
import { useAssetLibraryTranslation } from "./asset-library-i18n";
import { AssetsStoryboardApiError, createAssetsStoryboardApi } from "./api";
import type {
  AssetActionResult,
  AssetItem,
  AssetType,
  AssetsStoryboardPort,
  AssetListQuery,
  RightsStatus,
  SessionContext,
  TaskReceipt,
  WorkspaceProjectScope,
} from "./contracts";
import { ConfirmDialog, LoadingState, StatePanel, TaskSummary, WorkspaceShell, button, panel, primaryButton } from "./ui";
import { useProductionHandoffTranslation } from "./handoff-i18n";
import { useDraftProtection } from "./useDraftProtection";
import { clearProductionDraft, productionDraftSlot, type ProductionDraftScope } from "./draft-state";
import { useRecoverableDraft } from "./useRecoverableDraft";
import { DraftRecoveryNotice } from "./DraftRecoveryNotice";
import { AssetReferenceGeneration, ReferencePreview, type AssetReferenceWorkflow } from "./AssetReferenceGeneration";
import { useAssetGenerationTranslation } from "./asset-generation-i18n";
import { assetImageCapabilities, useAssetImageChoices, useAssetImageModels, type AssetImageCapability, type AssetImageControls } from "./asset-image-models";
import { useAssetExtractionTranslation } from "./asset-extraction-i18n";
import { FrozenScriptSelect, useFrozenScriptSource, type EpisodeScriptBinding, type FrozenScriptSource } from "./FrozenScriptSelect";
import { ExtractionResults, extractionTypes, useExtractionLocation } from "./ExtractionResults";
import { assetTaskRecoveryKey, clearPendingAssetSubmission, isRecoverableAssetAction, readAssetTask, readPendingAssetSubmission, rememberAssetTask, rememberPendingAssetSubmission, type PendingAssetSubmission } from "./asset-task-recovery";

export type AssetView = "extract" | "library" | "editor" | "turnaround" | "expressions" | "market" | "market-detail";

export interface AssetsWorkspaceProps {
  readonly scope: WorkspaceProjectScope;
  readonly view?: AssetView;
  readonly assetId?: string;
  readonly initialDrawing?: "reference" | "sheet";
  readonly productionOpen?: boolean;
  readonly projectName?: string;
  readonly api?: AssetsStoryboardPort;
  readonly onNavigate?: (view: AssetView, assetId?: string, productionOpen?: boolean) => void;
  readonly initialScriptVersionId?: string;
  readonly initialScriptId?: string;
  readonly episodeBindings?: readonly EpisodeScriptBinding[];
  readonly episodeActions?: ReactNode;
  readonly onOpenShot?: (boardId: string, shotId: string, asset: AssetItem, episodeId?: string) => void;
  readonly onReviewScripts?: () => void;
}

const assetTypeLabels: Record<AssetType, string> = { character: "角色", scene: "场景", prop: "道具", costume: "服装", voice: "声音" };
const rightsLabels: Record<RightsStatus, string> = { missing: "缺少授权", pending: "待核验", verified: "已授权", expired: "已过期", blocked: "已阻断" };
const viewTitles: Record<Exclude<AssetView, "extract" | "library" | "editor" | "turnaround" | "expressions">, [string, string]> = {
  market: ["素材市场", "浏览可商用素材，核对许可范围后加入当前工作区资产库。"],
  "market-detail": ["素材详情", "查看素材预览、授权范围、价格、使用记录与项目引用。"],
};

function errorRequestId(error: unknown): string | undefined {
  return error instanceof AssetsStoryboardApiError ? error.requestId : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "服务暂时不可用，请重试";
}

function isForbidden(error: unknown): boolean {
  return error instanceof AssetsStoryboardApiError && error.status === 403;
}

function isConflict(error: unknown): boolean {
  return error instanceof AssetsStoryboardApiError && error.status === 409;
}

function statusTone(status: string): string {
  if (["succeeded", "verified", "frozen"].includes(status)) return "border-[#22C55E]/40 bg-[#22C55E]/10 text-[#86efac]";
  if (["failed", "blocked", "missing", "expired"].includes(status)) return "border-[#EF4444]/40 bg-[#EF4444]/10 text-[#fca5a5]";
  if (["queued", "running", "retrying", "pending"].includes(status)) return "border-[#8B5CF6]/40 bg-[#8B5CF6]/10 text-[#c4b5fd]";
  return "border-[#3A3F4E] bg-[#171922] text-[#B8BECC]";
}

function AssetCard({ asset, selected, canManage, onSelect, onOpen }: {
  readonly asset: AssetItem;
  readonly selected: boolean;
  readonly canManage: boolean;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
}) {
  return <article className={`${panel} overflow-hidden ${selected ? "ring-2 ring-[#8B5CF6]" : ""}`}>
    <div className="aspect-[16/9] bg-[#171922]">
      {asset.thumbnailUrl ? <img src={asset.thumbnailUrl} alt={`${asset.name} 主参考`} className="h-full w-full object-cover" loading="lazy" /> : <div className="grid h-full place-items-center font-mono text-xs text-[#7E8494]">{asset.id}</div>}
    </div>
    <div className="p-4">
      <div className="flex items-start gap-3">
        {canManage ? <input type="checkbox" aria-label={`选择 ${asset.name}`} checked={selected} onChange={onSelect} className="mt-1 size-4 accent-[#8B5CF6]" /> : null}
        <div className="min-w-0 flex-1"><p className="text-xs text-[#8B5CF6]">{assetTypeLabels[asset.type]} · v{asset.version}</p><h3 className="mt-1 truncate font-semibold">{asset.name}</h3><code className="mt-2 block truncate text-[11px] text-[#7E8494]">{asset.id}</code></div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2"><span className={`rounded-full border px-2 py-1 text-[11px] ${statusTone(asset.rightsStatus)}`}>{rightsLabels[asset.rightsStatus]}</span><span className="rounded-full border border-[#3A3F4E] px-2 py-1 text-[11px] text-[#B8BECC]">{asset.referenceCount} 个镜头引用</span></div>
      <button type="button" className={`${button} mt-4 w-full`} onClick={onOpen}>查看与编辑</button>
    </div>
  </article>;
}

function AssetFilters({ search, type, rights, onSearch, onType, onRights, onApply }: {
  readonly search: string;
  readonly type: AssetType | "";
  readonly rights: RightsStatus | "";
  readonly onSearch: (value: string) => void;
  readonly onType: (value: AssetType | "") => void;
  readonly onRights: (value: RightsStatus | "") => void;
  readonly onApply: () => void;
}) {
  return <section className={`${panel} mb-4 grid gap-3 p-4 lg:grid-cols-[2fr_1fr_1fr_auto]`} aria-label="资产筛选">
    <label className="text-xs text-[#B8BECC]">搜索资产<input value={search} onChange={(event) => onSearch(event.target.value)} className="mt-2 w-full rounded-[10px] border border-[#3A3F4E] bg-[#171922] px-3 py-2 text-sm" /></label>
    <label className="text-xs text-[#B8BECC]">资产类型<select value={type} onChange={(event) => onType(event.target.value as AssetType | "")} className="mt-2 w-full rounded-[10px] border border-[#3A3F4E] bg-[#171922] px-3 py-2 text-sm"><option value="">全部类型</option>{Object.entries(assetTypeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <label className="text-xs text-[#B8BECC]">授权状态<select value={rights} onChange={(event) => onRights(event.target.value as RightsStatus | "")} className="mt-2 w-full rounded-[10px] border border-[#3A3F4E] bg-[#171922] px-3 py-2 text-sm"><option value="">全部状态</option>{Object.entries(rightsLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <button type="button" className={`${button} self-end`} onClick={onApply}>应用筛选</button>
  </section>;
}

interface AssetSourceFormProps {
  readonly source: FrozenScriptSource;
  readonly episodes?: readonly EpisodeScriptBinding[];
  readonly onReview?: () => void;
  readonly canManage: boolean;
  readonly busy: boolean;
}

function AssetExtraction({ source, episodes, onReview, canManage, busy, onRun, task, onLibrary, onOpenAsset, api, scope }: AssetSourceFormProps & {
  api: AssetsStoryboardPort;
  scope: WorkspaceProjectScope;
  onRun: (version: string, types: AssetType[], interpretNarration: boolean, options?: Readonly<Partial<AiOptions>>) => Promise<AssetActionResult | undefined>;
  task?: TaskReceipt;
  onLibrary: () => void;
  onOpenAsset: (id: string) => void;
}) {
  const { t } = useAssetExtractionTranslation();
  const choice = useActionAiOptions(scope.workspaceId, scope.projectId, "asset_description",
    JSON.stringify([scope.episodeId, source.value, "extractAssets"]));
  const [types, setTypes] = useState<AssetType[]>(["character", "scene"]);
  const [narrationChoice, setNarrationChoice] = useState<{ version: string; enabled: boolean }>();
  const location = useExtractionLocation();
  const [completed, setCompleted] = useState<{ version: string; selection: string; result: AssetActionResult }>();
  const selectedTypes = extractionTypes.filter((kind) => types.includes(kind));
  const script = source.choices.find((item) => item.id === source.value);
  const reading = script?.readingScript ?? false;
  const includesPeopleOrPlaces = types.includes("character") || types.includes("scene");
  const interpretNarration = includesPeopleOrPlaces && (narrationChoice?.version === source.value ? narrationChoice.enabled : reading);
  const usesModel = interpretNarration || selectedTypes.some(kind => kind === "prop" || kind === "costume" || kind === "voice");
  const needsNarration = reading && includesPeopleOrPlaces && !interpretNarration;
  const selection = JSON.stringify([source.value, selectedTypes, interpretNarration]);
  const result = completed?.selection === selection ? completed.result : undefined;
  async function submit() {
    if (!canManage || busy || !source.value || !selectedTypes.length || needsNarration || result) return;
    const options = usesModel ? choice.value : undefined;
    const receipt = await onRun(source.value, selectedTypes, interpretNarration, options);
    if (receipt?.batch || receipt?.task) {
      if (options) choice.consume(options);
      setCompleted({ version: source.value, selection, result: receipt });
      if (receipt.batch) location.select(receipt.batch.operationId);
    }
  }
  function chooseSource(version: string) {
    source.select(version);
    location.select(undefined, undefined, 1, version);
  }
  return <><section className={`${panel} max-w-4xl p-6`}>
    <FrozenScriptSelect source={source} onSelect={chooseSource} episodes={episodes} disabled={busy} onReview={onReview} />
    <fieldset className="mt-5" disabled={busy || !canManage}>
      <legend className="text-sm">{t("scope")}</legend>
      <div className="mt-3 flex flex-wrap gap-3">{extractionTypes.map((kind) =>
        <label key={kind} className="rounded-[10px] border border-[#3A3F4E] bg-[#171922] px-3 py-2 text-sm">
          <input type="checkbox" className="mr-2 accent-[#8B5CF6]" checked={types.includes(kind)}
            onChange={() => setTypes((current) => current.includes(kind) ? current.filter((item) => item !== kind) : [...current, kind])} />{t(kind)}
        </label>)}</div>
      <label className="mt-4 block text-sm"><input type="checkbox" className="mr-2 accent-[#8B5CF6]" disabled={!source.value || !includesPeopleOrPlaces} checked={interpretNarration} onChange={(event) => setNarrationChoice({ version: source.value, enabled: event.target.checked })} />{t("narration")}</label>
      {reading ? <p className="mt-2 text-sm text-violet-200">{t("reading")}</p> : null}
      <p className="mt-2 text-sm leading-6 text-[#B8BECC]">{t("scopeHint")}</p>
    </fieldset>
    {!canManage ? <p className="mt-3 text-sm text-amber-200">{t("manageDenied")}</p> : null}
    <div className="mt-5 flex flex-wrap gap-3">
      {usesModel && <AiActionSettings workspaceId={scope.workspaceId} projectId={scope.projectId} scopeKey={choice.key} kind="asset_description" label={[script?.title, t("submit")].filter(Boolean).join(" · ")}
        value={choice.value} onChange={choice.setValue} disabled={!canManage || busy || !source.value}/>}
      <button type="button" className={primaryButton} disabled={!canManage || busy || !source.value || !types.length || needsNarration || Boolean(result)} onClick={() => void submit()}>{t(busy ? "busy" : "submit")}</button>
      <button type="button" className={button} onClick={onLibrary} disabled={busy}>{t("library")}</button>
    </div>
    {result?.task ? <TaskSummary task={task?.taskId === result.task.taskId ? task : result.task} message={t("queued")} /> : null}
  </section>
    {source.value ? <ExtractionResults key={source.value} api={api} scope={scope} version={source.value} location={location}
      live={completed?.version === source.value ? completed.result.batch : undefined} busy={busy} onOpen={onOpenAsset} /> : null}
  </>;
}

function ManualAssetCreate({ canManage, busy, onCreate, source, episodes, onReview, onDirty }: AssetSourceFormProps & {
  onCreate: (payload: Record<string, unknown>) => void; onDirty: (dirty: boolean) => void;
}) {
  const { t } = useAssetExtractionTranslation();
  const { t: libraryText } = useAssetLibraryTranslation();
  const [kind, setKind] = useState<AssetType>("character");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  useEffect(() => {
    onDirty(Boolean(canManage && (name || description || kind !== "character")));
    return () => onDirty(false);
  }, [canManage, name, description, kind, onDirty]);
  const field = "mt-2 block w-full rounded-[10px] border border-[#3A3F4E] bg-[#171922] p-3";
  return <details className={`${panel} mb-5 p-5`}>
    <summary className="cursor-pointer font-semibold text-[#F5F6FA]">{libraryText("manual")}</summary>
    <div className="mt-4 grid gap-3 md:grid-cols-2">
      <FrozenScriptSelect source={source} episodes={episodes} disabled={busy} onReview={onReview} />
      <label className="text-sm text-[#B8BECC]">{t("kind")}
        <select disabled={busy || !canManage} value={kind} onChange={(event) => setKind(event.target.value as AssetType)} className={field}>
          {extractionTypes.map((value) => <option key={value} value={value}>{t(value)}</option>)}
        </select>
      </label>
      <label className="text-sm text-[#B8BECC]">{t("name")}<input disabled={busy || !canManage} value={name} onChange={(event) => setName(event.target.value)} className={field} /></label>
      <label className="text-sm text-[#B8BECC]">{t("description")}<input disabled={busy || !canManage} value={description} onChange={(event) => setDescription(event.target.value)} className={field} /></label>
    </div>
    <button type="button" disabled={!canManage || busy || !source.value || !name.trim()} onClick={() => onCreate({ frozenSnapshotId: source.value, kind, name: name.trim(), metadata: { description } })} className={`${primaryButton} mt-4 disabled:opacity-50`}>{t(busy ? "creating" : "create")}</button>
  </details>;
}

type RightsDraft = PermissionDraft;
interface AssetDraft { baseVersion: number; currentVersionId: string; name: string; description: string; metadata: Record<string, unknown>; rights: RightsDraft; proofPending: boolean }
function validAssetDraft(value: unknown): value is AssetDraft {
  if (!value || typeof value !== "object") return false;
  const draft = value as Partial<AssetDraft>;
  return Number.isSafeInteger(draft.baseVersion) && typeof draft.currentVersionId === "string" && typeof draft.name === "string" && typeof draft.description === "string"
    && Boolean(draft.metadata && typeof draft.metadata === "object" && !Array.isArray(draft.metadata)) && typeof draft.proofPending === "boolean"
    && Boolean(draft.rights && [draft.rights.holder, draft.rights.licenseScope, draft.rights.proofObjectKey, draft.rights.proofSha256, draft.rights.validTo].every((item) => typeof item === "string"));
}

function MarketReusePanel({ asset, busy, onCreate }: {
  readonly asset: AssetItem;
  readonly busy: boolean;
  readonly onCreate: (payload: Record<string, unknown>) => void;
}) {
  const [projectName, setProjectName] = useState(`${asset.name} 副本`);
  const [commercialUse, setCommercialUse] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const inheritableScopes = Array.isArray(asset.metadata.inheritableScopes)
    ? asset.metadata.inheritableScopes.filter((item): item is string => typeof item === "string")
    : [];
  const allowFork = asset.metadata.allowFork === true;
  const commercialAllowed = asset.metadata.commercialUse === true;
  const priceMinor = typeof asset.metadata.priceMinor === "number" ? asset.metadata.priceMinor : 0;
  const create = () => {
    onCreate({ projectName: projectName.trim(), intendedCommercialUse: commercialUse, requestedInheritableScopes: inheritableScopes, sourceVersionId: asset.currentVersionId });
    setConfirming(false);
  };
  return <section className={`${panel} p-5`}><h2 className="font-semibold">授权复用</h2><p className="mt-2 text-sm text-[#B8BECC]">创建操作走市场正式 Fork：锁定当前市场版本和源版本，并保存授权、分成与来源血缘。</p><dl className="mt-4 grid grid-cols-2 gap-3 text-xs"><div><dt className="text-[#7E8494]">价格（最小计价单位）</dt><dd className="mt-1 font-mono text-[#F5F6FA]">{priceMinor}</dd></div><div><dt className="text-[#7E8494]">当前工作区使用记录</dt><dd className="mt-1 text-[#F5F6FA]">{asset.referenceCount} 次</dd></div><div><dt className="text-[#7E8494]">市场版本</dt><dd className="mt-1 font-mono text-[#F5F6FA]">v{asset.version}</dd></div><div><dt className="text-[#7E8494]">源版本</dt><dd className="mt-1 truncate font-mono text-[#F5F6FA]">{asset.currentVersionId}</dd></div></dl><label className="mt-4 block text-xs text-[#B8BECC]">新项目名称<input value={projectName} onChange={(event) => setProjectName(event.target.value)} className="mt-1 w-full rounded-[10px] border border-[#3A3F4E] bg-[#171922] px-3 py-2" /></label><label className="mt-3 block text-xs text-[#B8BECC]"><input type="checkbox" checked={commercialUse} disabled={!commercialAllowed} onChange={(event) => setCommercialUse(event.target.checked)} className="mr-2 accent-[#8B5CF6]" />用于商业项目{commercialAllowed ? "" : "（当前许可不允许）"}</label><p className="mt-3 text-xs text-[#7E8494]">可继承范围：{inheritableScopes.join("、") || "无"}</p><button type="button" className={`${primaryButton} mt-4 w-full`} disabled={busy || !allowFork || !projectName.trim()} onClick={() => setConfirming(true)}>{busy ? "正在创建…" : allowFork ? "创建授权副本" : "当前素材禁止 Fork"}</button><ConfirmDialog open={confirming} title="确认创建授权副本" detail={`将锁定市场 v${asset.version} 与源版本 ${asset.currentVersionId}，并按当前许可创建项目。`} confirmLabel="确认创建副本" busy={busy} onCancel={() => setConfirming(false)} onConfirm={create} /></section>;
}

function rightsDraft(asset: AssetItem): RightsDraft {
  return {
    holder: asset.rights?.holder ?? "",
    licenseScope: asset.rights?.licenseScope ?? "owner_project_only",
    proofObjectKey: asset.rights?.proofUploadId ?? "",
    proofSha256: "",
    validTo: asset.rights?.validTo ?? "",
  };
}

function AssetEditor({ asset, api, scope, canManage, busy, generation, task, ownerProject, conflict, marketDetail, openReference, referenceImpact, onSave, onSaveCard, onAction, onReload, onRebased, onDiscard, onRights, onDerivative, onDirty, draftScope }: {
  readonly api: AssetsStoryboardPort;
  readonly scope: WorkspaceProjectScope;
  readonly generation: AssetImageControls;
  readonly asset: AssetItem;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly task?: TaskReceipt;
  readonly ownerProject: boolean;
  readonly onDirty: (value: boolean) => void;
  readonly draftScope: ProductionDraftScope;
  readonly conflict?: AssetsStoryboardApiError;
  readonly marketDetail: boolean;
  readonly openReference: boolean;
  readonly referenceImpact?: ReactNode;
  readonly onSave: (payload: Record<string, unknown>, version: number, openBoard: boolean, pendingRights?: RightsDraft) => Promise<void>;
  readonly onSaveCard: (payload: Record<string, unknown>, version: number) => Promise<AssetItem | undefined>;
  readonly onAction: (action: string, payload: Record<string, unknown>, version: number, submissionKey?: string) => Promise<AssetActionResult | undefined>;
  readonly onReload: () => void;
  readonly onRebased: () => void;
  readonly onDiscard: () => void;
  readonly onRights: (seed?: PermissionDraft) => void;
  readonly onDerivative: (view: "turnaround" | "expressions") => void;
}) {
  const { t } = useAssetEditorTranslation();
  const { t: profile } = useAssetProfileTranslation();
  const { t: handoff } = useProductionHandoffTranslation();
  const [base, setBase] = useState(asset);
  const [card, setCard] = useState<ProfileCardKind | null>(() => {
    if (openReference) return "prompt";
    if (!asset.description?.trim() && !profileDetails[asset.type].some(key => asset.metadata[key])) return "profile";
    return asset.metadata.productionBrief ? null : "prompt";
  });
  const [mobilePane, setMobilePane] = useState<"chat" | "saved">("chat");
  const [editingPrompt, setEditingPrompt] = useState(openReference);
  const [cardRequest, setCardRequest] = useState(openReference ? 1 : 0);
  function editCard(kind: ProfileCardKind, editText = true) {
    if (kind === "prompt") setEditingPrompt(editText);
    setMobilePane("chat");
    setCard(kind);
    setCardRequest(value => value + 1);
  }
  const [name, setName] = useState(asset.name);
  const [description, setDescription] = useState(asset.description ?? "");
  const [metadata, setMetadata] = useState<Record<string, unknown>>(() => ({ ...asset.metadata }));
  const [rights, setRights] = useState(() => rightsDraft(asset));
  const [proofReselect, setProofReselect] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const detailFields = profileDetails[asset.type];
  const profileValues: Record<string, string> = { name, description, ...Object.fromEntries(detailFields.map((key) => [key, typeof metadata[key] === "string" ? metadata[key] : ""])) };
  const profileChanged = name !== base.name || description !== (base.description ?? "") || JSON.stringify(metadata) !== JSON.stringify(base.metadata);
  const rightsChanged = proofReselect || JSON.stringify(rights) !== JSON.stringify(rightsDraft(base));
  const dirty = !marketDetail && (profileChanged || rightsChanged);
  const stale = base.version !== asset.version || base.currentVersionId !== asset.currentVersionId;
  const recovery = useRecoverableDraft({
    scope: draftScope, kind: "asset", objectId: asset.id,
    sourceVersion: JSON.stringify([base.version, base.currentVersionId]),
    currentSourceVersion: JSON.stringify([asset.version, asset.currentVersionId]), dirty,
    value: { baseVersion: base.version, currentVersionId: base.currentVersionId, name, description, metadata, rights, proofPending: proofReselect }, validate: validAssetDraft,
  });
  useEffect(() => {
    onDirty(dirty || Boolean(recovery.pending));
    return () => onDirty(false);
  }, [dirty, recovery.pending, onDirty]);
  const editable = canManage && ownerProject && !marketDetail;
  const canEdit = editable && !recovery.pending;
  const blocked = busy || !canEdit;
  const hasConflict = Boolean(conflict) || stale;
  const currentVersion = asset.versions.find((version) => version.id === asset.currentVersionId);
  const linkField = asset.type === "character" ? "voiceAssetId" : "characterIds";
  const profileProjectId = asset.projectId ?? scope.projectId;

  function applyProfile({ name: newName, description: newDescription, ...details }: Record<string, string>) {
    if (newName !== undefined) setName(newName);
    if (newDescription !== undefined) setDescription(newDescription);
    if (Object.keys(details).length) {
      setMetadata((previous) => ({ ...previous, ...details }));
    }
  }

  function keepEditsOnLatest() {
    if (!stale || blocked) return;
    if (name === base.name) setName(asset.name);
    if (description === (base.description ?? "")) setDescription(asset.description ?? "");
    const edited = Object.entries(metadata).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(base.metadata[key]));
    setMetadata({ ...asset.metadata, ...Object.fromEntries(edited) });
    if (!rightsChanged) setRights(rightsDraft(asset));
    setBase(asset);
    onRebased();
  }

  const hasText = Boolean(base.description?.trim() || detailFields.some((key) => typeof base.metadata[key] === "string" && base.metadata[key].trim()));
  const visualBlocked = dirty || Boolean(recovery.pending) || hasConflict;
  const picture: AssetReferenceWorkflow | undefined = !marketDetail && !asset.jointSpeech && asset.type !== "voice"
    ? { generation, ownerProject, canManage: canEdit, busy, draftBlocked: visualBlocked, task,
      onGenerate: async (payload, key) => Boolean(await onAction("generateReferenceImage", payload, base.version, key)),
      onAdopt: (generatedAssetId) => void onAction("adoptGenerationOutput", { generatedAssetId }, base.version) }
    : undefined;
  const canSaveProfile = !blocked && !hasConflict && Boolean(name.trim()) && profileChanged;
  const hasChat = editable && Boolean(profileProjectId);
  const savedBrief = typeof asset.metadata.productionBrief === "string" ? asset.metadata.productionBrief : "";
  const savedImage = activeAssetArtwork(asset, "image_generation")?.generatedAssetId;

  async function persistCard(patch: { name?: string; description?: string; metadata: Record<string, unknown> }) {
    if (blocked || hasConflict) return false;
    const saved = await onSaveCard(patch, base.version);
    if (!saved) return false;
    setBase(saved);
    if (patch.name !== undefined) setName(saved.name);
    if (patch.description !== undefined) setDescription(saved.description ?? "");
    setMetadata(current => {
      const pendingFields = Object.entries(current).filter(([key, value]) =>
        !Object.hasOwn(patch.metadata, key) && JSON.stringify(value) !== JSON.stringify(base.metadata[key]));
      return { ...saved.metadata, ...Object.fromEntries(pendingFields) };
    });
    setCard(null);
    setMobilePane("saved");
    return true;
  }

  function saveCard(changes: Record<string, string>) {
    const { name, description, ...metadata } = changes;
    return persistCard({ ...(name !== undefined && { name }), ...(description !== undefined && { description }), metadata });
  }

  function saveProfile(openBoard = false) {
    if (!canSaveProfile) return;
    const changedFields = Object.entries(metadata).filter(([key, value]) =>
      JSON.stringify(value) !== JSON.stringify(base.metadata[key]));
    const patch = { name: name.trim(), description, metadata: Object.fromEntries(changedFields) };
    if (hasChat && !openBoard && !rightsChanged) void persistCard(patch);
    else void onSave(patch, base.version, openBoard, rightsChanged ? rights : undefined);
  }
  const profileFields = (
    <fieldset className="xj-profile-fields" disabled={blocked}>
        <legend className="sr-only">{t("basics")}</legend>
        <label>{t(asset.type + "Name")}<input autoComplete="off" required maxLength={256} value={name} onChange={(event) => setName(event.target.value)} className={profileInput} /></label>
        <FullTextField label={t(asset.type + "Brief")} maxLength={4000} value={description} placeholder={editable ? t(asset.type + "Example") : undefined} onChange={setDescription}/>
        <div className="xj-profile-details">{detailFields.map(key => <FullTextField key={key} maxLength={4000} label={profile(profileLabel(asset.type, key))}
          value={typeof metadata[key] === "string" ? metadata[key] : ""} onChange={value => setMetadata(current => ({ ...current, [key]: value }))}/>)}</div>
        {!marketDetail && (asset.type === "character" || asset.type === "costume" || asset.type === "prop" || asset.type === "scene") &&
        <details className="xj-profile-more"><summary>{t("remainingSettings")}</summary>
          {!marketDetail && (asset.type === "character" || asset.type === "costume") && <AssetProfileLinks asset={asset} value={metadata[linkField]} api={api}
            workspaceId={scope.workspaceId} onChange={(value) => setMetadata((current) => ({ ...current, [linkField]: value }))} />}
        {!marketDetail && !asset.jointSpeech && profileProjectId && (asset.type === "character" || asset.type === "scene" || asset.type === "prop")
          && <AssetContinuitySettings asset={asset} projectId={profileProjectId} workspaceId={scope.workspaceId}
            api={api} metadata={metadata} onChange={(key, value) => setMetadata(current => ({ ...current, [key]: value }))}/>}
        </details>}
      </fieldset>
  );
  const profileActions = (
    <div className="xj-profile-save">
        <button type="button" className="xj-lib-primary" disabled={!canSaveProfile}
          onClick={() => saveProfile()}>{profile(generation.activeAction === "updateAsset" ? "saving" : "save")}</button>
        {dirty && <button type="button" className="xj-lib-textbtn" disabled={busy} onClick={() => setDiscarding(true)}>{t("discard")}</button>}
        <span role="status">{!name.trim() ? t("required") : profileChanged ? profile("unsaved") : null}</span>
      </div>
  );
  const profileCard = <ProfileCardFrame kind="profile" title={t(asset.type + "Title")} status={profileChanged ? profile("unsaved") : undefined}
    actions={<>{profileActions}{!dirty && <button type="button" className="xj-lib-textbtn" onClick={() => setCard(null)}>{t("doneEditing")}</button>}</>}>{profileFields}</ProfileCardFrame>;
  return <div className={hasChat ? "xj-profile xj-asset-workspace" : "xj-profile"} data-pane={mobilePane}>
    {hasChat && <nav className="xj-asset-switcher" aria-label={t("generic")}>
      <button type="button" aria-pressed={mobilePane === "chat"} onClick={() => setMobilePane("chat")}>{t("conversation")}</button>
      <button type="button" aria-pressed={mobilePane === "saved"} onClick={() => setMobilePane("saved")}>{t("savedCards")}</button>
    </nav>}
    <section className="xj-profile-main">
      {hasChat ? <AssetChatHeading name={asset.name}/> : <header className="xj-profile-heading">
        <div><h2>{marketDetail ? asset.name : t("basics")}</h2>
          <p>{t(marketDetail ? "market" : !editable && !generation.pending ? "readOnly" : hasText ? "clean" : "first")}</p></div>
        {currentVersion && <span>{t("savedVersion", { number: currentVersion.versionNo })}</span>}
      </header>}
      {recovery.pending && <DraftRecoveryNotice canResume={editable && recovery.canResume && recovery.pending.value.baseVersion === asset.version && recovery.pending.value.currentVersionId === asset.currentVersionId} busy={busy} value={recovery.pending}
        onResume={() => recovery.resume((value) => {
          if (value.baseVersion !== asset.version || value.currentVersionId !== asset.currentVersionId) return;
          setName(value.name); setDescription(value.description); setMetadata(value.metadata); setRights(value.rights); setProofReselect(value.proofPending);
        })} onDiscard={recovery.clear} />}
      {recovery.storageUnavailable && <p role="alert">{handoff("storageUnavailable")}</p>}
      {proofReselect && <p role="status">{handoff("proofReselect")}</p>}
      {editable && <AssetProfileSuggestions key={JSON.stringify([draftScope.actorId, draftScope.workspaceId, draftScope.projectId, asset.id, asset.version, base.version])}
        asset={asset} scope={scope} draftScope={draftScope} api={api}
        disabled={blocked || hasConflict} values={profileValues} onApply={fields => { applyProfile(fields); editCard("profile"); }} picture={picture}
        workspace={hasChat ? { active: card, editingPrompt, openReference, openRequest: cardRequest, edit: editCard, close: () => setCard(null), profileCard, savedBrief, saveCard } : undefined}/>}
      {!hasChat && <>{profileFields}{editable && profileActions}</>}
      {hasConflict && <section className="xj-profile-conflict" role="status"><h3>{t("updated")}</h3>
        <p>{t(stale ? "mergeHelp" : "changedHelp")}</p>
        <button type="button" className="xj-lib-btn" disabled={busy || Boolean(recovery.pending)} onClick={stale ? keepEditsOnLatest : onReload}>{t(stale ? "merge" : "readLatest")}</button>
      </section>}
      {discarding && <ConfirmDialog open title={t("discardTitle")} detail={t("discardHelp")} confirmLabel={t("discard")} busy={busy}
        onCancel={() => setDiscarding(false)} onConfirm={onDiscard} />}
      {!hasChat && referenceImpact}
    </section>
    <aside className="xj-profile-aside">
      {hasChat && <SavedAssetCards asset={asset} onEdit={editCard} artwork={savedImage && profileProjectId && asset.type !== "character" &&
        <article><h3>{t("acceptedImages")}</h3><ReferencePreview source={`/api/v1/generation-assets/${encodeURIComponent(savedImage)}/content?projectId=${encodeURIComponent(profileProjectId)}`}
          projectId={profileProjectId} workspaceId={scope.workspaceId} alt={t("alt", { name: asset.name })}/></article>}/>}
      {hasChat && referenceImpact && <details className="xj-profile-history"><summary>{t("relatedShots")}</summary>{referenceImpact}</details>}
      {marketDetail && <MarketReusePanel asset={asset} busy={busy} onCreate={(payload) => void onAction("licenseMarketAsset", payload, base.version)} />}
      {!marketDetail && asset.type === "character" && <CharacterArtworkLink asset={asset} workspaceId={scope.workspaceId} projectId={asset.projectId ?? scope.projectId}
        task={task} blocked={visualBlocked || busy} savingAllowed={canSaveProfile && !rightsChanged} onSaveAndOpen={() => saveProfile(true)} onOpen={onDerivative} />}
      {!editable && picture && asset.type !== "character" && <AssetReferenceGeneration asset={asset} {...picture}/>}
      {!marketDetail && <RightsSummary asset={asset} editable={editable} disabled={busy || Boolean(recovery.pending) || profileChanged || hasConflict}
        onOpen={() => onRights(rightsChanged ? rights : undefined)} />}
      <AssetProfileHistory asset={asset} canEdit={canEdit} busy={busy || hasConflict} dirty={dirty} onRestore={(versionId) => void onAction("restoreVersion", { versionId }, base.version)} />
    </aside>
  </div>;
}

export function AssetsWorkspace(props: AssetsWorkspaceProps) {
  const sessionEpoch = useAuthStore((auth) => auth.sessionEpoch);
  const api = useMemo(() => props.api ?? createAssetsStoryboardApi({ getAccessToken: () => getTokenForSession(sessionEpoch) }), [props.api, sessionEpoch]);
  const scopeKey = JSON.stringify([sessionEpoch, props.scope.workspaceId, props.scope.projectId, props.scope.episodeId, props.initialScriptVersionId, props.initialScriptId]);
  return <AssetWorkspaceSession key={scopeKey} {...props} api={api} sessionEpoch={sessionEpoch} />;
}

function AssetWorkspaceSession({ scope, view = "library", assetId, projectName, api, onNavigate, initialScriptVersionId, initialScriptId, initialDrawing, productionOpen, episodeBindings, onReviewScripts, episodeActions, onOpenShot, sessionEpoch }: AssetsWorkspaceProps & { api: AssetsStoryboardPort; sessionEpoch: string }) {
  const projectFlow = useOptionalProjectFlow();
  const [localNavigation, setLocalNavigation] = useState<{ readonly source: AssetView; readonly target: AssetView; readonly assetId?: string; readonly productionOpen?: boolean }>();
  const activeView = localNavigation?.source === view ? localNavigation.target : view;
  const inProduction = (localNavigation?.source === view ? localNavigation.productionOpen : productionOpen) === true;
  const artworkView = activeView === "turnaround" || activeView === "expressions";
  const targetAssetId = localNavigation?.source === view ? localNavigation.assetId ?? assetId : assetId;
  const detailView = ["editor", "turnaround", "expressions"].includes(activeView);
  const exactDetail = detailView && Boolean(targetAssetId) && typeof api.getAsset === "function";
  const detailKey = JSON.stringify([scope.workspaceId, scope.projectId ?? null, targetAssetId ?? null]);
  const [detail, setDetail] = useState<{ key: string; loading: boolean; asset?: AssetItem; error?: unknown }>();
  const loadSequence = useRef(0);
  const loadAbort = useRef<AbortController | undefined>(undefined);
  const { t: handoff } = useProductionHandoffTranslation();
  const { t: generationText } = useAssetGenerationTranslation();
  const { t: turnText } = useTurnaroundTranslation();
  const { t: castingText } = useProductionText();
  const { t: editorText } = useAssetEditorTranslation();
  const { t: extractionText } = useAssetExtractionTranslation();
  const [sourceError, setSourceError] = useState<{ message: string; requestId?: string; assetId?: string; creditCapability?: AssetImageCapability }>();
  const [pendingRecovery, setPendingRecovery] = useState<{ key: string; operation?: PendingAssetSubmission }>();
  const [taskStorageUnavailable, setTaskStorageUnavailable] = useState(false);
  const [draftBlocked, setDraftBlocked] = useState(false), [draftReset, setDraftReset] = useState(0), [discardConfirm, setDiscardConfirm] = useState(false);
  const operationLatch = useRef(false);
  const [context, setContext] = useState<SessionContext>();
  const [assets, setAssets] = useState<readonly AssetItem[]>();
  const [nextToken, setNextToken] = useState<string | null>(null);
  const { t: libraryText } = useAssetLibraryTranslation();
  const browseKey = JSON.stringify(["asset-library", sessionEpoch, scope.workspaceId, scope.projectId, scope.episodeId]);
  const [browse] = useState(() => view === "library" ? recallLibrary(browseKey) : { query: {}, offset: 0, focusAsset: undefined });
  const [activeQuery, setActiveQuery] = useState<AssetListQuery>(browse.query);
  const [libraryOffset, setLibraryOffset] = useState(browse.offset);
  const [libraryPageSize, setLibraryPageSize] = useState(("pageSize" in browse && browse.pageSize) || LIBRARY_PAGE_SIZE);
  const [libraryTotal, setLibraryTotal] = useState(0);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [permission, setPermission] = useState<{ asset: AssetItem; seed?: PermissionDraft }>();
  const [search, setSearch] = useState(""); const [type, setType] = useState<AssetType | "">(""); const [rights, setRights] = useState<RightsStatus | "">("");
  const [error, setError] = useState<unknown>(); const [forbidden, setForbidden] = useState<AssetsStoryboardApiError>(); const [conflict, setConflict] = useState<AssetsStoryboardApiError>();
  const [activeAction, setActiveAction] = useState<string>();
  const receiptSequence = useRef(0);
  const busy = activeAction !== undefined;
  const [task, setTask] = useState<TaskReceipt>(); const [taskOwnerId, setTaskOwnerId] = useState<string>(); const [message, setMessage] = useState("");
  const load = useCallback(async (query = activeQuery, append = false, offset = libraryOffset, size = libraryPageSize) => {
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    const sequence = ++loadSequence.current;
    const active = () => !controller.signal.aborted && sequence === loadSequence.current;
    setError(undefined); setForbidden(undefined);
    if (activeView === "library") setLibraryLoading(true);
    if (exactDetail) setDetail((current) => current?.key === detailKey ? { ...current, loading: true, error: undefined } : { key: detailKey, loading: true });
    try {
      const session = await api.getSessionContext(scope, controller.signal);
      if (!active()) return;
      if (!session.permissions.includes("asset.view")) { setForbidden(new AssetsStoryboardApiError(403, "PERMISSION_DENIED", "没有资产查看权限")); setAssets([]); setDetail(undefined); return; }
      setContext(session);
      if (activeView === "extract") { setAssets([]); return; }
      if (exactDetail && targetAssetId && api.getAsset) {
        const asset = await api.getAsset(scope, targetAssetId, controller.signal);
        if (!active()) return;
        setDetail({ key: detailKey, loading: false, asset }); setAssets((current) => current ?? []);
        return asset;
      }
      const pageQuery = {
        ...query,
        pageToken: activeView === "library" ? String(offset) : append ? nextToken ?? undefined : undefined,
        pageSize: activeView === "library" ? size : undefined,
        marketItemId: activeView === "market-detail" ? targetAssetId : undefined,
      };
      let result = activeView === "market" || activeView === "market-detail" ? await api.listMarketAssets(scope, pageQuery, controller.signal) : await api.listAssets(scope, pageQuery, controller.signal);
      if (!active()) return;
      if (activeView === "library") {
        let total = result.total ?? offset + result.items.length + (result.nextToken ? 1 : 0);
        const lastOffset = Math.max(0, Math.floor((total - 1) / size) * size);
        if (offset > lastOffset) {
          result = await api.listAssets(scope, { ...pageQuery, pageToken: String(lastOffset) }, controller.signal);
          if (!active()) return;
          setLibraryOffset(lastOffset);
          rememberLibrary(browseKey, { query, offset: lastOffset, pageSize: size });
          total = result.total ?? lastOffset + result.items.length;
        }
        setLibraryTotal(total);
      }
      setAssets((current) => append && current ? [...current, ...result.items] : result.items); setNextToken(result.nextToken);
      if (targetAssetId && detailView) return result.items.find((item) => item.id === targetAssetId);
    } catch (cause) {
      if (!active()) return;
      if (isForbidden(cause)) { setForbidden(cause as AssetsStoryboardApiError); setAssets([]); setDetail(undefined); setContext(undefined); }
      else if (exactDetail) setDetail((current) => ({ key: detailKey, loading: false, asset: current?.key === detailKey ? current.asset : undefined, error: cause }));
      else setError(cause);
    } finally { if (active() && activeView === "library") setLibraryLoading(false); }
  }, [browseKey, libraryOffset, libraryPageSize, activeQuery, activeView, api, detailKey, detailView, exactDetail, targetAssetId, nextToken, scope]);
  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => { window.clearTimeout(timer); loadAbort.current?.abort(); loadSequence.current += 1; };
  }, [api, scope.workspaceId, scope.projectId, activeView, targetAssetId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!task) return;
    const needsDetail = (task.outputAssetIds === undefined || task.capability === "image_generation") && task.detailUnavailable !== false;
    if (!needsDetail && !["queued", "running", "retrying", "cancelling"].includes(task.status)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api.getGenerationTask(scope, task, controller.signal)
        .then((current) => {
          if (controller.signal.aborted || current.taskId !== task.taskId) return;
          setTask((previous) => {
            if (previous?.taskId !== task.taskId) return previous;
            if (taskOwnerId && current.creator?.sourceAssetId && current.creator.sourceAssetId !== taskOwnerId) return undefined;
            return { ...current, submissionKey: task.submissionKey, detailUnavailable: false };
          });
        })
        .catch((cause) => {
          if (controller.signal.aborted) return;
          if (task.capability !== "image_generation") setError(cause);
          setTask((previous) => previous?.taskId === task.taskId ? { ...previous, detailUnavailable: true } : previous);
        });
    }, needsDetail && !task.detailUnavailable ? 0 : 2_000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [api, scope, task, taskOwnerId]);
  const impactPermissions = projectFlow && projectFlow.data.project.id === scope.projectId && projectFlow.data.workspaceId === scope.workspaceId
    ? projectFlow.data.permissions : context?.permissions ?? [];
  const canManage = context?.permissions.includes("asset.manage") ?? false;
  const source = useFrozenScriptSource(api, scope, Boolean(context) && (activeView === "extract" || activeView === "library"), initialScriptVersionId, initialScriptId);
  const sourceProps = { source, episodes: episodeBindings, onReview: onReviewScripts, canManage: source.canManage ?? canManage, busy };
  const currentAsset = exactDetail
    ? detail?.key === detailKey ? detail.asset : undefined
    : targetAssetId ? assets?.find((item) => item.id === targetAssetId)
    : (activeView === "market-detail" || activeView === "turnaround" || activeView === "expressions" ? assets?.[0] : undefined);
  const taskStorageKey = context && currentAsset ? assetTaskRecoveryKey(context.user.id, scope.workspaceId, scope.projectId ?? currentAsset.projectId ?? "", currentAsset.id, sessionEpoch) : undefined;
  const currentAssetId = currentAsset?.id;
  const restoredSubmission = useMemo(() => {
    const saved = taskStorageKey ? readPendingAssetSubmission(taskStorageKey) : undefined;
    return saved?.targetId === currentAssetId ? saved : undefined;
  }, [taskStorageKey, currentAssetId]);
  const pendingSubmission = pendingRecovery?.key === taskStorageKey ? pendingRecovery?.operation : restoredSubmission;
  const [receiptCheck, setReceiptCheck] = useState<{ id: string; missing: boolean }>();
  const [receiptRevision, recheckReceipt] = useState(0);
  const missingReceipt = Boolean(pendingSubmission && receiptCheck?.id === pendingSubmission.idempotencyKey && receiptCheck.missing);
  const editingLocked = Boolean(pendingSubmission && !missingReceipt);
  const protection = useDraftProtection(draftBlocked || busy || editingLocked);
  const projectId = scope.projectId ?? currentAsset?.projectId;
  const [historyReload, setHistoryReload] = useState(0);
  const [characterHistory, setCharacterHistory] = useState<{ key: string; state: "ready" | "failed" }>();
  const fetchImageHistory = detailView && Boolean(currentAsset && currentAsset.type !== "voice") && typeof api.getLatestCharacterImage === "function";
  const historyKey = JSON.stringify([taskStorageKey, historyReload]);
  const choices = useAssetImageChoices({ ...scope, projectId }, currentAssetId);
  const modelFor = (action: keyof typeof assetImageCapabilities) => pendingSubmission?.action === action
    ? pendingSubmission.aiOptions?.model : choices[action].value.model;
  const models = useAssetImageModels(api, scope.workspaceId, detailView && currentAsset && currentAsset.type !== "voice" ? projectId : undefined,
    modelFor("generateReferenceImage"), modelFor("generateTurnaround"), modelFor("generateExpressions"));
  const assetError = sourceError?.assetId && sourceError.assetId === currentAssetId ? sourceError : undefined;
  const generation: AssetImageControls = {
    models, choices, activeAction, pending: Boolean(pendingSubmission),
    referenceSubmission: pendingSubmission?.action === "generateReferenceImage" ? {
      key: pendingSubmission.idempotencyKey,
      state: activeAction === "generateReferenceImage" ? "sending" : "unconfirmed",
      sourceVersionId: typeof pendingSubmission.payload.sourceVersionId === "string" ? pendingSubmission.payload.sourceVersionId : undefined,
      prompt: typeof pendingSubmission.payload.approvedPrompt === "string" ? pendingSubmission.payload.approvedPrompt : undefined,
    } : undefined,
    history: fetchImageHistory && (characterHistory?.key !== historyKey || characterHistory.state === "failed") ? {
      state: characterHistory?.key === historyKey ? "failed" : "checking", retry: () => setHistoryReload((n) => n + 1),
    } : undefined,
    rejection: assetError?.creditCapability ? undefined : assetError?.message,
    creditRejection: assetError?.creditCapability,
    getCreditBalance: api.getGenerationCreditBalance,
  };
  const assetRevision = currentAsset?.version;
  const { consume: consumeRecovered } = useActionAiOptions(scope.workspaceId, projectId, "image",
    JSON.stringify([pendingSubmission?.episodeId, pendingSubmission?.targetId, pendingSubmission?.action]));
  useEffect(() => {
    if (busy || !taskStorageKey || !projectId || !pendingSubmission || pendingSubmission.action === "adoptGenerationOutput" || !api.getAssetGenerationReceipt) return;
    const original = pendingSubmission;
    const version = original.payload.sourceVersionId;
    if (typeof version !== "string") return;
    const controller = new AbortController();
    const lookupScope = { workspaceId: scope.workspaceId, projectId };
    const capability = assetImageCapabilities[pendingSubmission.action];
    void api.getAssetGenerationReceipt(lookupScope, original.targetId, version, original.idempotencyKey, controller.signal).then((receipt) => {
      if (controller.signal.aborted) return;
      if (!receipt) {
        if (assetRevision !== undefined && original.version !== assetRevision) {
          setTaskStorageUnavailable(!clearPendingAssetSubmission(taskStorageKey));
          setPendingRecovery({ key: taskStorageKey });
        } else setReceiptCheck({ id: original.idempotencyKey, missing: true });
        return;
      }
      const recovered = { ...receipt, projectId, sourceVersionId: version, capability, submissionKey: original.idempotencyKey,
        submittedPrompt: typeof original.payload.approvedPrompt === "string" ? original.payload.approvedPrompt : undefined };
      if (original.aiOptions && original.episodeId !== undefined) consumeRecovered(original.aiOptions);
      receiptSequence.current += 1;
      setTask(recovered); setTaskOwnerId(original.targetId);
      setCharacterHistory({ key: historyKey, state: "ready" });
      if (rememberAssetTask(taskStorageKey, recovered)) {
        setTaskStorageUnavailable(!clearPendingAssetSubmission(taskStorageKey));
        setPendingRecovery({ key: taskStorageKey });
      } else setTaskStorageUnavailable(true);
    }).catch(() => { if (!controller.signal.aborted) setReceiptCheck({ id: original.idempotencyKey, missing: false }); });
    return () => controller.abort();
  }, [api, assetRevision, busy, pendingSubmission, projectId, receiptRevision, scope.workspaceId, taskStorageKey, historyKey, consumeRecovered]);
  useEffect(() => {
    if (!taskStorageKey || !currentAssetId || !projectId) return;
    const retained = readAssetTask(taskStorageKey);
    if (!retained && !fetchImageHistory) return;
    const controller = new AbortController();
    const sequence = receiptSequence.current;
    const current = () => !controller.signal.aborted && receiptSequence.current === sequence;
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      const lookupScope = { workspaceId: scope.workspaceId, projectId };
      try {
        let receipt: TaskReceipt | null | undefined;
        let historyState: "ready" | "failed" = "ready";
        const saved = retained?.projectId === projectId ? retained : undefined;
        if (fetchImageHistory && api.getLatestCharacterImage) {
          try { receipt = await api.getLatestCharacterImage(lookupScope, currentAssetId, controller.signal); }
          catch (cause) {
            if (!saved || isForbidden(cause) || !current()) throw cause;
            historyState = "failed";
          }
        }
        if (saved && (!fetchImageHistory || historyState === "failed")) receipt = await api.getGenerationTask(lookupScope, saved, controller.signal);
        if (!current()) return;
        const matchedReceipt = receipt && (!receipt.projectId || receipt.projectId === projectId)
          && (!receipt.creator?.sourceAssetId || receipt.creator.sourceAssetId === currentAssetId) ? receipt : undefined;
        setTaskOwnerId(currentAssetId);
        setTask((previous) => matchedReceipt && previous?.taskId === matchedReceipt.taskId ? previous : matchedReceipt);
        if (fetchImageHistory) setCharacterHistory({ key: historyKey, state: historyState });
      } catch (cause) {
        if (!current()) return;
        if (fetchImageHistory) setCharacterHistory({ key: historyKey, state: "failed" });
        else setError(cause);
      }
    });
    return () => controller.abort();
  }, [api, taskStorageKey, currentAssetId, projectId, scope.workspaceId, fetchImageHistory, historyKey]);
  useEffect(() => {
    if (!taskStorageKey || !task || !currentAsset || currentAsset.id !== taskOwnerId) return;
    let active = true;
    const saved = rememberAssetTask(taskStorageKey, { ...task, projectId: task.projectId ?? scope.projectId ?? currentAsset.projectId });
    void Promise.resolve().then(() => { if (active) setTaskStorageUnavailable(!saved); });
    return () => { active = false; };
  }, [taskStorageKey, task, taskOwnerId, currentAsset, scope.projectId]);
  const showView = (next: AssetView, id?: string, production?: boolean) => {
    if (!scope.projectId && (next === "turnaround" || next === "expressions")) {
      setLocalNavigation({ source: view, target: next, assetId: id, productionOpen: production });
    } else {
      setLocalNavigation(undefined);
      if (onNavigate) onNavigate(next, id, production);
      else setLocalNavigation({ source: view, target: next, assetId: id, productionOpen: production });
    }
  };
  const navigate = (next: AssetView, id?: string, production?: boolean) => { if (protection.canNavigate()) showView(next, id, production); };
  const run = async (action: string, payload: Record<string, unknown> = {},
    target: Pick<AssetItem, "id" | "projectId"> & Partial<Pick<AssetItem, "version">> | undefined = currentAsset, version = target?.version,
    { original, submissionKey, aiOptions, keepEditor }: { keepEditor?: boolean; original?: PendingAssetSubmission; submissionKey?: string; aiOptions?: Readonly<Partial<AiOptions>> } = {}) => {
    if (operationLatch.current || pendingSubmission && original !== pendingSubmission && (!missingReceipt || isRecoverableAssetAction(action))) return;
    const ownerProjectId = !scope.projectId && target?.projectId ? { ownerProjectId: target.projectId } : {};
    const expectedQuote = isRecoverableAssetAction(action) && action !== "adoptGenerationOutput"
      ? generationQuote(models.offer(assetImageCapabilities[action])) : undefined;
    const commandPayload = original?.payload ?? { ...payload, ...ownerProjectId, ...(expectedQuote ? { expectedQuote } : {}) };
    const storageKey = context && target ? assetTaskRecoveryKey(context.user.id, scope.workspaceId, scope.projectId ?? target.projectId ?? "", target.id, sessionEpoch) : undefined;
    let retained = original;
    if (isRecoverableAssetAction(action)) {
      if (!storageKey || !target || version === undefined || !Number.isSafeInteger(version) || version < 1) {
        setError(new Error(generationText("sourceMissing"))); return;
      }
      retained ??= { action, payload: commandPayload, targetId: target.id, projectId: target.projectId, version, idempotencyKey: submissionKey ?? `asset-action:${crypto.randomUUID()}`,
        ...(action === "adoptGenerationOutput" ? {} : { aiOptions: choices[action].value, episodeId: scope.episodeId ?? null }) };
      if (!rememberPendingAssetSubmission(storageKey, retained)) {
        setError(new Error(generationText("recoveryStorageUnavailable"))); return;
      }
      setPendingRecovery({ key: storageKey, operation: retained });
    }
    operationLatch.current = true; setActiveAction(action); setError(undefined); setSourceError(undefined); setConflict(undefined); setMessage("");
    try {
      const result = await api.assetAction(scope, { action: action as never, targetId: retained?.targetId ?? target?.id, version: retained?.version ?? version, payload: commandPayload,
        ...(retained ? { idempotencyKey: retained.idempotencyKey, aiOptions: retained.aiOptions } : { aiOptions }) });
      if (retained && (action === "adoptGenerationOutput" ? result.asset?.id !== retained.targetId : !result.task?.taskId)) throw new Error(generationText("uncertain"));
      if (retained?.aiOptions && retained.action !== "adoptGenerationOutput" && retained.episodeId !== undefined) {
        if (original) consumeRecovered(retained.aiOptions);
        else choices[retained.action].consume(retained.aiOptions);
      }
      let receiptSaved = true;
      if (result.task) {
        const receipt = { ...result.task, projectId: result.task.projectId ?? scope.projectId ?? retained?.projectId ?? target?.projectId,
          ...(retained && retained.action !== "adoptGenerationOutput" ? {
            capability: result.task.capability ?? assetImageCapabilities[retained.action],
            submissionKey: retained.idempotencyKey,
            sourceVersionId: result.task.sourceVersionId ?? (typeof retained.payload.sourceVersionId === "string" ? retained.payload.sourceVersionId : undefined),
            submittedPrompt: typeof retained.payload.approvedPrompt === "string" ? retained.payload.approvedPrompt : result.task.submittedPrompt,
          } : {}) };
        receiptSequence.current += 1;
        setTask(receipt); setTaskOwnerId(retained?.targetId ?? target?.id);
        if (retained && storageKey) receiptSaved = rememberAssetTask(storageKey, receipt);
      }
      if (retained && storageKey) {
        if (receiptSaved) { const cleared = clearPendingAssetSubmission(storageKey); setPendingRecovery({ key: storageKey }); setTaskStorageUnavailable(!cleared); }
        else { setTaskStorageUnavailable(true); setMessage(generationText("receiptStorageUnavailable")); }
      }
      if (result.asset && !keepEditor && ["createAsset", "updateAsset", "createVersion", "saveRights", "restoreVersion", "setPrimaryVersion", "adoptGenerationOutput"].includes(action)) {
        if (context) clearProductionDraft(productionDraftSlot({ actorId: context.user.id, workspaceId: context.workspace.id, projectId: scope.projectId ?? result.asset.projectId ?? null }, "asset",
          artworkView ? `turnaround:${result.asset.id}` : result.asset.id));
        setDraftReset((value) => value + 1); setDraftBlocked(false);
      }
      if (result.asset) {
        const saved = result.asset;
        if (exactDetail && saved.id === targetAssetId) setDetail({ key: detailKey, loading: false, asset: saved });
        setAssets((items) => items?.map((item) => item.id === saved.id ? saved : item));
      }
      if (activeView === "editor" && action === "updateAsset" && result.asset) setMessage(editorText("saved", { name: result.asset.name }));
      else if (activeView === "editor" && action === "restoreVersion" && result.asset) {
        const restored = currentAsset?.versions.find((version) => version.id === payload.versionId);
        if (restored) setMessage(editorText("restored", { number: restored.versionNo }));
      }
      else if (result.message && receiptSaved) setMessage(result.message);
      if (!result.task || !retained || retained.action === "adoptGenerationOutput") await load();
      return result;
    } catch (cause) {
      const rejected = cause instanceof AssetsStoryboardApiError && typeof cause.details === "object" && cause.details !== null
        && "submissionState" in cause.details && cause.details.submissionState === "rejected";
      const uncertain = !rejected && (!(cause instanceof AssetsStoryboardApiError) || cause.status === null || cause.status >= 500 || cause.status === 408);
      if (retained && storageKey && !uncertain) { clearPendingAssetSubmission(storageKey); setPendingRecovery({ key: storageKey }); }
      if (retained && retained.action !== "adoptGenerationOutput" && cause instanceof AssetsStoryboardApiError && cause.code === "GENERATION_INSUFFICIENT_CREDITS") {
        setSourceError({ message: generationText("insufficient"), assetId: retained.targetId, creditCapability: assetImageCapabilities[retained.action] });
      } else if (retained && cause instanceof AssetsStoryboardApiError && cause.code === "GENERATION_QUOTE_CHANGED") {
        models.recheck();
        setSourceError({ message: generationText("quoteChanged"), assetId: retained.targetId });
      } else if (retained && cause instanceof AssetsStoryboardApiError && cause.code === "ASSET_GENERATION_PREVIEW_CHANGED") {
        models.recheck();
        setSourceError({ message: generationText("reviewChanged"), assetId: retained.targetId });
      } else if (retained && !uncertain && (rejected || cause instanceof AssetsStoryboardApiError && /^(MODEL_|GENERATION_(NATIVE_|MODEL_|PROVIDER_))/.test(cause.code))) {
        models.recheck();
        setSourceError({ message: generationText("notSubmitted"), assetId: target?.id, requestId: errorRequestId(cause) });
      } else if (retained && uncertain) {
        setReceiptCheck(undefined);
      } else if (action === "resolveAppearance") {
        setSourceError({ message: castingText(cause instanceof AssetsStoryboardApiError && cause.code === "EPISODE_CASTING_IN_USE" ? "castPinned" : "castRetry") });
      } else if (action === "extractAssets" || action === "createAsset") {
        const code = cause instanceof AssetsStoryboardApiError ? cause.code : "";
        const stale = code === "FROZEN_SCRIPT_VERSION_ID_INVALID" || code === "FROZEN_SCRIPT_VERSION_NOT_FOUND";
        const messages = { NO_EXTRACTABLE_ASSETS: "noAssets", NARRATION_REQUIRES_INTERPRETATION: "reading", SEMANTIC_EXTRACTION_MODEL_FAILED: "modelFailed", SEMANTIC_EXTRACTION_IN_PROGRESS: "inProgress", PERMISSION_DENIED: "manageDenied" } as const;
        setSourceError({ message: extractionText(stale ? "stale" : messages[code as keyof typeof messages] ?? "submitFailed"), requestId: errorRequestId(cause) });
        if (stale) source.reload();
      } else if (isForbidden(cause)) { setForbidden(cause as AssetsStoryboardApiError); setAssets([]); setContext(undefined); } else if (isConflict(cause)) setConflict(cause as AssetsStoryboardApiError); else setError(cause);
      return undefined;
    } finally { operationLatch.current = false; setActiveAction(undefined); }
  };
  const ownerProject = !scope.projectId || currentAsset?.projectId === scope.projectId;
  const openReference = inProduction && activeView === "editor" && canManage && ownerProject &&
    Boolean(currentAsset && !currentAsset.jointSpeech && currentAsset.type !== "voice");
  const editorHeading = openReference && currentAsset
    ? [editorText("referenceTitle", { name: currentAsset.name }), editorText("referenceIntro")]
    : currentAsset
    ? [currentAsset.name + " · " + editorText(currentAsset.type + "Title"), editorText(currentAsset.type + "Intro")]
    : [editorText("generic"), editorText("genericIntro")];
  const jointSpeech = currentAsset?.jointSpeech;
  const title = artworkView
    ? [currentAsset ? turnText(jointSpeech ? "jointTitle" : "title", { name: currentAsset.name }) : turnText("genericTitle"), jointSpeech ? "" : turnText("intro")]
    : activeView === "library" ? [libraryText("title"), libraryText("intro")] : activeView === "editor" ? editorHeading : activeView === "extract" ? [extractionText("title"), extractionText("intro")] : viewTitles[activeView];
  const currentError = error ?? (exactDetail && detail?.key === detailKey ? detail.error : undefined);
  if ((!context || !assets) && !forbidden && !error && !(exactDetail && detail?.key === detailKey && detail.error)) return <LoadingState />;
  if (forbidden) return <main className="min-h-full bg-[#07080C] p-6"><StatePanel title="没有资产查看权限" detail={libraryText("viewDenied")} requestId={forbidden.requestId} tone="danger" /></main>;
  if (exactDetail && (!detail || detail.key !== detailKey || detail.loading && !detail.asset)) return <LoadingState />;
  if (exactDetail && detail?.error && !detail.asset) return <main className="min-h-full bg-[#07080C] p-6"><StatePanel title={generationText("detailFailed")} detail={errorMessage(detail.error)} requestId={errorRequestId(detail.error)} actionLabel={generationText("reloadDetail")} onAction={() => void load()} tone="danger" /></main>;
  if (!context || !assets) return <main className="min-h-full bg-[#07080C] p-6"><StatePanel title={libraryText("loadFail")} detail={undefined} requestId={errorRequestId(error)} actionLabel="重新加载" onAction={() => void load()} tone="danger" /></main>;
  const hasProjectContext = Boolean(scope.projectId);
  const pendingCapability = pendingSubmission && pendingSubmission.action !== "adoptGenerationOutput" ? assetImageCapabilities[pendingSubmission.action] : undefined;
  const actions = activeView === "library" && hasProjectContext && canManage
    ? <button type="button" className="xj-lib-primary" onClick={() => navigate("extract")}>{libraryText("extract")}</button>
    : activeView === "editor" || (artworkView && inProduction) ? <button type="button" className={button} onClick={() => navigate("library")}>{libraryText("returnLibrary")}</button>
    : artworkView && currentAsset ? <button type="button" className={button} onClick={() => navigate("editor", currentAsset.id)}>{turnText("back")}</button> : null;
  const episodeTitle = episodeBindings?.find((entry) => String(entry.episode) === scope.episodeId)?.title;
  const scopeTitle = scope.episodeId && hasProjectContext
    ? [libraryText("episode", { number: scope.episodeId }), episodeTitle].filter(Boolean).join(" · ")
    : libraryText(hasProjectContext ? "currentProject" : "workspace");
  const openFromLibrary = (asset: AssetItem, artwork?: ReviewPhase) => {
    const target = artwork === "turnaround" ? "turnaround" : artwork === "expression" ? "expressions" : "editor";
    navigate(target, asset.id, artwork ? true : undefined);
  };
  const discardEdits = () => {
    if (currentAsset) clearProductionDraft(productionDraftSlot({ actorId: context.user.id, workspaceId: context.workspace.id, projectId: scope.projectId ?? currentAsset.projectId ?? null }, "asset", currentAsset.id));
    setDraftReset((value) => value + 1);
    setDraftBlocked(false);
    setDiscardConfirm(false);
    setConflict(undefined);
  };
  return <WorkspaceShell context={context} title={title[0]} description={title[1]} eyebrow="M04 · ASSET CONTINUITY" libraryHeader={activeView === "library" || activeView === "editor" || artworkView} projectName={projectName ?? context.project?.name} actions={actions}>
    {protection.navigationBlocked && <p role="status" className="mb-4 text-sm text-amber-200">{handoff("unsaved")}</p>}
    {draftBlocked && !artworkView && activeView !== "editor" && <div className="mb-4">
      {discardConfirm ? <><p className="text-xs leading-6 text-amber-200">{handoff("discardConfirm")}</p>
        <button type="button" className={button + " mt-3"} disabled={busy} onClick={discardEdits}>{handoff("discard")}</button>
        <button type="button" className={button + " ml-2 mt-3"} disabled={busy} onClick={() => setDiscardConfirm(false)}>{handoff("keep")}</button></>
        : <button type="button" className={button} disabled={busy} onClick={() => setDiscardConfirm(true)}>{handoff("discard")}</button>}
    </div>}
    {message && <StatePanel title={message} tone="success" />}
    {Boolean(currentError) && <StatePanel title={activeView === "library" ? libraryText("loadFail") : "操作失败"} detail={activeView === "library" ? undefined : errorMessage(currentError)} requestId={errorRequestId(currentError)} actionLabel="重试加载" onAction={() => void load()} tone="danger" />}
    {pendingSubmission && !busy ? <section role="status" className="mb-4 rounded-xl border border-amber-400/30 p-4">
      <p className="text-sm leading-6 text-amber-200">{generationText(!pendingCapability ? "uncertain" : missingReceipt ? "receiptMissing" : receiptCheck?.id === pendingSubmission.idempotencyKey ? "receiptFailed" : "checkingReceipt")}</p>
      {pendingCapability ? <button type="button" className={button + " mt-3"} onClick={() => { setReceiptCheck(undefined); recheckReceipt((value) => value + 1); }}>{generationText("checkReceipt")}</button> : null}
      {(!pendingCapability || missingReceipt && models.supports(pendingCapability)) ? <button type="button" className={button + " ml-2 mt-3"} disabled={draftBlocked} onClick={() => void run(pendingSubmission.action, pendingSubmission.payload, { id: pendingSubmission.targetId, projectId: pendingSubmission.projectId }, pendingSubmission.version, { original: pendingSubmission })}>{generationText(pendingCapability ? "retryOriginal" : "recoverSubmission")}</button> : null}
    </section> : null}
    {taskStorageUnavailable ? <p role="status" className="mb-4 text-xs text-amber-200">{handoff("storageUnavailable")}</p> : null}
    {sourceError && !sourceError.assetId && (activeView === "extract" || activeView === "library") ? <StatePanel title={extractionText("operationFailed")} detail={sourceError.message} requestId={sourceError.requestId} tone="danger" /> : null}
    {activeView === "extract" ? <AssetExtraction {...sourceProps} api={api} scope={scope} task={taskOwnerId ? undefined : task} onLibrary={() => navigate("library")} onOpenAsset={(id) => navigate("editor", id)} onRun={(scriptVersionId, types, interpretNarration, options) =>
      run("extractAssets", { scriptVersionId, assetTypes: types, ...(interpretNarration ? { interpretNarration } : {}) }, undefined, undefined, { aiOptions: options })} /> : null}
    {activeView === "library" && episodeActions}
    {(artworkView || activeView === "editor") && jointSpeech && <section className="xj-turn-panel mb-5">
      <header><h2>{turnText("jointReuse")}</h2></header>
      <div className="xj-turn-body">
        <p>{turnText("jointHint")}</p>
        <div className="xj-turn-choices">
          {jointSpeech.map(({ name, assetId }) => assetId
            ? <button type="button" key={name} onClick={() => navigate("turnaround", assetId)}>{turnText("jointOpen", { name })}</button>
            : <span key={name}>{name}</span>)}
        </div>
      </div>
    </section>}
    {activeView === "library" ? <AssetLibrary key={browseKey} scope={scope} api={api} actorId={context.user.id} onRefresh={() => void load()} scopeTitle={scopeTitle} episode={Boolean(scope.episodeId)} project={hasProjectContext} manage={canManage}
      onConfirm={async (action, payload) => (await run(action, payload, undefined, undefined))?.batch}
      onCast={(asset, scriptVersionId, assetId) => void run("resolveAppearance", { scriptVersionId, assetId }, asset, asset.version)}
      ownerProject={scope.projectId} assets={assets} pageSize={libraryPageSize} total={libraryTotal} offset={libraryOffset} query={activeQuery}
      loading={libraryLoading} busy={busy} storageKey={browseKey}
      onOpenShot={scope.episodeId && hasProjectContext && onOpenShot && context.permissions.includes("shot.view")
        ? (boardId, shotId, asset) => { if (protection.canNavigate()) onOpenShot(boardId, shotId, asset); } : undefined}
      manual={hasProjectContext && canManage ? <ManualAssetCreate key={draftReset} {...sourceProps} onDirty={setDraftBlocked}
        onCreate={(payload) => void run("createAsset", payload, undefined, undefined)} /> : undefined}
      onApply={(query, offset, size = libraryPageSize) => {
        setActiveQuery(query); setLibraryOffset(offset); setLibraryPageSize(size);
        rememberLibrary(browseKey, { query, offset, pageSize: size }); void load(query, false, offset, size);
      }}
      onOpen={openFromLibrary} onRights={(asset) => setPermission({ asset })} /> : null}
    {permission ? <AssetPermissionDialog key={permission.asset.id} initial={permission.asset} seed={permission.seed} api={api} scope={scope}
      editable={canManage && !editingLocked && (!scope.projectId || scope.projectId === permission.asset.projectId)}
      onClose={() => setPermission(undefined)} onSaved={(updated) => {
        setPermission((current) => current ? { ...current, asset: updated } : undefined);
        if (activeView === "editor") {
          if (permission.seed) clearProductionDraft(productionDraftSlot({ actorId: context.user.id, workspaceId: scope.workspaceId, projectId: scope.projectId ?? updated.projectId ?? null }, "asset", updated.id));
          setDraftReset((n) => n+1);
        }
        void load();
      }} /> : null}
    {activeView === "market" ? <>
      <AssetFilters search={search} type={type} rights={rights} onSearch={setSearch} onType={setType} onRights={setRights}
        onApply={() => { const query = { search: search || undefined, assetType: type || undefined, rightsStatus: rights || undefined }; setActiveQuery(query); void load(query); }} />
      {assets.length === 0 ? <StatePanel title="当前范围没有资产" detail="没有符合当前筛选和授权范围的市场素材。" actionLabel="清除筛选"
        onAction={() => { setSearch(""); setType(""); setRights(""); setActiveQuery({}); void load({}); }} />
        : <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">{assets.map((asset) =>
          <AssetCard key={asset.id} asset={asset} selected={false} canManage={false} onSelect={() => undefined} onOpen={() => navigate("market-detail", asset.id)} />)}</section>}
      {nextToken ? <button type="button" className={button + " mt-4"} onClick={() => void load(activeQuery, true)}>加载更多</button> : null}
    </> : null}
    {activeView === "editor" || activeView === "market-detail" ? currentAsset ? <AssetEditor
      key={`${currentAsset.id}:${draftReset}:${openReference}`} api={api} scope={scope} generation={generation} asset={currentAsset} openReference={openReference}
      referenceImpact={activeView === "editor" && currentAsset.type !== "voice" && api.getReferenceImpact && currentAsset.projectId === scope.projectId && scope.projectId
        && impactPermissions.includes("generation.view") && impactPermissions.includes("shot.view")
        ? <AssetReferenceImpact api={api} scope={scope} asset={currentAsset}
          onOpenShot={onOpenShot && (row => { if (protection.canNavigate()) onOpenShot(row.boardId, row.shotId, currentAsset, row.episodeId); })} canGenerate={!editingLocked && !draftBlocked && !busy
          && impactPermissions.includes("shot.manage") && impactPermissions.includes("generation.manage")}/> : undefined}
      draftScope={{ actorId: context.user.id, workspaceId: context.workspace.id, projectId: scope.projectId ?? currentAsset.projectId ?? null }}
      onDirty={setDraftBlocked} ownerProject={ownerProject}
      task={taskOwnerId === currentAsset.id ? task : undefined} canManage={canManage}
      busy={busy || editingLocked || Boolean(exactDetail && detail?.loading)} conflict={conflict} marketDetail={activeView === "market-detail"}
      onReload={() => void load().then((fresh) => { if (fresh) setConflict(undefined); })} onRebased={() => setConflict(undefined)} onDiscard={discardEdits}
      onSave={async (payload, version, openBoard, pendingRights) => {
        const startUrl = window.location.href;
        const saved = await run("updateAsset", payload, currentAsset, version);
        if (saved?.asset?.id !== currentAsset.id || window.location.href !== startUrl || loadAbort.current?.signal.aborted) return;
        if (pendingRights) setPermission({ asset: saved.asset, seed: pendingRights });
        else if (openBoard) showView("turnaround", currentAsset.id);
      }}
      onSaveCard={async (payload, version) => (await run("updateAsset", payload, currentAsset, version, { keepEditor: true }))?.asset}
      onAction={(action, payload, version, key) => run(action, payload, currentAsset, version, { submissionKey: key })}
      onRights={(seed) => setPermission({ asset: currentAsset, seed })} onDerivative={(next) => navigate(next, currentAsset.id)} />
      : <StatePanel title={generationText("detailFailed")} actionLabel={libraryText("returnLibrary")} onAction={() => navigate("library")} /> : null}
    {artworkView ? currentAsset?.type === "character" ? <div className="xj-turn-wrap"><CharacterTurnaroundStudio key={JSON.stringify([context.user.id, scope.workspaceId, currentAsset.id, activeView])} api={api} asset={currentAsset} initialStage={activeView === "expressions" ? "expressions" : inProduction ? "sheet" : initialDrawing}
      scope={{ actorId: context.user.id, workspaceId: scope.workspaceId, projectId: projectId ?? null, episodeId: scope.episodeId }} generation={generation} task={taskOwnerId === currentAsset.id ? task : undefined}
      historyState={!fetchImageHistory ? "ready" : characterHistory?.key === historyKey ? characterHistory.state : "checking"} reloadHistory={() => setHistoryReload((value) => value + 1)}
      canEdit={canManage && (!scope.projectId || currentAsset.projectId === scope.projectId)} busy={busy || editingLocked || Boolean(exactDetail && detail?.loading)} dirty={draftBlocked} reset={draftReset} conflict={Boolean(conflict)}
      onDirty={setDraftBlocked} onReload={() => { setConflict(undefined); void load(); }} onSave={(payload, version) => void run("updateAsset", payload, currentAsset, version)}
      onGenerate={async (action, payload, key) => Boolean(await run(action, payload, currentAsset, currentAsset.version, { submissionKey: key }))} onAdopt={(generatedAssetId) => void run("adoptGenerationOutput", { generatedAssetId })} /></div>
      : <StatePanel title={turnText("unavailable")} actionLabel={turnText("library")} onAction={() => navigate("library")} /> : null}
  </WorkspaceShell>;
}

export type { AssetActionResult };
