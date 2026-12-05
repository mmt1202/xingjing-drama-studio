import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronDown, Expand, Image as ImageIcon, MoreHorizontal, Pencil, RefreshCw, SlidersHorizontal, Video } from "lucide-react";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import { getSessionEpoch } from "@/utils/auth";
import { clearProductionDraft, readProductionDraft, writeProductionDraft } from "./draft-state";
import { generationQuote, type GenerationQuote } from "@/xingjing_generation_center/services";
import { AiActionSettings, useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import type { AiOptions } from "@/xingjing_ai/overrides";
import type { GenerationService } from "@/xingjing_generation_center/services";
import type { AssetsStoryboardPort, ShotItem, TaskReceipt, WorkspaceProjectScope } from "./contracts";
import { useBoardText } from "./board-studio-i18n";
import { useShotReviewTranslation } from "./shot-review-i18n";
import { ProductionInputs } from "@/xingjing_creative_assistant/CreativeInputInspector";
import { bindShotGenerationReceipt, getContinuity, getShotGenerationReceipt, prepareCreativePrompt, saveContinuity, type ContinuityChange, type ContinuityFact, type CreativeApproval, type ShotMediaOperation } from "@/xingjing_creative_assistant/api";
import { useTranslation } from "react-i18next";
import { ReviewedShotImages, ShotReferenceList, useVisualInputs, type PreferredAsset } from "./ShotVisualInputs";
import { ShotContinuityPanel } from "./ShotContinuityPanel";
import { ArtworkViewer } from "./ArtworkViewer";
import { ShotPoster } from "./SceneStoryboard";
import { useShotProductionText } from "./shot-production-i18n";
import type { CanvasProductionDraft } from "./creation-canvas-model";
import { InlineShotProduction } from "./InlineShotProduction";
import { ShotRevisionFields } from "./ShotRevisionFields";
import { ShotCandidateComparison } from "./ShotCandidateComparison";
import { CandidateVideoReview } from "./CandidateVideoReview";
import { comparisonAlignment, reviewKey, reviewPosition, saveReviewPosition, timecode, type ReviewPosition, type SavedReviewMark } from "./candidate-review";
import { useCandidateReviewText } from "./candidate-review-i18n";
import { CreatorMediaImport } from "./CreatorMediaImport";
import { useShotMediaText } from "./shot-media-i18n";
import { activeStatuses, shotInProduction } from "./shot-reading";
import "./shot-media.css";

export { activeStatuses } from "./shot-reading";
export type BoardMedium = "image" | "video";
type ShotPage = "review" | "compose" | "details";
export type ReferenceMode = "description" | "visual";
export type ShotQuote = GenerationQuote;
type Offer = GenerationService | "error" | undefined;

export function useBoardOffer(api: AssetsStoryboardPort, scope: WorkspaceProjectScope, kind: BoardMedium, model: string | undefined,
  revision: number, enabled: boolean, capability = kind === "image" ? "image_generation" : "video_generation"): Offer {
  const { workspaceId, projectId } = scope;
  const key = JSON.stringify([workspaceId, projectId, kind, model, revision, capability]);
  const [offer, setOffer] = useState<{ key: string; value: Offer }>();
  useEffect(() => {
    if (!enabled || !projectId || !api.getGenerationServices) return;
    const controller = new AbortController();
    const put = (value: Offer) => { if (!controller.signal.aborted) setOffer({ key, value }); };
    void api.getGenerationServices({ workspaceId, projectId }, [capability], controller.signal, kind, model).then(
      result => put(result.find(entry => entry.capability === capability) ?? "error"), () => put("error"),
    );
    return () => controller.abort();
  }, [api, workspaceId, projectId, key, kind, model, enabled, capability]);
  return !enabled ? undefined : !projectId || !api.getGenerationServices ? "error" : offer?.key === key ? offer.value : undefined;
}

export function useBoardOffers(api: AssetsStoryboardPort, scope: WorkspaceProjectScope, targetKey: string, enabled = true) {
  const image = useActionAiOptions(scope.workspaceId, scope.projectId, "image", targetKey);
  const video = useActionAiOptions(scope.workspaceId, scope.projectId, "video", targetKey);
  const [revision, setRevision] = useState(0);
  const imageOffer = useBoardOffer(api, scope, "image", image.value.model, revision, enabled && image.readiness === "ready");
  const videoOffer = useBoardOffer(api, scope, "video", video.value.model, revision, enabled && video.readiness === "ready");
  return {
    choices: { image, video },
    forKind: (kind: BoardMedium): Offer => kind === "image" ? imageOffer : videoOffer,
    refresh: () => setRevision((value) => value + 1),
    revision,
  };
}

export function VisualPreview({
  source,
  scope,
  label,
  compact = false,
  video,
  binaryVideo = false,
}: {
  source: string;
  scope: WorkspaceProjectScope;
  label: string;
  compact?: boolean;
  video?: (url: string, onDecodeError: () => void) => React.ReactNode;
  binaryVideo?: boolean;
}) {
  const { t } = useBoardText();
  const { t: product } = useShotProductionText();
  const [enlarged, setEnlarged] = useState(false);
  const [portrait, setPortrait] = useState(false);
  const media = useAuthenticatedMedia({
    source,
    workspaceId: scope.workspaceId,
    projectId: scope.projectId ?? "",
  });
  if (media.error)
    return (
      <div role="status" className="xj-board-notice">
        {t("previewFailed")}{" "}
        <button type="button" onClick={media.retry}>
          {t("retryPreview")}
        </button>
      </div>
    );
  if (!media.url)
    return (
      <p role="status" className="xj-board-notice">
        {t("previewLoad")}
      </p>
    );
  const isVideo = media.mimeType?.startsWith("video/") || binaryVideo && media.mimeType === "application/octet-stream";
  if (video && isVideo) return video(media.url, media.decodeFailed);
  return isVideo ? (
    <video
      className="xj-board-media"
      controls
      preload="metadata"
      aria-label={label}
      onError={media.decodeFailed}
      src={media.url}
    >
      <track kind="captions" />
    </video>
  ) : compact ? <img className="xj-board-media" src={media.url} alt={label} onError={media.decodeFailed} /> :
    <><button type="button" className="xj-shot-zoom" data-portrait={portrait || undefined} aria-label={product("zoom") + " · " + label} onClick={() => setEnlarged(true)}>
      <img className="xj-board-media" src={media.url} alt={label} onError={media.decodeFailed}
        onLoad={({ currentTarget }) => setPortrait(currentTarget.naturalHeight > currentTarget.naturalWidth)}/>
      <span><Expand size={14} aria-hidden="true"/>{product("zoom")}</span>
    </button>{enlarged && <ArtworkViewer url={media.url} title={label} mime={media.mimeType ?? undefined} onClose={() => setEnlarged(false)} />}</>;
}

export function useCurrentTask(api: AssetsStoryboardPort, scope: WorkspaceProjectScope, taskId?: string) {
  const { workspaceId, projectId } = scope;
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ id: string; receipt?: TaskReceipt; failed?: boolean }>();
  useEffect(() => {
    if (!taskId || !projectId) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const read = async () => {
      try {
        const receipt = await api.getGenerationTask(
          { workspaceId, projectId },
          { taskId, projectId, status: "queued" },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setState({ id: taskId, receipt });
        if (activeStatuses.has(receipt.status)) timer = window.setTimeout(() => void read(), 2200);
      } catch {
        if (!controller.signal.aborted) setState({ id: taskId, failed: true });
      }
    };
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [api, workspaceId, projectId, taskId, retry]);
  return { state: state?.id === taskId ? state : undefined, retry: () => setRetry((n) => n + 1) };
}

export function ShotVisuals({
  scope,
  api,
  shot,
  canEdit,
  canGenerate,
  busy,
  submittedTask,
  preferAssetReferences = false,
  preferredAsset,
  canvasDraft,
  initialCandidateId,
  onRefresh,
  onGenerate,
  onAdopt,
  onSelect,
}: {
  scope: WorkspaceProjectScope;
  api: AssetsStoryboardPort;
  shot: ShotItem;
  canEdit: boolean;
  canGenerate: boolean;
  busy: boolean;
  submittedTask?: TaskReceipt;
  preferAssetReferences?: boolean;
  preferredAsset?: PreferredAsset;
  canvasDraft?: CanvasProductionDraft;
  initialCandidateId?: string;
  onRefresh?: () => void;
  onGenerate: (media: BoardMedium, mode?: ReferenceMode, quote?: ShotQuote, approval?: CreativeApproval, aiOptions?: Readonly<Partial<AiOptions>>) => Promise<boolean | { href: string }>;
  onAdopt: (taskId: string, assetId: string) => void;
  onSelect: (id: string) => void;
}) {
  const { t, i18n } = useBoardText();
  const { t: review } = useShotReviewTranslation();
  const { t: product } = useShotProductionText();
  const { t: mediaText } = useShotMediaText();
  const reviewText = useCandidateReviewText();
  const bookmarkKey = reviewKey({ scope, boardId: shot.storyboardId, shotId: shot.id });
  const [savedView] = useState(() => canvasDraft ? undefined : reviewPosition(bookmarkKey));
  const reviewCursor = useRef(savedView);
  const [comparisonStart, setComparisonStart] = useState(savedView?.atMs ?? 0);
  const [reviewing, setReviewing] = useState(savedView?.open ? savedView.candidateId : undefined);
  const [highlightedNote, setHighlightedNote] = useState<string | undefined>(savedView?.noteId);
  const [returnPoint, setReturnPoint] = useState<{ candidateId: string; at: number }>();
  const [reviewNote, setReviewNote] = useState<SavedReviewMark & { sourcePrompt: string }>();
  const revisionPanel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (reviewNote) revisionPanel.current?.focus(); }, [reviewNote]);
  const [kind, setKind] = useState<BoardMedium>(() => canvasDraft?.media
    ?? shot.candidates.find(item => item.id === initialCandidateId)?.mediaType
    ?? shot.generatedCandidates?.find(item => item.id === initialCandidateId)?.mediaType
    ?? (shotInProduction(shot) ? shot.generationMediaType : shot.generationPendingMediaType)
    ?? "image");
  const [page, setPage] = useState<ShotPage>(() => canvasDraft ? "compose" : "review");
  const [editorVisited, setEditorVisited] = useState(Boolean(canvasDraft));
  const [settingsExpanded, setSettingsExpanded] = useState<boolean>();
  const viewHeading = useRef<HTMLHeadingElement>(null);
  const focusOnSwitch = useRef(false);
  function goTo(next: ShotPage) {
    if (next === "compose") setEditorVisited(true);
    if (page === next) return;
    focusOnSwitch.current = true;
    setPage(next);
  }
  useEffect(() => {
    if (!focusOnSwitch.current) return;
    focusOnSwitch.current = false;
    viewHeading.current?.focus({ preventScroll: true });
    viewHeading.current?.closest(".xj-studio-production-body")?.scrollTo({ top: 0 });
  }, [page]);
  const offers = useBoardOffers(api, scope, JSON.stringify([shot.episodeId ?? scope.episodeId, shot.storyboardId, shot.id,
    ...(canvasDraft?.nodeId ? ["canvas", canvasDraft.nodeId] : []), "generateShotMedia"]));
  const mediaChoice = offers.choices[kind];
  const [edit, setEdit] = useState<ShotMediaOperation | undefined>(() => {
    const parent = canvasDraft?.sourceCandidate;
    if (!parent) return;
    return { kind: canvasDraft.media === "image" ? "variant" : parent.mediaType === "image" ? "first_frame" : "extend",
      sourceId: parent.id, sourceTaskId: parent.taskId };
  });
  const revisionTaskId = !canvasDraft && kind === "image" ? edit?.sourceTaskId : undefined;
  const revisionSource = useCurrentTask(api, scope, revisionTaskId);
  const [excludedHistory, setExcludedHistory] = useState<{ task?: string; ids: string[] }>();
  const historyReferences = revisionSource.state?.receipt?.productionTrace?.references ?? [];
  const inheritedAssets = revisionTaskId ? historyReferences.flatMap(ref => ref.id && ref.versionId
    ? [{ assetId: ref.id, versionId: ref.versionId, sourceAssetId: ref.sourceAssetId, role: ref.role ?? "" }] : []) : undefined;
  const attachments = historyReferences.filter(ref => ref.id && !ref.versionId && ref.id !== edit?.sourceId &&
    !(excludedHistory?.task === revisionTaskId && excludedHistory?.ids.includes(ref.id)));
  const inheritancePending = !!revisionTaskId && !revisionSource.state;
  const pinnedReferences = canvasDraft?.references ?? inheritedAssets;
  const baseOffer = offers.forKind(kind);
  const videoOffer = offers.forKind("video");
  const references = shot.assetReferences.some(ref => ref.type !== "voice");
  const baseSupports = baseOffer && baseOffer !== "error" && baseOffer.available ? baseOffer.acceptsReferences : undefined;
  const { t: referenceText } = useTranslation("shotVisualInputs");
  const modeKey = JSON.stringify(["shotReferenceMode", scope.workspaceId, scope.projectId, shot.storyboardId, shot.id, kind]);
  const [modeOverrides, setModeOverrides] = useState<Record<string, ReferenceMode>>({});
  const [requiredOverrides, setRequiredOverrides] = useState<Record<string, string[]>>({});
  let storedMode: string | null = null;
  let storedRequired: string[] = [];
  const requiredKey = modeKey + ":required:" + getSessionEpoch();
  try {
    storedMode = sessionStorage.getItem(modeKey);
    const parsed: unknown = JSON.parse(sessionStorage.getItem(requiredKey) ?? "[]");
    if (Array.isArray(parsed) && parsed.every(value => typeof value === "string")) storedRequired = parsed;
  } catch { /* Use the in-memory overrides. */ }
  const constrained = canvasDraft !== undefined || edit !== undefined;
  const pendingLocked = !!shot.generationSubmissionPending && !shot.generationPendingReplaceable;
  const [checkedReceipt, setCheckedReceipt] = useState<{ taskId: string | null; pendingBinding: boolean }>();
  const [receiptError, setReceiptError] = useState(false);
  const explicitMode = constrained ? pinnedReferences?.length ? "visual" : "description"
    : modeOverrides[modeKey] ?? (storedMode === "visual" || storedMode === "description" ? storedMode : undefined);
  const required = constrained ? [] : requiredOverrides[requiredKey] ?? storedRequired;
  const linkedRequired = required.filter(id => shot.assetReferences.some(ref => ref.id === id && ref.type !== "voice"));
  const setMode = (value: ReferenceMode) => {
    try { sessionStorage.setItem(modeKey, value); } catch { /* Use the in-memory override. */ }
    setModeOverrides(previous => ({ ...previous, [modeKey]: value }));
  };
  const setRequired = (next: string[]) => {
    try { sessionStorage.setItem(requiredKey, JSON.stringify(next)); } catch { /* Use the in-memory override. */ }
    setRequiredOverrides(previous => ({ ...previous, [requiredKey]: next }));
  };
  const checkingReferences = Boolean(!explicitMode && references && baseSupports);
  const inputs = useVisualInputs(scope, shot, Boolean(pinnedReferences?.length) || references && (explicitMode === "visual" || checkingReferences),
    preferredAsset, pinnedReferences, edit?.sourceId);
  const inputMode = constrained ? inputs.selected.length || inputs.missing.length ? "visual" : "description"
    : explicitMode ?? (preferAssetReferences || required.length || inputs.selected.length ? "visual" : "description");
  const firstFrames = inputs.selected.filter(ref => ref.role === "firstFrame");
  const lastFrames = inputs.selected.filter(ref => ref.role === "lastFrame");
  const frameMode = kind === "video" && (edit?.kind === "first_frame" || edit?.kind === "first_last" || firstFrames.length + lastFrames.length > 0);
  const operation: ShotMediaOperation | undefined = frameMode
    ? { ...edit, kind: lastFrames.length ? "first_last" : "first_frame" } : edit;
  const capability = operation ? { variant: "image_edit", region: "image_edit", first_frame: "image_to_video", first_last: "first_last_video", extend: "video_extend", replacement: "video_generation" }[operation.kind] : undefined;
  const editOffer = useBoardOffer(api, scope, kind, mediaChoice.value.model, offers.revision, Boolean(capability) && mediaChoice.readiness === "ready", capability);
  const offer = capability ? editOffer : baseOffer;
  const supportsImages = offer && offer !== "error" && offer.available ? offer.acceptsReferences : undefined;
  const selectedInputs = frameMode ? [...firstFrames, ...lastFrames] : inputs.selected;
  const missingRequired = required.some(id => !inputs.selected.some(item => item.id === id));
  function toggleRequired(id: string) {
    const next = required.includes(id) ? required.filter(item => item !== id) : [...required, id];
    if (next.includes(id) && inputs.excluded.includes(id)) inputs.toggle(id);
    setRequired(next);
  }
  const [choice, setChoice] = useState<string | undefined>(initialCandidateId ?? canvasDraft?.candidateId ?? canvasDraft?.sourceCandidate?.id ?? savedView?.candidateId);
  const restoreComparison = savedView?.compareOpen === true && (!initialCandidateId || initialCandidateId === savedView.candidateId);
  const [compare, setCompare] = useState(restoreComparison);
  const [otherId, setOtherId] = useState<string | undefined>(savedView?.compareId);
  const [syncCompare, setSyncCompare] = useState(restoreComparison);
  const [historyId, setHistoryId] = useState<string>();
  async function reviewInputs<T>(operation: Promise<T>): Promise<T> {
    try {
      return await operation;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "SHOT_VISUAL_INPUTS_CHANGED") {
        inputs.invalidate();
      }
      throw error;
    }
  }
  const [continuityRead, setContinuityRead] = useState(0);
  const [continuityResult, setContinuityResult] = useState<{ key: string; facts?: ContinuityFact[]; version?: number }>();
  const continuityWrite = useRef<{ signature: string; id: string } | undefined>(undefined);
  const { workspaceId, projectId } = scope;
  const continuityKey = JSON.stringify([workspaceId, projectId, shot.storyboardId, shot.id, shot.version, continuityRead]);
  const activeContinuity = continuityResult?.key === continuityKey ? continuityResult : undefined;
  const continuity = activeContinuity?.facts;
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    void getContinuity({ workspaceId, projectId }, shot.storyboardId, shot.id, controller.signal).then(result => {
      if (!controller.signal.aborted) setContinuityResult({ key: continuityKey, ...result });
    }).catch(() => { if (!controller.signal.aborted) setContinuityResult({ key: continuityKey }); });
    return () => controller.abort();
  }, [projectId, workspaceId, shot.id, shot.storyboardId, continuityKey]);
  const creativeScope = projectId ? { workspaceId, projectId } : undefined;
  async function writeContinuity(change: ContinuityChange) {
    if (!creativeScope) throw new Error("Project unavailable");
    const version = activeContinuity?.version ?? shot.version;
    const signature = JSON.stringify([shot.storyboardId, shot.id, version, change]);
    if (continuityWrite.current?.signature !== signature) continuityWrite.current = { signature, id: crypto.randomUUID() };
    const result = await saveContinuity(creativeScope, shot.storyboardId, shot.id, version, change, continuityWrite.current.id);
    continuityWrite.current = undefined;
    setContinuityResult({ key: continuityKey, version, facts: result.facts });
  }
  const taskId = submittedTask?.taskId ?? shot.generationTaskId;
  const taskResult = useCurrentTask(api, scope, taskId);
  const historyResult = useCurrentTask(api, scope, historyId === taskId ? undefined : historyId);
  const historyTask = historyId === taskId ? taskResult : historyResult;
  const [imports, setImports] = useState<NonNullable<ShotItem["generatedCandidates"]>>([]);
  const shotFiles = [...shot.generatedCandidates ?? [], ...imports.filter(c => !shot.generatedCandidates?.some(item => item.id === c.id))];
  const task = taskResult.state?.receipt ?? (submittedTask?.taskId === taskId ? submittedTask : undefined);
  const candidates: { id: string; label: string; selected: boolean; source?: string; thumbnail?: string; taskId?: string; sourceTaskId?: string; mediaType?: BoardMedium }[] = shot.candidates.map(c => {
    const file = shotFiles.find(item => item.id === c.id);
    return {
      id: c.id, label: file?.fileName || t("candidate", { n: c.version }), selected: c.selected,
      source: c.mediaUrl || file?.mediaUrl || c.thumbnailUrl, thumbnail: c.thumbnailUrl,
      sourceTaskId: file?.taskId, mediaType: c.mediaType ?? file?.mediaType,
    };
  });
  const outputs = task?.status === "succeeded" ? (task.outputAssetIds ?? []) : [];
  const generated = [...shotFiles.map(c => ({ id: c.id, source: c.mediaUrl, taskId: c.taskId, mediaType: c.mediaType, fileName: c.fileName })),
    ...outputs.map((id, index) => ({ id, source: task?.outputUrls?.[index], taskId, mediaType: shot.generationMediaType, fileName: undefined }))];
  let ordinal = 0;
  for (const candidate of generated) {
    if (candidate.source && !candidates.some(c => c.id === candidate.id)) {
      candidates.push({ ...candidate, selected: false, label: candidate.fileName ? mediaText("manualFile", { name: candidate.fileName }) : t("output", { n: ++ordinal }) });
    }
  }
  const current =
    candidates.find((c) => c.id === choice) ?? candidates.find((c) => c.selected) ?? candidates.at(-1);
  const produced = task?.status === "succeeded" ? candidates.find(candidate => candidate.source &&
    (outputs.includes(candidate.id) || (candidate.taskId ?? candidate.sourceTaskId) === task.taskId)) : undefined;
  const sourceTaskId = current?.sourceTaskId ?? current?.taskId;
  const productionTrace = historyTask.state?.receipt?.productionTrace;
  const manual = historyTask.state?.receipt?.creatorImport;
  const productionUrl = (id: string) => `/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId ?? "")}/tasks?taskId=${encodeURIComponent(id)}`;
  const others = candidates.filter(item => item.id !== current?.id && item.source);
  const other = others.find(item => item.id === otherId) ?? others[0];
  const videoOthers = others.filter(item => item.mediaType === "video");
  const otherVideo = videoOthers.find(item => item.id === otherId) ?? videoOthers[0];
  const needsLineage = syncCompare && current?.mediaType === "video" && other?.mediaType === "video";
  const traceA = useCurrentTask(api, scope, needsLineage || reviewing && reviewing === current?.id ? sourceTaskId : undefined);
  const traceB = useCurrentTask(api, scope, needsLineage ? other?.sourceTaskId ?? other?.taskId : undefined);
  const alignment = current && other ? comparisonAlignment({ id: current.id, edit: traceA.state?.receipt?.productionTrace?.edit },
    { id: other.id, edit: traceB.state?.receipt?.productionTrace?.edit }) : undefined;
  const resolvingAlignment = needsLineage && Boolean(sourceTaskId && !traceA.state || (other?.sourceTaskId ?? other?.taskId) && !traceB.state);
  const marked = edit?.kind === "replacement" && edit.sourceId === reviewNote?.candidateId ? reviewNote : undefined;
  const markedPrompt = marked ? [marked.sourcePrompt,
    reviewText("editingRange", { time: timecode(marked.atMs), change: marked.change })].filter(Boolean).join("\n") : undefined;
  const originEdit = traceA.state?.receipt?.productionTrace?.edit;
  const reviewedOrigin = originEdit?.kind === "replacement" && originEdit.sourceId && originEdit.reviewNoteId && originEdit.reviewAtMs != null &&
    candidates.some(c => c.id === originEdit.sourceId && c.source)
    ? { id: originEdit.sourceId, noteId: originEdit.reviewNoteId, at: originEdit.reviewAtMs } : undefined;
  function remember(candidateId: string, patch: Partial<ReviewPosition>) {
    if (canvasDraft) return;
    const previous = reviewCursor.current;
    const next = { ...(previous?.candidateId === candidateId ? previous : { candidateId, atMs: 0, open: false }), ...patch };
    reviewCursor.current = next; saveReviewPosition(bookmarkKey, next);
  }
  function openComparison(time: number, id: string, noteId?: string) {
    if (!current) return;
    remember(current.id, { atMs: time, compareId: id, compareOpen: true, noteId });
    setHighlightedNote(noteId);
    setComparisonStart(time); setOtherId(id); setCompare(true); setSyncCompare(true);
    if (page !== "review") goTo("review");
  }
  function reviseMark(note: SavedReviewMark, duration: number) {
    const startMs = note.endMs !== null ? note.atMs : Math.min(Math.max(0, note.atMs - 500), Math.max(0, duration - 1000));
    const endMs = note.endMs ?? Math.min(duration, startMs + 1000);
    const supported = videoOffer && videoOffer !== "error" ? videoOffer.videoOptions?.durations : undefined;
    const length = endMs - startMs;
    const renderDurationMs = supported?.length ? ([...supported].sort((a,b) => a-b).find(seconds => seconds * 1000 >= length) ?? Math.max(...supported)) * 1000 : undefined;
    const sourcePrompt = traceA.state?.receipt?.productionTrace?.prompt?.trim() ||
      [shot.shotSize, shot.cameraMove, shot.prompt?.trim(), shot.productionDirections?.video.trim()].filter(Boolean).join("\n");
    setKind("video"); setReviewNote({ ...note, sourcePrompt });
    setEdit({ kind: "replacement", sourceId: note.candidateId, sourceTaskId: note.taskId, startMs, endMs, renderDurationMs,
      reviewNoteId: note.id, reviewAtMs: note.atMs, preserve: note.preserve });
    goTo("compose");
  }
  const parentCandidate = candidates.find(item => item.id === operation?.sourceId);
  const pinnedImage = frameMode && parentCandidate?.mediaType === "image" ? parentCandidate : undefined;
  const currentGeneratedImage = current?.mediaType === "image" && !!sourceTaskId && !!current.source;
  const chatVariant: ShotMediaOperation | undefined = !operation && !canvasDraft && kind === "image" && currentGeneratedImage
    ? { kind: "variant", sourceId: current.id, sourceTaskId } : undefined;
  const chatVariantOffer = useBoardOffer(api, scope, kind, mediaChoice.value.model, offers.revision,
    !!chatVariant && mediaChoice.readiness === "ready", "image_edit");
  const chatVariantQuote = generationQuote(chatVariantOffer === "error" ? undefined : chatVariantOffer);
  const totalInputs = selectedInputs.length + attachments.length + (operation?.sourceId && operation.kind !== "replacement" ? 1 : 0);
  const maxInputs = offer && offer !== "error" ? offer.maxInputs : undefined;
  let draftIssue: string | undefined;
  if (canvasDraft?.sourceCandidate && canvasDraft.sourceCandidate.mediaType === "video" && kind === "image") draftIssue = "incompatibleSource";
  else if (operation?.sourceId && !(parentCandidate?.source || canvasDraft?.sourceCandidate?.taskId)) draftIssue = "invalidSource";
  else if (operation?.kind === "replacement" && (operation.endMs == null || operation.startMs == null || operation.endMs <= operation.startMs ||
    operation.reviewAtMs != null && (operation.reviewAtMs < operation.startMs || operation.reviewAtMs > operation.endMs))) draftIssue = "reviewIntervalInvalid";
  else if (operation?.kind === "replacement" && operation.renderDurationMs && offer && offer !== "error" && offer.videoOptions?.durations.length &&
    !offer.videoOptions.durations.includes(operation.renderDurationMs / 1000)) draftIssue = "replacementLengthUnsupported";
  else if (inputs.duplicates) draftIssue = "duplicated";
  else if (inputMode === "visual" && inputs.duplicateVisuals) draftIssue = "sameVisual";
  else if (inputMode === "visual" && inputs.missingChoices.length) draftIssue = "chooseAgain";
  else if (frameMode && (firstFrames.length + Number(!!edit?.sourceId) !== 1 || lastFrames.length > 1 || firstFrames.length + lastFrames.length !== inputs.selected.length)) draftIssue = "frameConflict";
  else if (maxInputs != null && totalInputs > maxInputs) draftIssue = "tooMany";
  else if (inputs.selected.some(ref => ref.role === "motion")) draftIssue = "motionUnsupported";
  else if (operation?.kind === "region" && offer && offer !== "error" && !offer.supportsRegionEdit || operation && offer && offer !== "error" && !offer.available) draftIssue = "operationUnavailable";
  const visualReady = !inheritancePending && !revisionSource.state?.failed && !draftIssue && !inputs.missing.length && (!pinnedReferences?.length || !!inputs.state?.rows)
    && (inputMode !== "visual" || Boolean(supportsImages && selectedInputs.length && !missingRequired))
    && (!operation?.sourceId || operation.kind === "replacement" || supportsImages === true) && (!checkingReferences || !!inputs.state);
  const offerDescriptionDraft = !constrained && kind === "image" && !required.length &&
    (references || preferAssetReferences || inputMode === "visual") &&
    (supportsImages === false || !references || (!!inputs.state && !inputs.selected.length));
  const descriptionDraft = kind === "image" && explicitMode === "description";
  const quoteMoney = (minor: number, currency: string) =>
    new Intl.NumberFormat(i18n.resolvedLanguage, { style: "currency", currency }).format(minor / 100);
  const quote =
    offer &&
    offer !== "error" &&
    offer.available &&
    offer.currency &&
    typeof offer.estimatedMinor === "number"
      ? [
          t("hold", { amount: quoteMoney(offer.estimatedMinor, offer.currency) }),
          typeof offer.successfulOutputMinor === "number"
            ? t("charge", { amount: quoteMoney(offer.successfulOutputMinor, offer.currency) })
            : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  const status = task?.status ?? shot.generationStatus;
  const readingTask = Boolean(taskId && !task && !taskResult.state);
  const activeTask = activeStatuses.has(status ?? "");
  const running = activeTask || readingTask;
  const composing = page === "compose" || (!current && !running && !pendingLocked);
  const inspecting = page === "details" && !!current;
  const viewing = !composing && !inspecting;
  const backLabel = product(current?.mediaType === "video" ? "backToVideo" : "backToVisual");
  function compose(media: BoardMedium, nextEdit?: ShotMediaOperation) {
    setKind(media);
    setEdit(nextEdit);
    setSettingsExpanded(undefined);
    goTo("compose");
  }
  const episode = shot.episodeId ?? scope.episodeId;
  const settings = canGenerate && <AiActionSettings workspaceId={workspaceId} projectId={projectId} scopeKey={mediaChoice.key} kind={kind}
    label={[/^\d+$/.test(episode ?? "") && review("episode", { n: episode }), review("shot", { no: shot.shotNo }), t(kind === "image" ? "makeImage" : "makeVideo")].filter(Boolean).join(" · ")}
    value={mediaChoice.value} onChange={mediaChoice.setValue}
    disabled={busy || running}/>;
  const canReview =
    canGenerate &&
    !busy &&
    !running &&
    !taskResult.state?.failed &&
    !pendingLocked &&
    !!quote;
  const canSubmit = canReview && visualReady;
  let blockedKey: string | undefined;
  if (!canGenerate) blockedKey = "cannotGenerate";
  else if (!offer) blockedKey = "checking";
  else if (offer === "error") blockedKey = "checkFailed";
  else if (!offer.available) blockedKey = kind === "image" ? "imageOff" : "videoOff";
  else if (!quote) blockedKey = "noPrice";
  const needsSettings = !!draftIssue || mediaChoice.readiness === "error" || Boolean(canGenerate && blockedKey && blockedKey !== "checking")
    || Boolean(canReview && !visualReady && !inheritancePending && !(checkingReferences && !inputs.state));
  const showSettings = settingsExpanded ?? needsSettings;
  const directReferences = Boolean(!constrained && !frameMode && supportsImages && (inputMode === "visual" || (!explicitMode && !preferAssetReferences)));
  const approvedQuote = generationQuote(offer === "error" ? undefined : offer);
  const productionTarget = [shot.id, kind, canvasDraft?.nodeId, operation?.kind, operation?.sourceId, marked?.id].filter(Boolean).join(":");
  const generationInput = { mediaType: kind, referenceMode: inputMode, storyboardId: shot.storyboardId,
    ...(inputMode === "visual" && { visualInputs: selectedInputs }), mediaOperation: operation };
  const mediaReferences = (ids: string[] = []) => [...new Set([...attachments.map(ref => ref.id!), ...ids])];
  function reviewSlot(media: BoardMedium) {
    return { epoch: getSessionEpoch(), key: offers.choices[media].key + ":pending-review" };
  }
  async function resume() {
    const media = shot.generationPendingMediaType;
    if (!media || !creativeScope || !checkedReceipt?.taskId) return;
    const slot = reviewSlot(media);
    const submitted = readProductionDraft(slot, (value): value is string => typeof value === "string");
    try {
      const result = await bindShotGenerationReceipt(creativeScope, shot.storyboardId, shot.id, checkedReceipt.taskId);
      setCheckedReceipt(result); setReceiptError(false); onRefresh?.();
    } catch { setReceiptError(true); return; }
    if (submitted && submitted.sourceVersion === shot.generationPendingReviewToken) {
      const choice = offers.choices[media];
      if (submitted.value === JSON.stringify(choice.value)) choice.consume(choice.value);
      clearProductionDraft(slot);
    }
  }

  const importSource = composing || parentCandidate?.id === current?.id ? parentCandidate : undefined;
  const importControl = creativeScope && canEdit && !canvasDraft && <details className="xj-shot-import">
    <summary>{mediaText(importSource ? "importRevision" : "importCandidate")}</summary>
    <CreatorMediaImport key={importSource?.id || shot.id} shot={shot} scope={creativeScope} sourceId={importSource?.id}
      mediaType={importSource?.mediaType} disabled={busy} onRefresh={onRefresh}
      onImported={candidate => { setImports(items => [...items, candidate]); setChoice(candidate.id); setHistoryId(undefined); goTo("review"); }}/>
  </details>;
  const returnToVisual = current && <button type="button" className="xj-shot-back" disabled={busy} onClick={() => goTo("review")}>
    <ArrowLeft size={15} aria-hidden="true"/>{backLabel}
  </button>;
  const composerVisual = parentCandidate ?? current;
  const currentTitle = current?.selected
    ? current.mediaType ? mediaText(current.mediaType === "video" ? "pickedVideo" : "pickedImage") : t("selected")
    : product(current?.mediaType === "video" ? "videoCandidate" : "imageCandidate");

  return (
    <>
      {viewing && current && <section className="xj-board-result xj-shot-gallery" aria-label={t("results")}>
            <div className={compare && other ? "xj-shot-stage xj-shot-compare" : "xj-shot-stage"}>{current.source ? (
              <VisualPreview
                key={current.source}
                scope={scope}
                source={current.source}
                binaryVideo={current.mediaType === "video"}
                label={review("shot", { no: shot.shotNo }) + " · " + current.label}
                video={!canvasDraft && current.mediaType !== "image" && projectId ? (url, onDecodeError) => <CandidateVideoReview
                  scope={scope} boardId={shot.storyboardId} shotId={shot.id} candidateId={current.id} url={url} onDecodeError={onDecodeError}
                  label={review("shot", { no: shot.shotNo }) + " · " + current.label} canEdit={canEdit}
                  open={reviewing === current.id} onOpen={(open, atMs) => { setReviewing(open ? current.id : undefined); remember(current.id, { open, atMs }); }}
                  initialAt={savedView?.candidateId === current.id ? savedView.atMs : 0}
                  onPosition={atMs => { if (!syncCompare) remember(current.id, { atMs }); }}
                  comparisonPosition={returnPoint?.candidateId === current.id ? returnPoint : undefined}
                  otherCandidates={videoOthers} otherId={otherVideo?.id} onOther={id => { setOtherId(id); remember(current.id, { compareId: id }); }}
                  highlightedNoteId={highlightedNote}
                  onCompare={(at, id) => { if (otherVideo) openComparison(at, otherVideo.id, id); }}
                  origin={reviewedOrigin ? { at: reviewedOrigin.at, onCompare: () => {
                    const { id, noteId, at: atMs } = reviewedOrigin;
                    remember(id, { open: true, atMs, noteId, compareId: current.id, compareOpen: true });
                    setChoice(id); setReviewing(id); setHighlightedNote(noteId); setHistoryId(undefined);
                    setOtherId(current.id); setComparisonStart(atMs); setCompare(true); setSyncCompare(true);
                  } } : undefined}
                  onRevise={canGenerate && !busy && !running && !pendingLocked ? reviseMark : undefined}/> : undefined}
              />
            ) : (
              <p className="xj-board-notice">{t("missingPreview")}</p>
            )}{compare && other?.source && <div><label>{product("other")} <select aria-label={product("other")} value={other.id} onChange={e => setOtherId(e.target.value)}>
              {others.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
              <VisualPreview key={other.source} scope={scope} source={other.source} binaryVideo={other.mediaType === "video"} label={shot.shotNo + " · " + other.label}/></div>}</div>
            {candidates.length > 1 && <div className="xj-shot-choices">
              <div role="group" aria-label={t("results")} className="xj-shot-filmstrip">
                {candidates.map(c => <button type="button" key={c.id} aria-label={c.label} title={c.label} aria-pressed={current.id === c.id}
                  onClick={() => {
                    if (c.id === current.id) return;
                    setChoice(c.id); setHistoryId(undefined); setCompare(false); setSyncCompare(false);
                    remember(c.id, { open: false, compareOpen: false, noteId: undefined });
                    setReviewing(undefined); setReturnPoint(undefined); setHighlightedNote(undefined);
                  }}>
                  {c.source ? <ShotPoster scope={scope} visual={{ ...c, source: c.source, poster: c.thumbnail || c.source }}/>
                    : <ImageIcon size={16} aria-hidden="true"/>}
                  {c.selected && <Check className="xj-shot-thumb-picked" size={13} aria-hidden="true"/>}
                </button>)}
              </div>
              <div className="xj-shot-compare-actions">
                {!!others.length && <button type="button" className="xj-board-link" aria-pressed={compare}
                  onClick={() => { setCompare(!compare); setSyncCompare(false); }}>{product("compare")}</button>}
                {compare && current.source && other?.source && <button type="button" onClick={() => openComparison(
                  reviewCursor.current?.candidateId === current.id ? reviewCursor.current.atMs : 0, other.id)}>{mediaText("compareSync")}</button>}
              </div>
            </div>}
            <div className="xj-shot-decision">
              <div className="xj-shot-caption">
                <h2 ref={viewHeading} tabIndex={-1}>{current.selected && <Check size={17} aria-hidden="true"/>}{currentTitle}</h2>
                <p>{[candidates.length > 1 && `${candidates.indexOf(current) + 1} / ${candidates.length}`, shot.shotSize, shot.cameraMove].filter(Boolean).join(" · ")}</p>
              </div>
              <div className="xj-shot-decision-actions">
                <button type="button" className="xj-shot-more" aria-label={product("moreActions")} title={product("moreActions")}
                  onClick={() => goTo("details")}><MoreHorizontal size={20} aria-hidden="true"/></button>
                {canGenerate && <button type="button" className={current.selected ? "xj-board-primary" : "xj-board-action"}
                  disabled={busy || running || pendingLocked} onClick={() => {
                    if (canvasDraft) goTo("compose");
                    else if (currentGeneratedImage) compose("image", { kind: "variant", sourceId: current.id, sourceTaskId });
                    else compose(current.mediaType ?? kind);
                  }}><Pencil size={15} aria-hidden="true"/>{canvasDraft ? product(kind === "image" ? "imageBrief" : "videoBrief") :
                    currentGeneratedImage ? mediaText("revise") : product("createAnother")}</button>}
              {!current.selected && (
                <button
                  type="button"
                  className="xj-board-primary"
                  disabled={!canEdit || busy || (!current.source && shot.status === "frozen")}
                  onClick={() => {
                    if (current.taskId) onAdopt(current.taskId, current.id);
                    else onSelect(current.id);
                  }}
                >
                  <Check size={16} aria-hidden="true"/>{current.mediaType ? mediaText(current.mediaType === "image" ? "keyframe" : "adoptVideo") : t("adopt")}
                </button>
              )}
              </div>
            </div>
            {syncCompare && current.source && other?.source && <ShotCandidateComparison key={JSON.stringify([current.id, other.id])} scope={scope}
              first={{ source: current.source, label: current.label, mediaType: current.mediaType }} second={{ source: other.source, label: other.label, mediaType: other.mediaType }}
              initialAtMs={comparisonStart} alignment={alignment}
              resolvingAlignment={resolvingAlignment} onPosition={atMs => remember(current.id, { atMs, compareId: other.id, compareOpen: true })}
              onClose={at => { setSyncCompare(false); if (!canvasDraft) {
                remember(current.id, { atMs: at, compareId: other.id, compareOpen: false }); setReturnPoint({ candidateId: current.id, at });
              } }}/>}
      </section>}
      {inspecting && current && <section className="xj-shot-secondary">
        <header className="xj-shot-pane-heading"><h2 ref={viewHeading} tabIndex={-1}>{product("moreActions")}</h2>{returnToVisual}</header>
        {!canvasDraft && canGenerate && <div className="xj-shot-extra-actions">
          <button className="xj-board-action" type="button" disabled={busy || running || pendingLocked} onClick={() => compose(kind)}>{product("createAnother")}</button>
          {currentGeneratedImage && videoOffer && videoOffer !== "error" && videoOffer.available && videoOffer.acceptsReferences &&
            <button className="xj-board-action" type="button" disabled={busy || running || pendingLocked}
              onClick={() => compose("video", { kind: "first_frame", sourceId: current.id, sourceTaskId })}><Video size={15} aria-hidden="true"/>{product("videoFromImage")}</button>}
          {current.mediaType === "video" && current.source && sourceTaskId && <>
            <button className="xj-board-action" type="button" disabled={busy || running || pendingLocked}
              onClick={() => compose("video", { kind: "extend", sourceId: current.id, sourceTaskId })}>{mediaText("extend")}</button>
            <button className="xj-board-action" type="button" disabled={busy || running || pendingLocked}
              onClick={() => { setReviewNote(undefined); compose("video", { kind: "replacement", sourceId: current.id, sourceTaskId, startMs: 0, endMs: shot.durationMs }); }}>{mediaText("replace")}</button>
          </>}
        </div>}
        {sourceTaskId && projectId ? <div className="xj-shot-record">
          <div><button type="button" className="xj-board-link" aria-expanded={historyId === sourceTaskId} onClick={() => setHistoryId(historyId === sourceTaskId ? undefined : sourceTaskId)}>{product("productionInputs")}</button>
            <a className="xj-board-link" href={productionUrl(sourceTaskId)}>{product("productionRecord")}</a></div>
          {sourceTaskId === task?.taskId && task.billingCurrency && task.actualCostMinor != null && <p>{t("actual", { amount: quoteMoney(task.actualCostMinor, task.billingCurrency) })}</p>}
          {historyId === sourceTaskId && (manual ? <p>{mediaText("manualFile", { name: manual.fileName })} · {mediaText("importedBy", { actor: manual.actorId, date: new Date(manual.importedAt).toLocaleString(i18n.resolvedLanguage) })}</p> : productionTrace
            ? <ProductionInputs preview={{ prompt: productionTrace.prompt, trace: productionTrace }} prompt={productionTrace.prompt} editable={false} onChange={() => undefined}/>
            : <p role="status">{product(historyTask.state ? "inputsUnavailable" : "loadingInputs")}</p>)}
          {historyId === sourceTaskId && others.some(c => c.id === (productionTrace?.edit?.sourceId ?? manual?.sourceId)) && <button className="xj-board-link"
            type="button" onClick={() => { const parent = productionTrace?.edit?.sourceId ?? manual?.sourceId;
              if (parent) openComparison(reviewCursor.current?.candidateId === current.id ? reviewCursor.current.atMs : 0, parent);
            }}>{mediaText("inspectParent")}</button>}
        </div> : <p>{mediaText("noHistory")}</p>}
        {importControl}
      </section>}
      {shot.generationHistoryUnavailable && <p role="status" className="xj-board-notice">{product("historyUnavailable")}</p>}
      {taskResult.state?.failed && (
        <div className="xj-board-notice" role="status">
          {t("readTask")}{" "}
          <button type="button" onClick={taskResult.retry}>
            {t("refresh")}
          </button>
        </div>
      )}
      {(activeTask || status === "failed" || status === "timeout" || status === "cancelled" ||
        (!current && !taskResult.state?.failed && (readingTask || status === "succeeded"))) && (
        <div className="xj-board-task" role="status">
          <strong>{t("status")}</strong> {status === "succeeded" && !readingTask ? mediaText("noFile") :
            status && status !== "succeeded" ? review(status === "failed" ? "generationFailed" : status) : t("previewLoad")}
          {running && task?.progress != null && <span> · {task.progress}%</span>}
          {status === "failed" && <p>{t("failed")}</p>}
          {taskId && projectId && <a className="xj-board-link" href={productionUrl(taskId)}>{product("productionRecord")}</a>}
        </div>
      )}
        {shot.generationSubmissionPending && (pendingLocked || composing || inspecting) && (
          <div className="xj-board-notice" role="status">
            <p>{shot.generationPendingReplaceable ? mediaText("unacceptedDraft") : t("pending")}</p>
            {checkedReceipt?.taskId && <a href={productionUrl(checkedReceipt.taskId)}>{product("productionRecord")}</a>}
            {checkedReceipt?.taskId && checkedReceipt.pendingBinding && <button type="button" disabled={busy || !canGenerate} onClick={() => void resume()}>{mediaText("bindAccepted")}</button>}
            {checkedReceipt && !checkedReceipt.taskId && <small>{mediaText("noReceiptYet")}</small>}
            {receiptError && <small>{t("readTask")}</small>}
            <button type="button" disabled={busy || !creativeScope} onClick={() => {
              if (!creativeScope) return;
              setReceiptError(false);
              void getShotGenerationReceipt(creativeScope, shot.storyboardId, shot.id).then(setCheckedReceipt).catch(() => setReceiptError(true));
            }}>
              {t("resume")}
            </button>
          </div>
        )}
      {(composing || editorVisited) && <section className="xj-board-production xj-shot-compose" hidden={!composing}>
        <header className="xj-shot-pane-heading">
          <h2 ref={composing ? viewHeading : undefined} tabIndex={-1}>{edit?.kind === "variant" || edit?.kind === "region" ? mediaText("revise")
            : product(kind === "image" ? "imageBrief" : "videoBrief")}</h2>
          {composerVisual && <button type="button" className="xj-shot-back xj-shot-preview-link" disabled={busy}
            onClick={() => { setChoice(composerVisual.id); setHistoryId(undefined); goTo("review"); }}>
            {composerVisual.source && <ShotPoster scope={scope} visual={{ ...composerVisual, source: composerVisual.source, poster: composerVisual.thumbnail || composerVisual.source }}/>}
            {product("seeCurrentVisual")}<Expand size={13} aria-hidden="true"/>
          </button>}
        </header>
        {(!pendingLocked || constrained) && <>
          <div className="xj-shot-config-bar">
            {!constrained && <div role="group" aria-label={t("outputKind")} className="xj-shot-kind">
              {(["image", "video"] as const).map(media => <button type="button" key={media} aria-pressed={kind === media} disabled={busy || running}
                onClick={() => { if (media !== kind) compose(media); }}>
                {media === "image" ? <ImageIcon size={15} aria-hidden="true"/> : <Video size={15} aria-hidden="true"/>}{t(media)}
              </button>)}
            </div>}
            {inputMode === "visual" && selectedInputs.length > 0 && <span className="xj-shot-reference-count">{product("selectedRefs", { count: selectedInputs.length })}</span>}
            <button type="button" className="xj-shot-settings-toggle" aria-expanded={showSettings} aria-controls="xj-shot-generation-settings"
              onClick={() => setSettingsExpanded(!showSettings)}>
              <SlidersHorizontal size={15} aria-hidden="true"/>{product(needsSettings ? "fixSettings" : "editSettings")}
              <ChevronDown size={14} aria-hidden="true"/>
            </button>
          </div>
          <div id="xj-shot-generation-settings" className="xj-shot-settings" hidden={!showSettings}>
          {settings}
          {mediaChoice.readiness === "error" && <p role="alert">{mediaText("modelReadFailed")} <button type="button" onClick={() => void mediaChoice.reload()}>{t("refresh")}</button></p>}
          {!constrained && (references || preferAssetReferences || inputMode === "visual") && <div className="xj-board-options"><label>
            {t("input")}{" "}
            <select value={inputMode} disabled={busy || running} onChange={e => setMode(e.target.value as ReferenceMode)}>
              <option value="description">{t("textOnly")}</option><option value="visual">{t("withRefs")}</option>
            </select>
          </label></div>}
          {inputMode === "visual" && preferredAsset && !shot.assetReferences.some(ref => ref.id === preferredAsset.id) && <p role="status">{referenceText("notLinked")}</p>}
          {inputMode === "visual" || !!pinnedReferences?.length || (checkingReferences && (!inputs.state?.rows || !inputs.selected.length)) ?
            <ShotReferenceList inputs={inputs} shot={shot} scope={scope} supports={supportsImages}
              disabled={!canGenerate || busy || running} required={required} onRequire={toggleRequired} allowRequirements={!constrained}
              onClearRemoved={linkedRequired.length !== required.length ? () => setRequired(linkedRequired) : undefined}/>
            : <p>{frameMode ? mediaText("frameBasis") : referenceText(directReferences ? "description" : "textOnly")}</p>}
          <ShotContinuityPanel shot={shot} facts={continuity} failed={Boolean(activeContinuity && !continuity)}
            onRetry={() => setContinuityRead(value => value + 1)}
            onSave={canEdit && continuity && !busy && !running ? writeContinuity : undefined}/>
          {revisionTaskId && (inheritancePending || revisionSource.state?.failed || !revisionSource.state?.receipt?.productionTrace) && <p role="status">
            {inheritancePending ? product("loadingInputs") : revisionSource.state?.failed ? referenceText("error") : mediaText("noHistory")}
            {revisionSource.state?.failed && <button type="button" onClick={revisionSource.retry}>{referenceText("retry")}</button>}
          </p>}
          {!!attachments.length && <div className="xj-canvas-input-chips">{attachments.map(ref => <span key={ref.id}>
            {ref.name || referenceText("unnamed")} <button type="button" aria-label={mediaText("remove")} disabled={busy || running}
              onClick={() => setExcludedHistory({ task: revisionTaskId, ids: [...(excludedHistory?.task === revisionTaskId ? excludedHistory?.ids ?? [] : []), ref.id!] })}>×</button>
          </span>)}</div>}
          {operation && parentCandidate?.source && !frameMode && <div ref={revisionPanel} tabIndex={-1}>
            {marked && <p className="xj-review-note-heading"><strong>{reviewText("revision", { time: timecode(marked.atMs) })}</strong> {marked.change}</p>}
            <ShotRevisionFields key={marked?.id ?? parentCandidate.id} scope={scope} operation={operation} initialAtMs={marked?.atMs}
            source={parentCandidate.source} durationMs={shot.durationMs} canMask={!!offer && offer !== "error" && offer.supportsRegionEdit === true}
            durations={offer && offer !== "error" ? offer.videoOptions?.durations : undefined}
            timeline={projectId && episode ? `/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/postproduction?episodeId=${encodeURIComponent(episode)}` : undefined}
            disabled={busy || running} onChange={setEdit}/></div>}
          {pinnedImage && <p>{mediaText("firstFrame")} · {pinnedImage.label}</p>}
          {edit && !canvasDraft && <button className="xj-board-link" type="button" disabled={busy || running} onClick={() => setEdit(undefined)}>{mediaText("dismiss")}</button>}
          {draftIssue && <p role="alert">{mediaText(draftIssue, { count: maxInputs })}</p>}
          {blockedKey ? (
            <div className="xj-board-availability" role="status">
              <p>{t(blockedKey)}</p>
              {canGenerate && blockedKey !== "needsDescription" && blockedKey !== "checking" && (
                <button type="button" className="xj-board-link" onClick={offers.refresh}>
                  <RefreshCw size={14} aria-hidden="true" />
                  {t("refresh")}
                </button>
              )}
            </div>
          ) : <div className="xj-board-availability">
            <p>{quote}</p>
            {offerDescriptionDraft && !descriptionDraft && <button className="xj-board-link" type="button" disabled={!canReview}
              onClick={() => setMode("description")}>{referenceText("draftAction")}</button>}
          </div>}
          </div>
          {!showSettings && !canGenerate && <p role="status">{t("cannotGenerate")}</p>}
        </>}
        {creativeScope && <InlineShotProduction key={productionTarget} inline scope={creativeScope} scopeKey={productionTarget} media={kind}
        initialPrompt={canvasDraft?.prompt.trim() || markedPrompt} canEditBrief={(canEdit || canGenerate) && !busy && !running && !pendingLocked}
        reviewReady={canSubmit && !!approvedQuote}
        legacyDraft={constrained ? { shotId: shot.id, version: shot.version, operation: operation?.kind, sourceId: operation?.sourceId } : undefined}
        draftKey={JSON.stringify(["shot-production", shot.storyboardId, productionTarget, canvasDraft?.prompt || markedPrompt || shot.prompt, shot.productionDirections?.[kind]])}
        versionKey={JSON.stringify([shot.version, kind, mediaChoice.value, inputMode, quote, selectedInputs, attachments.map(ref => ref.id), continuity?.map(fact => fact.id), operation, chatVariant?.sourceId, chatVariantQuote, canvasDraft?.prompt])}
        loadDefault={signal => reviewInputs(prepareCreativePrompt(creativeScope, "shots", shot.id, shot.version, "generateShotMedia",
          { ...generationInput, referenceIds: mediaReferences() }, mediaChoice.value, signal))}
        onClose={() => undefined}
        onShotApplied={onRefresh}
        context={{ title: `${shot.shotNo} · ${t(kind)}`, prompt: canvasDraft?.prompt || markedPrompt || shot.prompt || shot.productionDirections?.[kind], medium: kind,
          shotSource: { board: shot.storyboardId, shot: shot.id, version: shot.version },
          sourceText: [shot.dialogue, ...(shot.sourceAnchors?.map(anchor => anchor.text) ?? [])].filter(Boolean).join("\n"),
          continuity: continuity?.map(fact => `${fact.subject} · ${fact.attribute} · ${fact.value}`).join("\n") }}
        canGenerate={canSubmit && !!approvedQuote} acceptImageReferences={directReferences}
        latestProduction={task && projectId ? {
          href: productionUrl(task.taskId),
          afterSubmissionOnly: true,
          status: review(task.status === "failed" ? "generationFailed" : task.status) +
            (running && task.progress != null ? ` · ${task.progress}%` : ""),
          candidate: produced?.source ? {
            preview: <VisualPreview scope={scope} source={produced.source} label={produced.label} compact/>,
            onOpen: () => { setChoice(produced.id); setCompare(false); setSyncCompare(false); setHistoryId(undefined); goTo("review"); },
          } : undefined,
        } : undefined}
        reviewedImages={inputMode === "visual" ? <ReviewedShotImages workspaceId={workspaceId}
          rows={selectedInputs.flatMap(input => inputs.state?.rows?.find(row => row.id === input.id) ?? [])}/>
          : descriptionDraft ? <p className="xj-creative-muted">{referenceText("draftReview")}</p> : undefined}
        confirmLabel={descriptionDraft ? referenceText("draftConfirm") : undefined}
        productionNote={blockedKey ? t(blockedKey) : running || pendingLocked ? t("pending") : quote} continuity={continuity}
        continuityState={continuity ? undefined : activeContinuity ? "unavailable" : "loading"}
        onRetryContinuity={() => setContinuityRead(value => value + 1)}
        canPrepareProposal={proposal => proposal.action === (kind === "image" ? "shotImage" : "shotVideo")}
        onContinuity={canEdit && continuity && !busy && !running ? writeContinuity : undefined}
        onPrepare={(proposal, uploads, revised) => reviewInputs(prepareCreativePrompt(creativeScope, "shots", shot.id, shot.version, "generateShotMedia",
          { ...generationInput, ...revised, ...(proposal?.intent === "confirm" && chatVariant ? { mediaOperation: chatVariant } : {}),
            referenceIds: mediaReferences(directReferences ? uploads.filter(item => item.kind === "image").map(item => item.id) : []) },
          mediaChoice.value))}
        onGenerate={async (approval, proposal) => {
          const useVariant = proposal?.intent === "confirm" && chatVariant;
          const productionQuote = useVariant ? chatVariantQuote : approvedQuote;
          if (!canSubmit || !productionQuote || !approval.previewToken) return false;
          const options = mediaChoice.value;
          const slot = reviewSlot(kind);
          if (approval.previewToken && Object.keys(options).length) writeProductionDraft(slot, approval.previewToken, JSON.stringify(options));
          const result = await reviewInputs(onGenerate(kind, inputMode, productionQuote, {
            ...approval, referenceIds: mediaReferences(approval.referenceIds), ...(inputMode === "visual" ? { visualInputs: selectedInputs } : {}), mediaOperation: useVariant || operation,
            ...(shot.generationPendingReplaceable && { replaceUnaccepted: true }),
          }, options));
          if (result) { mediaChoice.consume(options); clearProductionDraft(slot); setRequired([]); }
          else offers.refresh();
          return result;
        }}/>}
        {!current && importControl}
      </section>}
    </>
  );
}
