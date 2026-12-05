import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Clapperboard, X } from "lucide-react";
import { ModalShell } from "@/components/ui/ModalShell";
import { getSessionEpoch } from "@/utils/auth";
import type { AiOptions } from "@/xingjing_ai/overrides";
import type { CreativeApproval } from "@/xingjing_creative_assistant/api";
import { AssetsStoryboardApiError } from "./api";
import { useBoardText } from "./board-studio-i18n";
import type { AssetsStoryboardPort, ShotItem, TaskReceipt, WorkspaceProjectScope } from "./contracts";
import type { CanvasProductionDraft } from "./creation-canvas-model";
import { SceneStoryboard, storyboardScenes, type ReadingLayout } from "./SceneStoryboard";
import { ShotCreationCanvas } from "./ShotCreationCanvas";
import { ShotDetailsEditor } from "./ShotDetailsEditor";
import { shotInProduction, shotWorkStatus, type ShotTextField } from "./shot-reading";
import { useShotMediaText } from "./shot-media-i18n";
import { useShotProductionText } from "./shot-production-i18n";
import { useShotReviewTranslation } from "./shot-review-i18n";
import { type BoardMedium, type ReferenceMode, type ShotQuote, ShotVisuals } from "./ShotVisuals";
import { StoryboardEpisodePreview } from "./StoryboardEpisodePreview";
import { StoryboardProductionSheet } from "./StoryboardProductionSheet";
import "./storyboard-studio.css";

export type StoryboardPreviewPosition = { id: string; kind: "scene" | "episode" };
export type StudioSurface = "canvas" | "table" | "free";
export type ProductionSheet = "overview" | "batch" | "resume";

interface ShotProductionEntry {
  scopeKey: string;
  candidateId?: string;
  draft?: CanvasProductionDraft;
  serial: number;
}

function productionScope(scope: WorkspaceProjectScope, shot: ShotItem) {
  return JSON.stringify([getSessionEpoch(), scope.workspaceId, scope.projectId, shot.storyboardId, shot.id]);
}

function studioHistoryState() {
  const state: unknown = window.history.state;
  return state && typeof state === "object" ? state as Record<string, unknown> : {};
}

function historyProduction(): ShotProductionEntry | undefined {
  const stored = studioHistoryState().xingjingShotProduction;
  if (!stored || typeof stored !== "object") return;
  const entry = stored as Partial<ShotProductionEntry> & { format?: number };
  if (entry.format !== 1 || typeof entry.scopeKey !== "string" || typeof entry.serial !== "number"
    || !Number.isInteger(entry.serial) || entry.candidateId !== undefined && typeof entry.candidateId !== "string") return;
  const draft = entry.draft;
  if (draft && (draft.media !== "image" && draft.media !== "video" || typeof draft.prompt !== "string" ||
    !Array.isArray(draft.references) || !draft.references.every((ref: unknown) => ref && typeof ref === "object"
      && "assetId" in ref && typeof ref.assetId === "string" && "role" in ref && typeof ref.role === "string") ||
    draft.sourceCandidate && typeof draft.sourceCandidate.id !== "string")) return;
  return { scopeKey: entry.scopeKey, serial: entry.serial, candidateId: entry.candidateId, draft };
}

function rememberProduction(entry?: ShotProductionEntry) {
  try {
    const state = { ...studioHistoryState() };
    if (entry) state.xingjingShotProduction = { ...entry, format: 1 };
    else if (state.xingjingShotProduction) delete state.xingjingShotProduction;
    else return;
    window.history.replaceState(state, "");
  } catch { /* The current panel still works when history storage is restricted. */ }
}

interface StudioProps {
  scope: WorkspaceProjectScope;
  surface: "canvas" | "table";
  layout: ReadingLayout;
  onLayout: (layout: ReadingLayout) => void;
  focusedShotId?: string;
  detailOpen: boolean;
  productionNotice?: ReactNode;
  onFocusShot: (id: string, showProduction: boolean, surface?: StudioSurface, replace?: boolean) => void;
  preferAssetReferences?: boolean;
  preferredAsset?: { id: string; versionId: string };
  previewReturn?: StoryboardPreviewPosition;
  onPreviewReturn: (position?: StoryboardPreviewPosition) => void;
  sheet?: ProductionSheet;
  onSheet: (sheet?: ProductionSheet) => void;
  api: AssetsStoryboardPort;
  shots: readonly ShotItem[];
  order: readonly string[];
  frozen: boolean;
  canManage: boolean;
  canGenerate: boolean;
  canImportMedia?: boolean;
  busy: boolean;
  submittedTask?: TaskReceipt;
  submittedShotId?: string;
  onSaved: (shotNo: string) => void;
  editor?: ShotItem;
  onEdit: (shot?: ShotItem) => void;
  onRefresh: () => void;
  onAudio?: (shot: ShotItem) => void;
  onTimeline?: () => void;
  onMove?: (id: string, delta: number) => void;
  onGenerate: (shot: ShotItem, kind: BoardMedium, mode?: ReferenceMode, quote?: ShotQuote, approval?: CreativeApproval, aiOptions?: Readonly<Partial<AiOptions>>) => Promise<boolean | { href: string }>;
  onSelect: (shot: ShotItem, id: string) => void;
  onAdopt: (shot: ShotItem, taskId: string, assetId: string) => void;
}

export function BoardActionNotice({
  error,
  onReload,
  onQuality,
  onAssets,
}: {
  error: unknown;
  onReload: () => void;
  onQuality: () => void;
  onAssets?: () => void;
}) {
  const { t } = useBoardText();
  const { t: review } = useShotReviewTranslation();
  const { t: product } = useShotProductionText();
  const cause = error instanceof AssetsStoryboardApiError ? error : undefined;
  const code = cause?.code ?? "";
  const stale = code === "VERSION_CONFLICT" || code === "BUDGET_SOURCE_INVALID";
  const needsAssets =
    code.startsWith("GENERATION_INPUT_") || code === "GENERATION_PROVIDER_INPUT_CONTRACT_UNAVAILABLE" || code === "SHOT_VISUAL_INPUTS_CHANGED";
  const quality = code === "QUALITY_GATE_FAILED" || code === "QUALITY_POLICY_REQUIRED";
  let detail = review("actionFailed");
  if (code === "BUDGET_SOURCE_INVALID") detail = product("reviewMismatch");
  else if (stale) detail = t("conflictBody");
  else if (code === "GENERATION_QUOTE_CHANGED") detail = product("quoteChange");
  else if (code.startsWith("STORYBOARD_FROZEN")) detail = t("frozenError");
  else if (code === "QUALITY_GATE_FAILED") detail = t("localGate");
  else if (code === "QUALITY_POLICY_REQUIRED") detail = t("qualityUnavailable");
  else if (code === "SHOT_VISUAL_INPUTS_CHANGED") detail = t("referencesChanged");
  else if (needsAssets) detail = t("refsMissing");
  else if (["GENERATION_INSUFFICIENT_CREDITS", "GENERATION_BILLING_ACCOUNT_MISSING"].includes(code))
    detail = t("credits");
  else if (
    ["SHOT_GENERATION_SUBMISSION_PENDING", "GENERATION_SUBMISSION_VERIFICATION_REQUIRED"].includes(code)
  )
    detail = t("pending");
  else if (code === "SHOT_PROMPT_REQUIRED") detail = t("needsDescription");
  else if (code === "GENERATION_WORKSPACE_CONCURRENCY_LIMIT") detail = t("queueFull");
  else if (cause?.status === 403) detail = t("viewDenied");
  else if (code.startsWith("MODEL_") || code === "GENERATION_PROVIDER_SUBMISSION_UNAVAILABLE")
    detail = t("serviceOff");
  let recovery = onReload;
  let recoveryLabel = t(stale || code.startsWith("STORYBOARD_FROZEN") ? "loadLatest" : "refresh");
  if (quality) {
    recovery = onQuality;
    recoveryLabel = t("checkQuality");
  } else if (needsAssets && onAssets) {
    recovery = onAssets;
    recoveryLabel = t("openAssets");
  }
  return (
    <section
      className="mb-4 rounded-xl border border-amber-300/25 bg-amber-100/[.055] p-4 text-sm leading-6 text-amber-100"
      role="alert"
    >
      <strong>{t(stale ? "conflict" : "couldNot")}</strong>
      <p>{detail}</p>
      <button type="button" className="xj-board-action mt-2" onClick={recovery}>
        {recoveryLabel}
      </button>
      {cause?.requestId && (
        <details className="mt-2 text-xs text-slate-400">
          <summary className="w-fit cursor-pointer">{t("support")}</summary>
          <code className="break-all">{cause.requestId}</code>
        </details>
      )}
    </section>
  );
}

export function StoryboardStudio(props: StudioProps) {
  const { shots, order, scope, api, canManage, canGenerate, busy, surface, sheet, editor } = props;
  const { t, i18n } = useBoardText();
  const { t: review } = useShotReviewTranslation();
  const { t: product } = useShotProductionText();
  const [scenePreview, setScenePreview] = useState<{ key: string; startId?: string }>();
  const [field, setField] = useState<ShotTextField>();
  const { t: mediaText } = useShotMediaText();
  const [production, setProduction] = useState<ShotProductionEntry>();
  useEffect(() => {
    const restoreEntry = () => setProduction(undefined);
    window.addEventListener("popstate", restoreEntry);
    return () => window.removeEventListener("popstate", restoreEntry);
  }, []);
  const serial = useRef(0);
  const scenes = useMemo(() => storyboardScenes(shots), [shots]);
  const shot = shots.find(item => item.id === props.focusedShotId) ?? shots[0];
  const scene = scenes.find(item => item.shots.some(row => row.id === shot.id))!;
  const position = shots.findIndex(item => item.id === shot.id);
  const previewingScene = scenePreview?.key === scene.key;
  const seconds = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 3 });
  const duration = (item: ShotItem) => review("sec", { n: seconds.format(item.durationMs / 1000) });
  const hasActive = shots.some(item => shotInProduction(item) || shotWorkStatus(item) === "unknown");
  const scenePreviewPanel = useRef<HTMLDivElement>(null);
  const focusAfterEdit = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (editor || !focusAfterEdit.current) return;
    document.getElementById(focusAfterEdit.current)?.focus({ preventScroll: true });
    focusAfterEdit.current = undefined;
  }, [editor]);
  const previewStart = previewingScene && scenePreview?.startId;
  useLayoutEffect(() => {
    if (previewStart) scenePreviewPanel.current?.focus({ preventScroll: false });
  }, [previewStart]);
  useEffect(() => {
    if (!hasActive || busy || editor) return;
    const timer = window.setTimeout(props.onRefresh, 4500);
    return () => window.clearTimeout(timer);
  }, [hasActive, busy, editor, props.onRefresh]);

  function focus(item: ShotItem, open = false, display = surface) {
    setScenePreview(undefined);
    if (!open) {
      setProduction(undefined);
      rememberProduction();
    }
    if (!open && props.previewReturn?.kind === "scene") props.onPreviewReturn();
    props.onFocusShot(item.id, open, display);
  }
  function openProduction(item: ShotItem, draft?: CanvasProductionDraft, candidateId = draft?.candidateId) {
    const entry = { scopeKey: productionScope(scope, item), candidateId, draft, serial: ++serial.current };
    focus(item, true);
    rememberProduction(entry);
    setProduction(entry);
  }
  function edit(item: ShotItem, nextField?: ShotTextField) {
    const inline = canManage && !props.frozen ? nextField : undefined;
    setField(inline);
    focusAfterEdit.current = inline ? "story-" + inline + "-" + item.id : "scene-shot-" + item.id;
    focus(item, false, "table");
    props.onEdit(item);
  }
  function editOnCanvas(item: ShotItem) {
    if (editor) return;
    setField("prompt");
    focusAfterEdit.current = "canvas-direction-edit-" + item.id;
    focus(item, false, "canvas");
    props.onEdit(item);
  }
  function openFromPreview(id: string, kind: StoryboardPreviewPosition["kind"]) {
    props.onPreviewReturn({ id, kind });
    setScenePreview(undefined);
    setProduction(undefined);
    props.onSheet();
    props.onFocusShot(id, true);
  }
  function returnToPreview() {
    const origin = props.previewReturn;
    if (!origin) return;
    if (origin.kind === "episode") {
      props.onFocusShot(origin.id, false);
      props.onSheet("resume");
    } else {
      const originalScene = scenes.find(item => item.shots.some(row => row.id === origin.id));
      if (!originalScene) return;
      setScenePreview({ key: originalScene.key, startId: origin.id });
      props.onFocusShot(origin.id, false, "table");
      props.onPreviewReturn();
    }
  }
  const previewReturnButton = props.previewReturn && <button className="xj-board-link" type="button" disabled={busy} onClick={returnToPreview}>
    <ChevronLeft size={15} aria-hidden="true"/>{product(props.previewReturn.kind === "scene" ? "returnToScenePreview" : "returnToEpisodePreview")}
  </button>;
  function shotNavigation(inProduction = false) {
    const locked = busy || !!editor;
    const jump = (item?: ShotItem) => {
      if (!item) return;
      if (inProduction) openProduction(item);
      else focus(item);
    };
    return <div className="xj-studio-navigation">
      <button className="xj-story-icon" type="button" disabled={locked || position < 1} aria-label={t("previous")} title={t("previous")} onClick={() => jump(shots[position - 1])}>
        <ChevronLeft size={16} aria-hidden="true"/></button>
      <select aria-label={product("shotJump")} disabled={locked} value={shot.id} onChange={event => jump(shots.find(item => item.id === event.target.value))}>
        {shots.map(item => <option key={item.id} value={item.id}>{review("shot", { no: item.shotNo })}</option>)}</select>
      <button className="xj-story-icon" type="button" disabled={locked || position >= shots.length - 1} aria-label={t("following")} title={t("following")} onClick={() => jump(shots[position + 1])}>
        <ChevronRight size={16} aria-hidden="true"/></button>
    </div>;
  }
  function closeProduction() {
    setProduction(undefined);
    rememberProduction();
    props.onFocusShot(shot.id, false, surface, true);
  }
  const entry = props.detailOpen ? production ?? historyProduction() : undefined;
  const request = entry?.scopeKey === productionScope(scope, shot) ? entry : undefined;
  const sourceId = request?.draft?.sourceCandidate?.id ?? request?.candidateId;
  const missingSource = sourceId && !shot.candidates.some(item => item.id === sourceId)
    && !shot.generatedCandidates?.some(item => item.id === sourceId);
  const textEditor = field && editor && <ShotDetailsEditor key={editor.id + field} shot={editor} scope={scope} api={api}
    writable={canManage && !props.frozen} field={field} onClose={() => props.onEdit()} onSaved={props.onSaved}/>;
  const preview = previewingScene && <div ref={scenePreviewPanel} className="xj-scene-preview-panel" tabIndex={-1}>
    <p className="xj-scene-preview-note">{product("scenePreviewNote")}</p>
    <StoryboardEpisodePreview key={scene.key} shots={scene.shots} scope={scope} initialShotId={scenePreview?.startId}
      canGenerate={canGenerate} adoptedOnly onOpenShot={id => openFromPreview(id, "scene")}/>
  </div>;
  return <div className="xj-board-studio">
    {surface === "canvas" ? <ShotCreationCanvas scope={scope} shots={shots} shot={shot} api={api} canManage={canManage} onRefresh={props.onRefresh}
      canImportMedia={canManage && !editor && props.canImportMedia}
      directionEditor={editor?.id === shot.id ? textEditor : undefined} onFocusShot={item => { if (!editor) focus(item); }}
      onOpenAudio={!editor && props.onAudio ? () => props.onAudio?.(shot) : undefined}
      onOpenTimeline={!editor ? props.onTimeline : undefined}
      onEditShot={editOnCanvas} onOpenProduction={(item, draft, candidate) => { if (!editor) openProduction(item, draft, candidate); }}/> :
      <>
        <div className="xj-studio-table-nav">{!props.detailOpen && previewReturnButton}{shotNavigation()}</div>
        <SceneStoryboard scenes={scenes} scene={scene} shot={shot} scope={scope} order={order} layout={props.layout} onLayout={props.onLayout}
          busy={busy || !!editor} writable={canManage && !props.frozen} canGenerate={canGenerate} previewing={previewingScene}
          preview={preview} onPreview={() => setScenePreview(previewingScene ? undefined : { key: scene.key })}
          duration={duration} onFocus={item => focus(item)} onEdit={edit} onVisual={(item, id) => openProduction(item, undefined, id)}
          onCanvas={item => focus(item, false, "canvas")} onAudio={props.onAudio} onMove={props.onMove} editingId={editor?.id} field={field}
          editor={textEditor}/>
      </>}
    {editor && !field && <ShotDetailsEditor key={editor.id} shot={editor} scope={scope} api={api} writable={canManage && !props.frozen}
      onClose={() => props.onEdit()} onSaved={props.onSaved}/>}
    {props.detailOpen && !sheet && !editor && <ModalShell open ariaLabel={product("shotProduction", { no: shot.shotNo })}
      closeOnBackdrop={!busy} closeOnEscape={!busy} onClose={closeProduction}
      className="xj-studio-production xj-board-studio" style={{ colorScheme: "dark" }}>
      <header className="xj-studio-production-head"><div><Clapperboard size={18} aria-hidden="true"/><strong>{product("shotVisualsTitle")}</strong>{previewReturnButton}</div>
        {shotNavigation(true)}
        <button className="xj-story-icon" type="button" disabled={busy} aria-label={product("dismissProduction")}
          onClick={closeProduction}><X size={18} aria-hidden="true"/></button></header>
      <div className="xj-studio-production-body" key={shot.id}>
        {props.productionNotice}
        {missingSource ? <div className="xj-board-notice" role="alert">
          <p>{mediaText("invalidSource")}</p>
          <button type="button" onClick={closeProduction}>{product("dismissProduction")}</button>
        </div> : <ShotVisuals key={shot.id + "/" + (request?.serial ?? 0)} scope={scope} api={api} shot={shot}
          canvasDraft={request?.draft} initialCandidateId={request?.candidateId} onRefresh={props.onRefresh} preferAssetReferences={props.preferAssetReferences}
          preferredAsset={props.preferredAsset} busy={busy} canEdit={canManage} canGenerate={canGenerate}
          submittedTask={props.submittedShotId === shot.id ? props.submittedTask : undefined}
          onGenerate={(kind, mode, quote, approval, options) => props.onGenerate(shot, kind, mode, quote, approval, options)}
          onSelect={id => props.onSelect(shot, id)} onAdopt={(taskId, id) => props.onAdopt(shot, taskId, id)}/>}
      </div>
    </ModalShell>}
    {sheet && <StoryboardProductionSheet api={api} scope={{ ...scope, episodeId: shot.episodeId ?? scope.episodeId }}
      boardId={shot.storyboardId} focusId={shot.id} initialBatch={sheet === "batch"} canGenerate={canGenerate}
      initialPreviewShotId={sheet === "resume" ? props.previewReturn?.id : undefined}
      onOpenFromPreview={id => openFromPreview(id, "episode")}
      onClose={changed => { props.onSheet(); if (sheet === "resume") props.onPreviewReturn(); if (changed) props.onRefresh(); }}
      onOpen={id => { props.onSheet(); props.onFocusShot(id, true); }}/>}
  </div>;
}
