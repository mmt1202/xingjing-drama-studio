import { useCallback, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, Check, ChevronDown, Clapperboard, FileText, Image, MessageCircle, Paperclip, Send, Sparkles, Square, Undo2, X } from "lucide-react";
import { ModalShell } from "@/components/ui/ModalShell";
import { ModalDepth } from "@/components/ui/modal-context";
import { AuthSessionError, createAuthenticatedFetcher, getSessionEpoch, getTokenForSession } from "@/utils/auth";
import { fetchProjectMedia } from "@/hooks/useAuthenticatedMedia";
import { AiActionSettings, useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import { CreationProgress } from "@/xingjing_ai/CreationProgress";
import { appendCreationStep, type CreationStep } from "@/xingjing_ai/creation-progress";
import { useAiTranslation } from "@/xingjing_ai/i18n";
import { ConversationInputs, ProductionInputs } from "./CreativeInputInspector";
import { ContinuityFacts } from "@/xingjing_assets_storyboard/ShotContinuityPanel";
import { CardChatComposer, type ComposerMode, type ComposerSkill } from "./CardChatComposer";
import { applyShotReply, CreativeError, getConversation, resumeTurn, sendTurn, stopTurn, uploadReference, type AppliedShot,
  type ContinuityChange, type ContinuityFact, type CreativeTurn,
  type CanvasChatRun, type CreativeAction, type CreativeApproval, type CreativeContext, type CreativeConversation, type CreativePreview, type CreativeProposal,
  type CreativeReference, type CreativeScope, type CreativeTopic, type LinkedChatMedia, type ProfileChangeCard } from "./api";
import { submissionIssue, useCreativeText } from "./i18n";
import { useCreativeBrief } from "./useCreativeBrief";
import "./creative-assistant.css";

export type AssetThreadActions = { draft?: () => void; review?: () => void; undo?: { label: string; run: () => void } };
export type AssetConversationThread = {
  placeholder: string;
  settingsLabel: string;
  draftRequest: string;
  openRequest: number;
  onSend: () => void;
  cards: (actions: AssetThreadActions) => React.ReactNode;
  profileChange: (card: ProfileChangeCard) => React.ReactNode;
  media?: React.ReactNode;
};

type Props = {
  assetThread?: AssetConversationThread;
  briefEditor?: {
    value: string;
    onChange: (value: string) => void;
    onReset?: () => string;
    action: CreativeAction;
    label?: string;
    placeholder?: string;
    compact?: boolean;
    summary?: string;
    maxLength?: number;
    disabled?: boolean;
    prepareLabel?: string;
    prepareDisabled?: boolean;
    primary?: React.ReactNode;
    onPrimary?: (direction: string, references: CreativeReference[]) => void | Promise<unknown>;
    primaryLabel?: string;
    primaryDisabled?: boolean;
  };
  scope: CreativeScope;
  scopeKey: string;
  topic: CreativeTopic;
  context: CreativeContext;
  versionKey: string | number;
  initialMode?: "talk" | "review";
  openRequest?: { mode: "talk" | "review" };
  onClose: () => void;
  onPrepare?: (proposal: CreativeProposal | null, references: CreativeReference[], revised?: { approvedPrompt: string; outputAspectRatio?: string }) => Promise<CreativePreview>;
  onGenerate?: (approval: CreativeApproval, proposal: CreativeProposal | null, preparedFiles: CreativeReference[], chatTurnId?: string) => Promise<boolean | { href: string }>;
  onApply?: (proposal: CreativeProposal) => Promise<boolean>;
  canApply?: (proposal: CreativeProposal) => boolean;
  canPrepareProposal?: (proposal: CreativeProposal) => boolean;
  acceptImageReferences?: boolean;
  continuity?: ContinuityFact[];
  continuityState?: "loading" | "unavailable";
  onRetryContinuity?: () => void;
  onContinuity?: (change: ContinuityChange) => Promise<void>;
  canGenerate?: boolean;
  studioProduction?: "ready" | "needsReferenceModel";
  productionNote?: string;
  productionSettings?: React.ReactNode;
  latestProduction?: {
    href: string;
    status: string;
    afterSubmissionOnly?: boolean;
    candidate?: { preview: React.ReactNode; onOpen: () => void };
  };
  reviewedImages?: React.ReactNode;
  submissionActivity?: React.ReactNode;
  confirmLabel?: string;
  submittedReturnLabel?: string;
  exactNote?: string;
  initialInstruction?: string;
  inline?: boolean;
  cardSkill?: { title: string; starter: string; reference?: "image" | "video"; referenceHint?: string };
  linkedMedia?: readonly LinkedChatMedia[];
  cardHost?: {
    label: string;
    renderRun?: (run: CanvasChatRun, latest: boolean) => React.ReactNode;
    placeholder: string;
    skills?: ComposerSkill[];
    modes?: ComposerMode[];
    onMode?: (kind: ComposerMode["kind"], text: string) => void | Promise<void>;
    results?: React.ReactNode;
    appendLabel?: string;
    onAppend?: (text: string) => Promise<boolean>;
    applyLabel?: string;
  };
  writingAction?: "rewriteShotDescription";
  onShotApplied?: (shot: AppliedShot) => void;
};

export function CreativeTalkButton({ onClick, disabled = false, pressed }: { onClick: () => void; disabled?: boolean; pressed?: boolean }) {
  const { t } = useCreativeText();
  return <button type="button" className="xj-creative-trigger" aria-pressed={pressed} disabled={disabled} onClick={onClick}><MessageCircle size={16} aria-hidden="true"/>{t("open")}</button>;
}

type Prepared = { preview: CreativePreview; proposal: CreativeProposal | null; version: string | number; references: CreativeReference[] };
type ActiveTurn = { id: string; message: string; reply: string; status: "streaming" | "failed" | "rejected" | "stopped" | "disconnected";
  aiOptions?: CreativeTurn["aiOptions"]; resolvedOptions?: CreativeTurn["resolvedOptions"]; action?: CreativeTurn["action"];
  briefMode?: CreativeTurn["briefMode"];
  reconnecting?: boolean; accepted?: boolean; stopping?: boolean; references: CreativeReference[]; startedAt: number; steps?: CreationStep[]; approach?: string; code?: string };
const deliveryLabels = { stopped: "stopped", rejected: "messageRejected", failed: "messageFailed", disconnected: "connectionLost" } as const;
function displayTurn(turn: CreativeTurn): ActiveTurn {
  return { ...turn, accepted: true, status: turn.status === "stopped" ? "stopped" : turn.status === "failed" ? "failed" : "streaming", stopping: turn.status === "stopping" };
}
function savedComposer(key: string): { text?: string; references?: CreativeReference[]; skillId?: string } {
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (!data || typeof data !== "object" || !("text" in data) || typeof data.text !== "string"
      || !("references" in data) || !Array.isArray(data.references)) return {};
    const references = (data.references as unknown[]).filter((item): item is CreativeReference => !!item && typeof item === "object"
      && "id" in item && typeof item.id === "string" && "fileName" in item && typeof item.fileName === "string"
      && "kind" in item && (item.kind === "image" || item.kind === "video"));
    return { text: data.text, references, skillId: "skillId" in data && typeof data.skillId === "string" ? data.skillId : undefined };
  } catch { return {}; }
}
type PanelView = "chat" | "generation" | "message";
type PanelRequest = Props["openRequest"] | Props["initialMode"];
const wideScreen = "(min-width: 1120px)";
const isWide = () => window.matchMedia?.(wideScreen).matches ?? false;
function subscribeToWidth(callback: () => void) {
  const query = window.matchMedia?.(wideScreen);
  query?.addEventListener("change", callback);
  return () => query?.removeEventListener("change", callback);
}
const actionsToGenerate = new Set(["adaptScript", "characterReference", "turnaround", "characterExpressions", "shotImage", "shotVideo", "regenerateAudio"]);
const conversationTasks: Record<CreativeTopic, string> = { script: "script", character: "asset_description", shot: "storyboard", audio: "passage" };
const carriedReferences = (references: CreativeReference[], direct: boolean) => direct ? references.filter(item => item.kind === "image").map(item => item.id) : [];

export function CreativeAssistant(props: Props) {
  const { workspaceId, projectId } = props.scope;
  return <CreativeConversationPanel key={JSON.stringify([getSessionEpoch(), workspaceId, projectId, props.topic, props.scopeKey])} {...props}/>;
}

async function cardBasis(context: CreativeContext, version: string | number) {
  if (!context.cardBrief) return undefined;
  const content = JSON.stringify([version, context.medium, context.shotSource, context.prompt, context.workingPrompt, context.cardBrief, ...(context.sourceText ? [context.sourceText] : []), ...(context.assetProfile ? [context.assetProfile.fields] : [])]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function CreativeConversationPanel(props: Props) {
  const { scope, scopeKey, topic, context, versionKey, initialMode, openRequest, onClose, onPrepare, onGenerate,
    onApply, canApply, canPrepareProposal, acceptImageReferences = false, canGenerate = true, productionNote, confirmLabel, submittedReturnLabel } = props;
  const { workspaceId, projectId } = scope;
  const { t } = useCreativeText();
  const { t: modelText } = useAiTranslation();
  const titleId = useId();
  const wide = useSyncExternalStore(subscribeToWidth, isWide, () => false);
  const cardHost = props.cardHost;
  const thread = props.assetThread;
  const assetThreadOpen = !!thread;
  const briefEditor = props.briefEditor;
  const inCard = !!props.cardSkill || !!cardHost || !!props.inline || !!briefEditor;
  const focusComposerOnOpen = !cardHost && !briefEditor;
  const docked = useContext(ModalDepth) === 0 && wide && !inCard;
  const panelRequest = openRequest ?? initialMode;
  const requestedMode = openRequest?.mode ?? initialMode;
  const [viewOverride, setViewOverride] = useState<{ request: PanelRequest; view: PanelView }>();
  const view = viewOverride && viewOverride.request === panelRequest ? viewOverride.view : requestedMode === "review" ? "generation" : "chat";
  const initialPanelMode = useRef(requestedMode);
  const [inspectedId, setInspectedId] = useState<string>();
  const [activeTurn, setActiveTurn] = useState<ActiveTurn>();
  const [nearEnd, setNearEnd] = useState(true);
  const [conversation, setConversation] = useState<CreativeConversation>();
  const [reload, setReload] = useState(0);
  const composerKey = "xingjing:creative-composer:" + JSON.stringify([getSessionEpoch(), workspaceId, projectId, topic, scopeKey]);
  const [draft] = useState(() => savedComposer(composerKey));
  const [input, setInput] = useState(draft.text || props.cardSkill?.starter || "");
  const [skillId, setSkillId] = useState(draft.skillId);
  const [references, setReferences] = useState<CreativeReference[]>(draft.references ?? []);
  const [storedReviewEdit, storeReviewEdit] = useCreativeBrief(scope, JSON.stringify(["approved-text", topic, scopeKey, briefEditor?.action]));
  const savedReviewEdit = useMemo(() => {
    if (!storedReviewEdit) return undefined;
    try {
      const entry = JSON.parse(storedReviewEdit) as { basis?: unknown; text?: unknown } | null;
      return entry && typeof entry.basis === "string" && typeof entry.text === "string" ? { basis: entry.basis, text: entry.text } : undefined;
    } catch { return undefined; }
  }, [storedReviewEdit]);
  function reviewBasis(direction: string) {
    return JSON.stringify([versionKey, direction.trim(), references.map(item => item.id)]);
  }
  const reviewedText = briefEditor && savedReviewEdit?.basis === reviewBasis(briefEditor.value) ? savedReviewEdit.text : undefined;
  const chatKind = references.length ? "style" : props.writingAction ? "rewrite" : conversationTasks[topic];
  const chatChoice = useActionAiOptions(workspaceId, projectId, chatKind, JSON.stringify([props.writingAction ?? "creative-chat", topic, scopeKey]));
  const [prepared, setPrepared] = useState<Prepared>();
  const [superseded, setSuperseded] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [briefRewrite, setBriefRewrite] = useState<{ before: string; after: string }>();
  const [olderSuggestion, setOlderSuggestion] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const processedEdit = useRef("");
  const [busy, setBusy] = useState<"sending" | "prepare" | "uploading" | "applying">();
  const [issue, setIssue] = useState<AuthSessionError["code"] | ReturnType<typeof submissionIssue> | "failed" | "stale" | "staleCard" | "unavailable" | "studioBlocked" | "reviewBeforeApply" | "ambiguous" | "passageMissing" | "continuityInvalid" | "continuityUnavailable" | "continuityStale" | "streamInterrupted" | "imageInputsRejected" | "modelOptionsUnsupported" | "invalidMessage" | "briefUnchanged" | "briefTooLong" | `AI_${string}`>();
  const [result, setResult] = useState<"submitted" | "added">();
  const [excerpt, setExcerpt] = useState<{ messageId: string; text: string }>();
  const [insertedMessage, setInsertedMessage] = useState<string>();
  const [resultHref, setResultHref] = useState<string>();
  const submittedProduction = result === "submitted" && resultHref && props.latestProduction?.href === resultHref
    ? props.latestProduction : undefined;
  const shownProduction = result || props.latestProduction?.afterSubmissionOnly ? submittedProduction : props.latestProduction;
  const [usedProposal, setUsedProposal] = useState<number>();
  const [editedReply, setEditedReply] = useState<{ revision: number; text: string }>();
  const [appliedShot, setAppliedShot] = useState<AppliedShot>();
  const [editingContinuity, setEditingContinuity] = useState(false);
  const [continuityDraft, setContinuityDraft] = useState<ContinuityChange>({ subject: "", attribute: "", value: "", effectiveFrom: "thisShot" });
  const [continuitySaved, setContinuitySaved] = useState<ContinuityChange["effectiveFrom"]>();
  const operation = useRef(false);
  const reviewedRequest = useRef<PanelRequest>(undefined);
  const turn = useRef<{ signature: string; id: string } | undefined>(undefined);
  const stream = useRef<AbortController | undefined>(undefined);
  const linkedLoad = useRef<AbortController | undefined>(undefined);
  const productionTarget = useRef<{ version: typeof versionKey; enabled: boolean } | undefined>(undefined);
  const studioEnabled = canGenerate && !briefEditor?.disabled && !briefEditor?.prepareDisabled && props.studioProduction === "ready";
  useLayoutEffect(() => {
    productionTarget.current = { version: versionKey, enabled: studioEnabled };
    return () => { productionTarget.current = undefined; };
  }, [studioEnabled, versionKey]);
  const [unreadable, setUnreadable] = useState("");
  const dock = useRef<HTMLElement>(null);
  const chatScroll = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const followMessages = useRef(true);
  const startedInstruction = useRef(false);
  const proposal = conversation?.proposal;
  const actionable = proposal && !conversation?.messages.at(-1)?.canvasRun && !proposal.applied && usedProposal !== conversation?.revision && (proposal.intent === "propose" || proposal.intent === "confirm");
  const hasObservations = proposal?.references.some(item => item.observations?.length || item.role);
  const exact = actionable && proposal.action === "replaceDialogue" && proposal.originalText && proposal.replacementText;
  const rewriting = actionable && proposal.action === "rewriteShotDescription" && proposal.replacementText;
  const currentPreview = prepared?.version === versionKey ? prepared : undefined;
  const ready = currentPreview && !superseded && (!briefEditor
    || (!input.trim() && (currentPreview.proposal?.prompt ?? "") === briefEditor.value.trim()));
  const requiresReview = Boolean(currentPreview && (currentPreview.preview.previewToken || currentPreview.preview.outputAspectRatio)
    && currentPreview.preview.prompt !== prompt);
  const outputConflict = Boolean(currentPreview?.preview.aspectRatioConflict);
  const editable = !busy;
  const canReply = !!conversation && conversation.canReply !== false;
  const canCompose = canReply && editable && !briefEditor?.disabled;
  const missingSkillReference = props.cardSkill?.reference && !conversation?.messages.length
    && !references.some(item => item.kind === props.cardSkill?.reference);
  const canSendInput = canCompose && !!input.trim() && !missingSkillReference;
  const assistantMessages = conversation?.messages.filter(message => message.role === "assistant") ?? [];
  const inspectedMessage = assistantMessages.find(message => message.id === inspectedId) ?? assistantMessages.at(-1);

  function setView(next: PanelView) {
    setViewOverride({ request: panelRequest, view: next });
  }

  const canRetryContinuity = Boolean(props.onRetryContinuity);
  const showError = useCallback((error: unknown) => {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
    const admission = submissionIssue(error);
    if (error instanceof AuthSessionError) setIssue(error.code);
    else if (admission) setIssue(admission);
    else if (code === "CREATIVE_BRIEF_UNAVAILABLE") setIssue("briefUnchanged");
    else if (code === "CREATIVE_BRIEF_TOO_LONG") setIssue("briefTooLong");
    else if (code.startsWith("AI_")) setIssue(code as `AI_${string}`);
    else if (code === "CREATIVE_MODEL_OPTIONS_UNSUPPORTED") setIssue("modelOptionsUnsupported");
    else if (code === "CREATIVE_INPUT_INVALID" && error instanceof CreativeError && error.turnRejected) setIssue("invalidMessage");
    else if (code === "SCRIPT_PASSAGE_AMBIGUOUS") setIssue("ambiguous");
    else if (code === "SCRIPT_PASSAGE_NOT_FOUND") setIssue("passageMissing");
    else if (code === "STORYBOARD_CONTINUITY_INVALID") setIssue("continuityInvalid");
    else if (code === "STORYBOARD_CONTINUITY_UNAVAILABLE") setIssue("continuityUnavailable");
    else if (code === "STORYBOARD_VERSION_CONFLICT" && canRetryContinuity) setIssue("continuityStale");
    else if (status === 409) setIssue("stale");
    else if (["GENERATION_INPUT_COUNT_INVALID", "GENERATION_INPUT_TOO_LARGE", "GENERATION_NATIVE_MODEL_UNSUPPORTED", "GENERATION_INPUT_MEDIA_TYPE_INVALID", "GENERATION_PROVIDER_INPUT_CONTRACT_UNAVAILABLE"].includes(code)) setIssue("imageInputsRejected");
    else if (error instanceof CreativeError && /MEDIA|VISION|REFERENCE/.test(code)) setIssue("unavailable");
    else if (code === "CREATIVE_STREAM_INTERRUPTED") setIssue("streamInterrupted");
    else if (code === "CREATIVE_REPLY_INTERRUPTED") setIssue("failed");
    else setIssue("failed");
  }, [canRetryContinuity]);

  useEffect(() => {
    try { sessionStorage.setItem(composerKey, JSON.stringify({ text: input, references, skillId })); } catch { /* In-memory draft stays editable. */ }
  }, [composerKey, input, references, skillId]);

  const requestedAssetCard = thread?.openRequest;
  const revealAssetCard = useEffectEvent(() => {
    setView("chat");
    return requestAnimationFrame(() => {
      const card = chatScroll.current?.querySelector<HTMLElement>("[data-active-card]");
      card?.scrollIntoView({ block: "nearest" });
      card?.focus({ preventScroll: true });
    });
  });
  useEffect(() => {
    if (!requestedAssetCard) return;
    const frame = revealAssetCard();
    return () => cancelAnimationFrame(frame);
  }, [requestedAssetCard]);

  const integrateReply = useEffectEvent((suggestion: CreativeProposal, replyId: string, basis?: string) => {
    const edit = suggestion.briefEdit;
    if (!briefEditor || !edit || suggestion.action !== briefEditor.action || processedEdit.current === replyId) return;
    const seenKey = composerKey + ":applied-brief:" + briefEditor.action;
    try {
      if (sessionStorage.getItem(seenKey) === replyId) {
        processedEdit.current = replyId;
        return;
      }
    } catch { /* The editor can still apply the suggestion in memory. */ }
    if (briefEditor.disabled || versionKey !== edit.version || briefEditor.value !== edit.before
      || Boolean(suggestion.cardBasis && suggestion.cardBasis !== basis)) {
      setOlderSuggestion(briefEditor.value !== suggestion.prompt);
      return;
    }
    processedEdit.current = replyId;
    try { sessionStorage.setItem(seenKey, replyId); } catch { /* The mounted editor already tracks this reply. */ }
    setOlderSuggestion(false);
    if (suggestion.prompt !== edit.before) {
      briefEditor.onChange(suggestion.prompt);
      if (briefEditor.compact) setBriefOpen(true);
      setBriefRewrite({ before: edit.before, after: suggestion.prompt });
      setPrepared(undefined);
    }
  });
  const lastReplyId = conversation?.messages.at(-1)?.id;
  const briefBasis = briefEditor && proposal?.briefEdit && proposal.cardBasis ? context : undefined;
  useEffect(() => {
    if (!proposal?.briefEdit || !lastReplyId || !briefEditor || !canReply) return;
    let current = true;
    void (briefBasis ? cardBasis(briefBasis, versionKey) : Promise.resolve(undefined)).then(basis => {
      if (current) integrateReply(proposal, lastReplyId, basis);
    });
    return () => { current = false; };
  }, [proposal, lastReplyId, briefBasis, versionKey, briefEditor, canReply]);

  async function follow(turnRecord: CreativeTurn, controller: AbortController) {
    const id = turnRecord.id;
    stream.current = controller;
    operation.current = true;
    setBusy("sending");
    setActiveTurn(displayTurn(turnRecord));
    try {
      const next = await resumeTurn(scope, { topic, scopeKey, clientTurnId: id }, controller.signal, () => undefined, update => {
        if (controller.signal.aborted) return;
        if (update.type === "snapshot") {
          setActiveTurn(displayTurn(update.turn));
          if (update.turn.modelAccepted) chatChoice.consume(update.turn.aiOptions);
        } else if (update.type === "reconnecting") setActiveTurn(current => current && { ...current, reconnecting: true });
      });
      if (!controller.signal.aborted) { setConversation(next); setActiveTurn(undefined); setIssue(undefined); }
    } catch (error) {
      if (!controller.signal.aborted) {
        const stopped = error instanceof CreativeError && error.code === "CREATIVE_REPLY_STOPPED";
        const disconnected = error instanceof TypeError || error instanceof CreativeError && error.code === "CREATIVE_STREAM_INTERRUPTED";
        setActiveTurn(current => current?.id === id ? { ...current, status: stopped ? "stopped" : disconnected ? "disconnected" : "failed" } : current);
        if (!stopped) showError(error);
      }
    } finally {
      if (stream.current === controller) { stream.current = undefined; operation.current = false; setBusy(undefined); }
    }
  }
  const restore = useEffectEvent((data: CreativeConversation, controller: AbortController) => {
    setConversation(data);
    const lastTurn = [...data.messages].reverse().find(message => message.role === "user");
    setReferences(data.turn?.references ?? draft.references ?? lastTurn?.references ?? []);
    if (data.turn) {
      startedInstruction.current = true;
      setActiveTurn(displayTurn(data.turn));
      if (data.turn.status === "running" || data.turn.status === "stopping") void follow(data.turn, controller);
      else if (data.turn.status === "failed" && (data.turn.code === "AI_DRAFT_OUTPUT_LIMIT" || data.turn.code === "AI_DRAFT_TIMEOUT")) {
        showError(new CreativeError(data.turn.code, data.turn.httpStatus ?? 422));
      }
    } else if (activeTurn && data.messages.some(item => item.id === "reply-" + activeTurn.id)) setActiveTurn(undefined);
  });

  async function work(kind: NonNullable<typeof busy>, action: () => Promise<void> | void) {
    if (operation.current) return;
    operation.current = true;
    setBusy(kind); setIssue(undefined);
    try { await action(); }
    catch (error) { showError(error); }
    finally { operation.current = false; setBusy(undefined); }
  }

  useEffect(() => {
    const controller = new AbortController();
    void getConversation({ workspaceId, projectId }, topic, scopeKey, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      restore(data, controller);
    }).catch(error => { if (!controller.signal.aborted) showError(error); });
    return () => controller.abort();
  }, [workspaceId, projectId, topic, scopeKey, reload, showError]);

  useEffect(() => () => { stream.current?.abort(); linkedLoad.current?.abort(); }, []);
  useEffect(() => {
    if (!docked && !inCard) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (initialPanelMode.current !== "review" && focusComposerOnOpen) composer.current?.focus({ preventScroll: true });
    return () => { if (opener.current?.isConnected) opener.current.focus({ preventScroll: true }); };
  }, [docked, inCard, focusComposerOnOpen]);
  useEffect(() => {
    if ((!docked && !inCard) || briefEditor || (busy && busy !== "sending")) return;
    function closeFromDock(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing && event.target instanceof Element &&
        !event.target.closest("dialog,select") && dock.current?.contains(event.target)) {
        event.stopPropagation();
        onClose();
      }
    }
    document.addEventListener("keydown", closeFromDock);
    return () => document.removeEventListener("keydown", closeFromDock);
  }, [docked, inCard, briefEditor, busy, onClose]);

  function jumpToLatest() {
    if (chatScroll.current) chatScroll.current.scrollTop = chatScroll.current.scrollHeight;
    followMessages.current = true;
    setNearEnd(true);
  }

  useEffect(() => {
    if (view === "chat" && followMessages.current && chatScroll.current && (!assetThreadOpen || conversation?.messages.length || activeTurn?.id)) {
      chatScroll.current.scrollTop = chatScroll.current.scrollHeight;
    }
  }, [view, conversation?.revision, conversation?.messages.length, activeTurn?.reply, activeTurn?.approach, activeTurn?.steps, activeTurn?.id, assetThreadOpen]);

  async function prepare(selected: CreativeProposal | null, selectedReferences = references, revised?: { approvedPrompt: string; outputAspectRatio?: string }) {
    if (!onPrepare) return;
    setResult(undefined);
    setResultHref(undefined);
    setView("generation");
    const preview = await onPrepare(selected, selectedReferences, revised);
    setPrepared({ preview, proposal: selected, version: versionKey, references: selectedReferences });
    setSuperseded(false);
    setPrompt(preview.prompt);
  }

  function canPrepare(selected: CreativeProposal) {
    return Boolean(onPrepare && (canPrepareProposal?.(selected) ?? actionsToGenerate.has(selected.action)));
  }

  useEffect(() => {
    if (briefEditor || requestedMode !== "review" || !onPrepare || !conversation || reviewedRequest.current === panelRequest || operation.current) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active || operation.current) return;
      reviewedRequest.current = panelRequest;
      if (!ready || result) {
        const suggestion = proposal && canPrepare(proposal) ? proposal : null;
        return work("prepare", () => prepare(suggestion));
      }
    });
    return () => { active = false; };
  });

  async function generate() {
    if (!onGenerate || !ready || !canGenerate || props.submissionActivity || !prompt.trim()) return;
    if (requiresReview) {
      await prepare(currentPreview.proposal, currentPreview.references, { approvedPrompt: prompt, outputAspectRatio: currentPreview.preview.outputAspectRatio });
      return;
    }
    if (outputConflict) {
      setView("generation");
      return;
    }
    const sent = await onGenerate({ approvedPrompt: prompt, referenceIds: carriedReferences(currentPreview.references, acceptImageReferences), previewToken: currentPreview.preview.previewToken,
      outputAspectRatio: currentPreview.preview.outputAspectRatio }, currentPreview.proposal, currentPreview.references);
    if (!sent) throw new Error("creative submission incomplete");
    setResultHref(typeof sent === "object" ? sent.href : undefined);
    setResult("submitted");
  }

  function canApplyProposal(selected: CreativeProposal) {
    if (selected.action === "none") return false;
    if (topic === "shot" && selected.action === "rewriteShotDescription" && context.storyboardId) return canReply;
    return !!onApply && (canApply?.(selected) ?? false);
  }

  async function apply(selected: CreativeProposal, data: CreativeConversation) {
    if (selected.cardBasis && selected.cardBasis !== await cardBasis(context, versionKey)) {
      setIssue("staleCard");
      return;
    }
    const edited = editedReply?.revision === data.revision ? editedReply.text.trim() : undefined;
    if (selected.action === "rewriteShotDescription" && topic === "shot" && context.storyboardId) {
      const id = [...data.messages].reverse().find(message => message.role === "user")?.id;
      const replacement = edited ?? selected.replacementText;
      if (!id || !replacement?.trim()) throw new Error("Missing shot description");
      const saved = await applyShotReply(scope, id, scopeKey, replacement);
      setAppliedShot(saved);
      props.onShotApplied?.(saved);
    } else {
      const candidate = edited === undefined ? selected : { ...selected, replacementText: edited, prompt: edited };
      if (!onApply || !await onApply(candidate)) throw new Error("creative action incomplete");
    }
    setUsedProposal(data.revision); setResult("added");
  }

  async function send(message: string, retry?: ActiveTurn, fromCard = false, mode: "chat" | "optimize" = "chat") {
    if (!conversation || !canReply || !message.trim()) return;
    const trimmed = message.trim();
    thread?.onSend();
    const attachments = retry?.references ?? references;
    const referenceIds = attachments.map(item => item.id);
    const workingPrompt = briefEditor?.value ?? (currentPreview && currentPreview.preview.prompt !== prompt ? prompt.slice(0, 24_000) : context.workingPrompt);
    const briefMode = briefEditor ? retry?.briefMode ?? mode : undefined;
    const studioProduction = !!props.studioProduction && briefMode === "chat";
    const epoch = getSessionEpoch();
    const useCurrentSettings = !retry || (thread && (retry.code === "AI_DRAFT_OUTPUT_LIMIT" || retry.code === "AI_DRAFT_TIMEOUT")
      && Object.keys(chatChoice.value).length > 0);
    const aiOptions = useCurrentSettings ? chatChoice.value : retry.resolvedOptions ?? retry.aiOptions ?? chatChoice.value;
    const action = retry ? retry.action ?? undefined : props.writingAction;
    const signature = JSON.stringify([conversation.revision, trimmed, referenceIds, versionKey, workingPrompt, action, aiOptions, briefMode, context.canvasTarget]);
    if (turn.current?.signature !== signature) turn.current = { signature, id: crypto.randomUUID() };
    const id = turn.current.id;
    const controller = new AbortController();
    stream.current = controller;
    setResult(undefined);
    setInput(current => fromCard || current.trim() === trimmed ? "" : current);
    if (fromCard) setSkillId(undefined);
    followMessages.current = true;
    setNearEnd(true);
    setActiveTurn({ id, message: trimmed, reply: "", status: "streaming", references: attachments, action, briefMode, aiOptions, startedAt: Date.now() });
    if (briefEditor) { setHistoryOpen(true); setView("chat"); }
    let next: CreativeConversation;
    try {
      next = await sendTurn(scope, { topic, scopeKey, action, clientTurnId: id, expectedRevision: conversation.revision,
        message: trimmed, context: { ...context, version: versionKey, workingPrompt, cardBasis: await cardBasis(context, versionKey),
          ...(briefEditor ? { briefAction: briefEditor.action, briefMode, reviewedPrompt: reviewedText || undefined } : {}),
          ...(studioProduction ? { studioProduction: true } : {}) }, referenceIds, aiOptions }, controller.signal,
        delta => setActiveTurn(current => current?.id === id ? { ...current, reply: current.reply + delta } : current),
        update => {
          if (controller.signal.aborted) return;
          if (useCurrentSettings && update.type === "snapshot" && update.turn.modelAccepted) chatChoice.consume(aiOptions);
          setActiveTurn(current => {
            if (current?.id !== id) return current;
            if (update.type === "snapshot") return displayTurn(update.turn);
            if (update.type === "reconnecting") return { ...current, reconnecting: true };
            return update.type === "activity" ? { ...current, steps: appendCreationStep(current.steps, update.step) }
              : { ...current, approach: update.text };
          });
        });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (fromCard) setInput(current => current || input);
      const stopped = error instanceof CreativeError && error.code === "CREATIVE_REPLY_STOPPED";
      const status = stopped ? "stopped" : error instanceof CreativeError && error.turnRejected ? "rejected"
        : error instanceof TypeError || error instanceof CreativeError && error.code === "CREATIVE_STREAM_INTERRUPTED" ? "disconnected" : "failed";
      if (error instanceof CreativeError && (error.code === "AI_DRAFT_OUTPUT_LIMIT" || error.code === "AI_DRAFT_TIMEOUT")) {
        turn.current = undefined;
      }
      setActiveTurn(current => current?.id === id ? { ...current, status, code: error instanceof CreativeError ? error.code : undefined } : current);
      if (!stopped) throw error;
      return;
    } finally {
      stream.current = undefined;
    }
    if (controller.signal.aborted) return;
    const nextProposal = next.proposal;
    if (useCurrentSettings && next.messages.some(entry => entry.id === `reply-${id}` && entry.modelInput?.kind === "model")) chatChoice.consume(aiOptions);
    setConversation(next); setActiveTurn(undefined); turn.current = undefined;
    if (next.messages.at(-1)?.canvasRun) return;
    if (studioProduction && nextProposal?.intent === "confirm" && nextProposal.action === briefEditor?.action
      && onPrepare && onGenerate && canPrepare(nextProposal) && next.messages.at(-1)?.id === `reply-${id}`) {
      if (props.studioProduction === "needsReferenceModel" || (!acceptImageReferences && attachments.some(file => file.kind === "image"))) {
        setIssue("imageInputsRejected"); return;
      }
      const sameTarget = () => getSessionEpoch() === epoch && productionTarget.current?.version === versionKey;
      if (!sameTarget()) { setIssue("stale"); return; }
      if (!productionTarget.current?.enabled) { setIssue("studioBlocked"); return; }
      setBusy("prepare");
      const preview = await onPrepare(nextProposal, attachments);
      if (!sameTarget()) { setIssue("stale"); return; }
      if (!productionTarget.current?.enabled) { setIssue("studioBlocked"); return; }
      if (!preview.previewToken || !preview.prompt.trim()) { setIssue("unavailable"); return; }
      if (preview.aspectRatioConflict) {
        setPrepared({ preview, proposal: nextProposal, version: versionKey, references: attachments });
        setSuperseded(false); setPrompt(preview.prompt); setView("generation"); return;
      }
      setBusy("applying");
      const sent = await onGenerate({ approvedPrompt: preview.prompt, previewToken: preview.previewToken,
        outputAspectRatio: preview.outputAspectRatio, referenceIds: carriedReferences(attachments, acceptImageReferences) }, nextProposal, attachments, id);
      if (!sent) throw new Error("creative submission incomplete");
      setResultHref(typeof sent === "object" ? sent.href : undefined);
      setUsedProposal(next.revision); setResult("submitted");
      return;
    }
    if (briefEditor) return;
    if (!cardHost && nextProposal?.intent === "confirm" && canApplyProposal(nextProposal)) {
      setBusy("applying");
      await apply(nextProposal, next);
      return;
    }
    if (nextProposal?.intent === "confirm" && nextProposal.continuity && props.onContinuity && topic === "shot") {
      setBusy("applying");
      const effectiveFrom = nextProposal.continuity.effectiveFrom ?? "thisShot";
      await props.onContinuity({ ...nextProposal.continuity, effectiveFrom });
      setContinuitySaved(effectiveFrom);
      setPrepared(undefined);
      setUsedProposal(next.revision); setResult("added"); return;
    }
    if (nextProposal?.intent === "confirm" && ready && currentPreview.proposal &&
      currentPreview.proposal.action === nextProposal.action && currentPreview.proposal.prompt === nextProposal.prompt) {
      setBusy("applying");
      await generate();
      return;
    }
    if (nextProposal?.intent === "confirm" && canPrepare(nextProposal)) {
      setBusy("prepare");
      await prepare(nextProposal);
      return;
    }
    if (nextProposal?.intent === "propose" && prepared && canPrepare(nextProposal) && nextProposal.prompt !== prepared.proposal?.prompt) setSuperseded(true);
  }

  const startInstruction = useEffectEvent((message: string) => {
    if (startedInstruction.current || operation.current) return;
    startedInstruction.current = true;
    void work("sending", () => send(message));
  });
  useEffect(() => {
    if (props.initialInstruction && canCompose && !activeTurn && !conversation?.turn)
      startInstruction(props.initialInstruction);
  }, [props.initialInstruction, canCompose, activeTurn, conversation?.turn]);

  async function stopReply() {
    if (!activeTurn || activeTurn.stopping) return;
    try {
      const record = await stopTurn(scope, { topic, scopeKey, clientTurnId: activeTurn.id });
      if (stream.current && record.status !== "done") setActiveTurn(displayTurn(record));
    } catch (error) { showError(error); }
  }

  async function retryReply() {
    if (!activeTurn) return;
    if (activeTurn.status === "disconnected") {
      setReload(value => value + 1);
    } else {
      turn.current = undefined;
      await work("sending", () => send(activeTurn.message, activeTurn));
    }
  }

  function openGeneration() {
    setView("generation");
    if (onPrepare && !operation.current && !ready) {
      const suggestion = proposal && canPrepare(proposal) ? proposal : null;
      void work("prepare", () => prepare(suggestion));
    }
  }

  function includeAddition() {
    if (!briefEditor) return "";
    const base = briefEditor.value.trim();
    const addition = input.trim();
    const direction = addition && addition !== base ? [base, addition].filter(Boolean).join("\n\n") : base;
    if (direction.length > (briefEditor.maxLength ?? 8000)) throw new CreativeError("CREATIVE_BRIEF_TOO_LONG", 422);
    if (direction !== briefEditor.value) briefEditor.onChange(direction);
    setInput("");
    setResult(undefined);
    return direction;
  }

  function reviewBrief() {
    if (!briefEditor || !onPrepare) return;
    void work("prepare", async () => {
      const addition = thread ? "" : input.trim();
      const direction = thread ? briefEditor.value.trim() : includeAddition();
      const selection: CreativeProposal | null = direction ? {
        action: briefEditor.action, intent: "propose", prompt: direction, brief: direction, references,
      } : null;
      const updatedText = reviewedText && addition && addition !== briefEditor.value.trim() ? reviewedText + "\n\n" + addition : reviewedText;
      if (updatedText !== undefined && direction !== briefEditor.value.trim()) storeReviewEdit(JSON.stringify({ basis: reviewBasis(direction), text: updatedText }));
      await prepare(selection, references, updatedText ? { approvedPrompt: updatedText } : undefined);
    });
  }

  async function addFiles(files: File[]) {
    setUnreadable("");
    const saved: CreativeReference[] = [];
    try {
      for (const file of files.slice(0, Math.max(0, 4 - references.length))) saved.push(await uploadReference(scope, topic, file));
    } finally {
      if (saved.length) {
        setReferences(prior => [...prior, ...saved]);
        setPrepared(undefined);
      }
    }
  }

  async function attachLinked(item: LinkedChatMedia) {
    if (references.length >= 4 || references.some(ref => ref.linkedKey === item.key)) return;
    setUnreadable("");
    const controller = new AbortController();
    linkedLoad.current = controller;
    const epoch = getSessionEpoch();
    try {
      const blob = await fetchProjectMedia(item.url, workspaceId, item.projectId, getTokenForSession(epoch),
        createAuthenticatedFetcher({ workspaceId }), controller.signal);
      const name = [item.name.replace(/[/\\]/g, " "), item.detail].filter(Boolean).join(" · ").slice(0, 200);
      const ref = await uploadReference(scope, topic, new File([blob], name, { type: blob.type }), controller.signal);
      if (!controller.signal.aborted && getSessionEpoch() === epoch) {
        setReferences(prior => [...prior, { ...ref, linkedKey: item.key }]);
        setPrepared(undefined);
      }
    } catch {
      if (!controller.signal.aborted) setUnreadable(item.name);
    } finally { linkedLoad.current = undefined; }
  }

  const forCanvasObject = actionable && topic === "shot" && !context.storyboardId && !!onApply && canApplyProposal(proposal);
  const editableCandidate = rewriting || forCanvasObject;
  const accepted = forCanvasObject || (exact || rewriting) && canApplyProposal(proposal);
  const savedShot = appliedShot ?? proposal?.applied;
  const hasHistory = !!(conversation?.messages.length || activeTurn);
  const briefLocked = !editable || briefEditor?.disabled || conversation?.canReply === false;
  const showReview = view === "generation" && (!briefEditor || !!currentPreview);
  const suggestedBrief = briefEditor && proposal?.action === briefEditor.action && actionable ? proposal.prompt.trim() : "";
  const latestRunMessage = conversation?.messages.slice().reverse().find(message => message.canvasRun?.taskId);
  const showBriefText = !briefEditor?.compact || briefOpen;
  const reviewContents = <>
      {currentPreview && busy !== "prepare" ? <>
        {briefEditor && <button type="button" className="xj-creative-link justify-self-start" onClick={() => setView("chat")}>{t("backToBrief")}</button>}
        {!briefEditor?.compact && props.reviewedImages}
        <ProductionInputs preview={currentPreview.preview} prompt={prompt} promptFirst={!!briefEditor}
          compact={briefEditor?.compact} referencePreview={briefEditor?.compact ? props.reviewedImages : undefined}
          editable={editable && !result && !props.submissionActivity && !!ready} onChange={text => {
          setPrompt(text);
          if (briefEditor) storeReviewEdit(JSON.stringify({ basis: reviewBasis(briefEditor.value), text }));
        }}
          onOutputAspectRatioChange={outputAspectRatio => void work("prepare", () => prepare(currentPreview.proposal, currentPreview.references, { approvedPrompt: prompt, outputAspectRatio }))}/>
        {currentPreview.references.some(item => item.kind === "video") && <p className="xj-creative-muted">{t(currentPreview.proposal ? "referenceVideo" : "referenceVideoAdvice")}</p>}
        {!acceptImageReferences && currentPreview.references.some(item => item.kind === "image") && <p className="xj-creative-muted">{t("imageDiscussionOnly")}</p>}
        {superseded && !result && <p role="alert" className="xj-creative-error">{t("reviewNewAdvice")} {onPrepare && <button type="button" className="xj-creative-link" disabled={!editable} onClick={() => openGeneration()}>{t("review")}</button>}</p>}
      </> : !busy && !result && <div className="xj-creative-empty-input"><p>{t(prepared ? "stale" : "noProductionInput")}</p>{onPrepare && <button type="button" className="xj-creative-trigger" onClick={() => openGeneration()}>{t("review")}</button>}</div>}
  </>;
  const reviewSubmit = (showReview && currentPreview && busy !== "prepare" && !result && !props.submissionActivity && <div className="xj-creative-submit-row">
        {productionNote && <p className="xj-creative-muted">{productionNote}</p>}
        <button className="xj-creative-primary" type="button" disabled={!editable || !ready || (briefEditor && (briefLocked || briefEditor.prepareDisabled)) || !canGenerate || !prompt.trim() || (outputConflict && !requiresReview)} onClick={() => void work(requiresReview ? "prepare" : "applying", generate)}>{requiresReview ? t("review") : confirmLabel ?? t("generate")}</button>
      </div>);
  const content = <>
    {briefEditor && !thread && !showReview && <div className="xj-brief-draft">
      <div className="xj-brief-heading">{briefEditor.compact
        ? <button type="button" className="xj-brief-disclosure" aria-expanded={briefOpen} aria-controls={titleId} onClick={() => setBriefOpen(open => !open)}>
          <FileText size={15} aria-hidden="true"/><strong>{briefEditor.label ?? t("workingBrief")}</strong>
          {!briefOpen && <span aria-hidden="true">{(briefEditor.summary?.trim() || briefEditor.value.trim()).slice(0, 96)}</span>}<ChevronDown size={15} aria-hidden="true"/>
        </button>
        : <label htmlFor={titleId}><FileText size={15} aria-hidden="true"/>{briefEditor.label ?? t("workingBrief")}</label>}
        {showBriefText && briefEditor.onReset && <button type="button" className="xj-creative-link" disabled={briefLocked}
          onClick={() => {
            const before = briefEditor.value;
            const after = briefEditor.onReset!();
            setBriefRewrite({ before, after }); setPrepared(undefined); storeReviewEdit(""); setOlderSuggestion(false); setView("chat");
          }}>{t("restoreBrief")}</button>}
        {showBriefText && briefRewrite && briefEditor.value === briefRewrite.after && <button type="button" className="xj-creative-link" disabled={briefLocked}
          onClick={() => { briefEditor.onChange(briefRewrite.before); setBriefRewrite(undefined); setPrepared(undefined); setView("chat"); }}><Undo2 size={14}/>{t("undoBrief")}</button>}
      </div>
      <textarea id={titleId} hidden={!showBriefText} aria-label={briefEditor.compact ? briefEditor.label ?? t("workingBrief") : undefined}
        rows={3} maxLength={briefEditor.maxLength ?? 8000} value={briefEditor.value} readOnly={briefLocked}
        placeholder={briefEditor.placeholder ?? t("briefPlaceholder")} onChange={event => {
          briefEditor.onChange(event.target.value); setOlderSuggestion(false); setPrepared(undefined); setResult(undefined);
        }}/>
      {briefRewrite && briefEditor.value === briefRewrite.after && <small role="status"><Check size={13}/>{t("optimizedBrief")}</small>}
      {olderSuggestion && <p role="status" className="xj-creative-muted">{t("keepNewerBrief")}</p>}
    </div>}
    {!cardHost && !briefEditor && <header className="xj-creative-head"><div className="xj-creative-mark"><Sparkles size={20} aria-hidden="true"/></div>
      <div><h2 id={titleId}>{props.cardSkill?.title ?? t("title")}</h2>{!props.cardSkill && <p>{context.title}</p>}</div>
      <button type="button" className="xj-creative-icon" aria-label={t("close")} onClick={onClose} disabled={!!busy && busy !== "sending"}><X size={19}/></button>
    </header>}
    {!briefEditor && (!cardHost || view !== "chat") && <div className="xj-creative-navigation" role="group" aria-label={t("workspaceViews")}>
      <button type="button" aria-pressed={view === "chat"} onClick={() => setView("chat")}><MessageCircle size={15}/>{t("chatTab")}</button>
      {onPrepare && <button type="button" aria-pressed={view === "generation"} onClick={() => openGeneration()}><Clapperboard size={15}/>{t("productionTab")}</button>}
      <button type="button" aria-pressed={view === "message"} onClick={() => setView("message")}><FileText size={15}/>{t("chatInputTab")}</button>
    </div>}
    {briefEditor && !thread && !showReview && hasHistory && <div className="xj-brief-history"><button type="button" aria-expanded={historyOpen || !!activeTurn}
      className="xj-creative-link" onClick={() => { setHistoryOpen(open => !open); setView("chat"); }}>
      <MessageCircle size={14}/>{t("creativeHistory")}{conversation?.messages.length ? " · " + Math.ceil(conversation.messages.length / 2) : ""}
    </button></div>}
    <div className="xj-creative-body" hidden={thread ? view === "message" : briefEditor ? showReview || !((hasHistory && (historyOpen || !!activeTurn) && view !== "message") || cardHost?.results) : view !== "chat"} ref={chatScroll} onScroll={event => {
      const node = event.currentTarget;
      const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 72;
      followMessages.current = atBottom;
      setNearEnd(atBottom);
    }}>
      {!conversation && !issue && !cardHost && <p role="status" className="xj-creative-muted">{props.initialInstruction && <strong className="block">{props.initialInstruction}</strong>}{t("load")}</p>}
      {conversation && !inCard && !conversation.messages.length && !activeTurn && <div className="xj-creative-welcome"><div className="xj-creative-welcome-icon"><MessageCircle size={24} aria-hidden="true"/></div>
        <p>{t("empty")}</p><button className="xj-creative-trigger" type="button" disabled={!canCompose} onClick={() => void work("sending", () => send(t("recommend")))}><Sparkles size={15}/>{t("recommend")}</button></div>}
      {cardHost?.results}
      {(!!conversation?.messages.length || activeTurn) && <div className="xj-creative-log" role="log" aria-live={activeTurn?.status === "streaming" ? "off" : "polite"}>
        {conversation?.messages.map(message => <article key={message.id} className={`xj-creative-message ${message.role}`}>
          <span className="xj-message-byline">{message.role === "assistant" && <Sparkles size={13} aria-hidden="true"/>}{t(message.role === "user" ? "yours" : "assistant")}</span>
          {message.role === "assistant" && (message.approach || Boolean(message.steps?.length)) && <CreationProgress approach={message.approach} steps={message.steps} active={false}/>}
          <p className="xj-reply-text">{message.text}</p>
          {message.profileCard && thread?.profileChange(message.profileCard)}
          {message.canvasRun && cardHost?.renderRun?.(message.canvasRun, latestRunMessage?.id === message.id)}
          {!!message.references?.length && <small>{message.references.map(item => item.fileName).join(" · ")}</small>}
          {message.role === "assistant" && <>
            <div className="xj-message-tools"><button type="button" className="xj-message-input-link" onClick={() => { setInspectedId(message.id); setView("message"); }}><FileText size={13}/>{t("viewSentInput")}</button>
              {cardHost?.onAppend && !!message.text.trim() && <button type="button" className="xj-message-input-link" disabled={!canCompose} onClick={event => {
                const selectedText = window.getSelection();
                const paragraph = event.currentTarget.closest("article")?.querySelector(".xj-reply-text");
                const within = paragraph?.contains(selectedText?.anchorNode ?? null) && paragraph.contains(selectedText?.focusNode ?? null);
                setExcerpt({ messageId: message.id, text: (within && selectedText?.toString().trim()) || message.text });
                setInsertedMessage(undefined);
              }}>{cardHost.appendLabel}</button>}
            </div>
            {excerpt?.messageId === message.id && cardHost?.onAppend && <div className="xj-card-excerpt">
              <label>{t("excerptLabel")}<textarea rows={3} maxLength={24000} value={excerpt.text}
                onChange={event => setExcerpt({ messageId: message.id, text: event.target.value })}/></label>
              <div><button type="button" className="xj-creative-trigger" onClick={() => setExcerpt(undefined)}>{t("cancelExcerpt")}</button>
                <button type="button" className="xj-creative-primary" disabled={!canCompose || !excerpt.text.trim()}
                  onClick={() => void work("applying", async () => {
                    if (!await cardHost.onAppend!(excerpt.text)) throw new Error("Could not save excerpt");
                    setInsertedMessage(message.id); setExcerpt(undefined);
                  })}>{t("appendExcerpt")}</button></div>
            </div>}
            {insertedMessage === message.id && <small role="status">{t("excerptAdded")}</small>}
          </>}
        </article>)}
        {activeTurn && <>
          <article className="xj-creative-message user"><span className="xj-message-byline">{t("yours")}</span><p>{activeTurn.message}</p>
            {!!activeTurn.references.length && <small>{activeTurn.references.map(item => item.fileName).join(" · ")}</small>}
            {activeTurn.status === "streaming" && <small role="status">{t(activeTurn.stopping ? "stoppingReply" : activeTurn.accepted ? "turnAccepted" : "connectingReply")}</small>}
            {activeTurn.status !== "streaming" && <div className="xj-message-delivery"><span>{t(deliveryLabels[activeTurn.status])}</span>
              <button type="button" onClick={() => void retryReply()} disabled={!canCompose}>{t(activeTurn.status === "disconnected" ? "resumeReply" : "retryMessage")}</button>
              <small>{t(activeTurn.status === "disconnected" ? "resumeUsage" : "retryUsage")}</small></div>}
            {activeTurn.status !== "streaming" && <details className="mt-2 text-xs"><summary>{t("replyRecord")}</summary><code>{activeTurn.id}</code>{activeTurn.code && <span> · {activeTurn.code}</span>}</details>}
          </article>
          {(activeTurn.reply || activeTurn.approach || activeTurn.steps?.length || activeTurn.status === "streaming") ? <article className="xj-creative-message assistant">
            <span className="xj-message-byline"><Sparkles size={13} aria-hidden="true"/>{t("assistant")}</span>
            {activeTurn.reconnecting && <p role="status" className="xj-creative-muted">{t("reconnecting")}</p>}
            <CreationProgress key={activeTurn.startedAt} active={activeTurn.status === "streaming"} partial={activeTurn.status !== "streaming"}
              startedAt={activeTurn.startedAt} steps={activeTurn.steps} approach={activeTurn.approach} answering={Boolean(activeTurn.reply)}/>
            {activeTurn.reply && <><p>{activeTurn.reply}{activeTurn.status === "streaming" && <span className="xj-stream-caret" aria-hidden="true"/>}</p>
              <button type="button" className="xj-message-input-link" onClick={() => void navigator.clipboard.writeText(activeTurn.reply).catch(() => showError(new Error("clipboard")))}>{t("copyReply")}</button></>}
          </article> : null}
        </>}
      </div>}
      {briefEditor && suggestedBrief && !activeTurn && (!thread || olderSuggestion) && <details className="xj-request-section"><summary>{t("showSuggestedBrief")}</summary>
        <p className="whitespace-pre-wrap">{suggestedBrief}</p>
        {suggestedBrief !== briefEditor.value && <button type="button" className="xj-creative-link" disabled={briefLocked} onClick={() => {
          setBriefRewrite({ before: briefEditor.value, after: suggestedBrief }); briefEditor.onChange(suggestedBrief);
          if (briefEditor.compact) setBriefOpen(true);
          setPrepared(undefined); setOlderSuggestion(false); setView("chat");
        }}>{t("useSuggestedBrief")}</button>}
      </details>}
      {!activeTurn && proposal && !suggestedBrief && (!briefEditor || !proposal.briefEdit) && (actionable || hasObservations) && <section className="xj-creative-card xj-creative-suggestion"><h3><Sparkles size={15}/>{t(actionable ? "prepared" : "referenceObservations")}</h3>
        {actionable && proposal.brief !== conversation?.messages.at(-1)?.text && <p>{proposal.brief}</p>}
        {exact && <dl className="xj-creative-diff"><dt>{t("original")}</dt><dd>{proposal.originalText}</dd><dt>{t("replacement")}</dt><dd>{proposal.replacementText}</dd></dl>}
        {accepted && props.exactNote && <p className="xj-creative-muted">{props.exactNote}</p>}
        {editableCandidate && <label className="block text-sm">{t(forCanvasObject ? "objectCandidate" : "shotReplacement")}<textarea rows={4} maxLength={12000} className="mt-2 block w-full rounded-lg border border-white/15 bg-slate-950 p-2" value={editedReply?.revision === conversation.revision ? editedReply.text : proposal.replacementText || proposal.prompt}
          onChange={event => setEditedReply({ revision: conversation.revision, text: event.target.value })}/></label>}
        {!editableCandidate && !exact && !!proposal.replacementText && <p>{proposal.replacementText}</p>}
        {proposal.references?.map(item => <div className="xj-creative-evidence" key={item.id}><strong>{item.fileName}</strong>{item.role && <span>{item.role}</span>}
          {item.observations?.map((observation, index) => <p key={index}>{typeof observation.atSeconds === "number" && <time>{`${Math.floor(observation.atSeconds / 60)}:${String(Math.floor(observation.atSeconds) % 60).padStart(2, "0")}`} </time>}{observation.observation}</p>)}</div>)}
        {actionable && <div className="xj-creative-actions">
          {accepted && <button type="button" className="xj-creative-primary" disabled={!editable || Boolean(editableCandidate && editedReply?.revision === conversation.revision && !editedReply.text.trim())}
            onClick={() => void work("applying", () => apply(proposal, conversation))}>{cardHost?.applyLabel ?? t(forCanvasObject ? "applyObject" : rewriting ? context.frozen ? "applyRevision" : "applyShot" : "apply")}</button>}
          {proposal.continuity && props.onContinuity && <button type="button" className="xj-creative-trigger" disabled={!editable} onClick={() => {
            if (proposal.continuity) setContinuityDraft({ ...proposal.continuity, effectiveFrom: proposal.continuity.effectiveFrom ?? "thisShot" });
            setEditingContinuity(true);
          }}>{t("continuityMore")}</button>}
          {!briefEditor && !accepted && canPrepare(proposal) && <button type="button" className="xj-creative-trigger" disabled={!editable} onClick={() => {
            if (ready && currentPreview.proposal === proposal) setView("generation");
            else void work("prepare", () => prepare(proposal));
          }}>{t("useAdvice")}</button>}
        </div>}
      </section>}
      {props.continuityState === "unavailable" && <div role="alert" className="xj-creative-error">
        {t("continuityUnavailable")}{props.onRetryContinuity && <button type="button" className="xj-creative-link" onClick={props.onRetryContinuity}>{t("retry")}</button>}
      </div>}
      {props.continuityState === "loading" && <p role="status" className="xj-creative-muted">{t("continuityLoading")}</p>}
      {props.continuity && <details className="xj-creative-card xj-creative-state" open={editingContinuity || undefined} onToggle={event => setEditingContinuity(event.currentTarget.open)}>
        <summary>{t("continuity")} {props.continuity.length ? `· ${props.continuity.length}` : ""}</summary>
        {props.continuity.length ? <ContinuityFacts facts={props.continuity}/> : <p className="xj-creative-muted">{t("none")}</p>}
        {continuitySaved && <p role="status" className="xj-creative-result"><Check size={16}/>{t("continuitySaved", { range: t(continuitySaved) })}</p>}
        {props.onContinuity && <form className="xj-creative-state-form" onSubmit={event => {
          event.preventDefault();
          setContinuitySaved(undefined);
          void work("applying", async () => { await props.onContinuity?.(continuityDraft); setPrepared(undefined); setContinuitySaved(continuityDraft.effectiveFrom); });
        }}>
          <label>{t("subject")}<input required maxLength={128} value={continuityDraft.subject} onChange={event => setContinuityDraft({ ...continuityDraft, subject: event.target.value })}/></label>
          <label>{t("attribute")}<input required maxLength={64} placeholder={t("continuityPlaceholder")} value={continuityDraft.attribute} onChange={event => setContinuityDraft({ ...continuityDraft, attribute: event.target.value })}/></label>
          <label>{t("value")}<input required maxLength={600} placeholder={t("valuePlaceholder")} value={continuityDraft.value} onChange={event => setContinuityDraft({ ...continuityDraft, value: event.target.value })}/></label>
          <label>{t("scope")}<select value={continuityDraft.effectiveFrom} onChange={event => setContinuityDraft({ ...continuityDraft, effectiveFrom: event.target.value as ContinuityChange["effectiveFrom"] })}>
            <option value="thisShot">{t("thisShot")}</option><option value="afterShot">{t("afterShot")}</option><option value="onlyThisShot">{t("onlyThisShot")}</option></select></label>
          <button type="submit" className="xj-creative-trigger" disabled={!editable}>{t("continuitySave")}</button>
        </form>}
      </details>}
      {thread && showReview && <section className="xj-asset-review-card">{reviewContents}{reviewSubmit}</section>}
      {thread && !showReview && briefEditor && thread.cards({
        draft: canCompose && !busy && activeTurn?.status !== "streaming" && activeTurn?.status !== "disconnected"
          ? () => void work("sending", () => send(thread.draftRequest)) : undefined,
        review: onPrepare && !briefLocked && !briefEditor.prepareDisabled && !props.submissionActivity ? reviewBrief : undefined,
        undo: !briefLocked && briefRewrite && briefEditor.value === briefRewrite.after ? {
          label: t("undoBrief"), run: () => {
            briefEditor.onChange(briefRewrite.before); setBriefRewrite(undefined); setPrepared(undefined);
          },
        } : undefined,
      })}
      {thread?.media}
      {thread && props.submissionActivity}
      {thread && briefEditor?.primary && <details className="xj-asset-settings"><summary>{thread.settingsLabel}</summary>
        {briefEditor.primary}{!showReview && props.productionSettings}
      </details>}
    </div>
    <div className="xj-creative-body xj-input-body" hidden={view !== "message"}>
      {briefEditor && <button type="button" className="xj-creative-link justify-self-start" onClick={() => setView("chat")}>{t("backToBrief")}</button>}
      {!!assistantMessages.length && <label className="xj-input-turn-picker">{t("whichReply")}
        <select value={inspectedMessage?.id ?? ""} onChange={event => setInspectedId(event.target.value)}>
          {assistantMessages.map((message, index) => <option value={message.id} key={message.id}>{t("replyNumber", { number: index + 1 })} · {message.text.replace(/\s+/g, " ").slice(0, 38)}</option>)}
        </select></label>}
      {inspectedMessage ? <ConversationInputs key={inspectedMessage.id} input={inspectedMessage.modelInput}/>
        : <p className="xj-creative-empty-input">{t("noChatInput")}</p>}
    </div>
    {!thread && <div className="xj-creative-body xj-input-body" hidden={!showReview}>{reviewContents}</div>}
    <footer className="xj-creative-footer">
      {!thread && props.submissionActivity}
      {busy && !(busy === "sending" && activeTurn && view === "chat") && (busy !== "applying" || !props.submissionActivity) && <p role="status" className="xj-creative-status">{t(busy === "sending" && activeTurn?.reply ? "streaming" : busy)}</p>}
      {issue && (issue !== "failed" || !props.submissionActivity) && <div role="alert" className="xj-creative-error">{issue.startsWith("AI_") ? modelText(issue, { defaultValue: t("failed") }) : t(issue.startsWith("AUTH_") ? "authSession:" + issue : issue, { limit: briefEditor?.maxLength ?? 8000 })}
        {issue === "continuityStale" && <button type="button" className="xj-creative-link" onClick={() => { setIssue(undefined); props.onRetryContinuity?.(); }}>{t("retry")}</button>}
        {(issue === "stale" || !conversation) && <button type="button" className="xj-creative-link" onClick={() => { setIssue(undefined); setReload(value => value + 1); }}>{t("loadAgain")}</button>}
      </div>}
      {result && (result !== "submitted" || (!props.submissionActivity && !submittedProduction)) && <p role="status" className="xj-creative-result"><Check size={16}/>{t(result)}</p>}
      {savedShot && <a className="xj-creative-trigger justify-self-start" href={`/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/storyboard?${new URLSearchParams({ episodeId: savedShot.episodeId, boardId: savedShot.storyboardId, shotId: savedShot.shotId })}`}>{t("openSavedShot", { shot: savedShot.shotNo })}</a>}
      {result === "submitted" && resultHref && !submittedProduction && <a className="xj-creative-trigger justify-self-start" href={resultHref}>{t("openProductionRecord")}</a>}
      {shownProduction && <section className="xj-creative-receipt">
        <p role="status">{t(submittedProduction ? "currentProduction" : "latestProduction", { status: shownProduction.status })}</p>
        {submittedProduction?.candidate && <div className="xj-creative-output-preview">{submittedProduction.candidate.preview}</div>}
        <div className="xj-creative-actions">
          {shownProduction.candidate && <button type="button" className="xj-creative-trigger" onClick={shownProduction.candidate.onOpen}>{t("viewProducedCandidate")}</button>}
          <a className="xj-creative-link" href={shownProduction.href}>{t("openProductionRecord")}</a>
        </div>
      </section>}
      {(result === "submitted" || props.submissionActivity) && submittedReturnLabel && <button type="button" className="xj-creative-trigger justify-self-start" onClick={onClose} disabled={!!busy}>{submittedReturnLabel}</button>}
      {busy === "sending" && view !== "chat" && <button type="button" disabled={!activeTurn?.accepted || activeTurn.stopping} className="xj-creative-trigger" onClick={() => void stopReply()}><Square size={13}/>{t("stopReply")}</button>}
      {(briefEditor ? showReview : view === "generation") && !result && !props.submissionActivity && props.productionSettings}
      {!thread && reviewSubmit}
      {(thread || view === "chat" || briefEditor && !showReview) && <div className="xj-creative-composer">
      {conversation?.canReply === false && <p className="xj-creative-muted" role="status">{modelText("readonly")}</p>}
      {!nearEnd && <button className="xj-creative-jump" type="button" onClick={jumpToLatest}><ArrowDown size={14}/>{t("latest")}</button>}
      {inCard && unreadable && <p className="xj-creative-error" role="alert">{t("linkedReadFailed", { name: unreadable })}</p>}
      {inCard ? <CardChatComposer scope={scope} kind={chatKind} choice={chatChoice} composer={composer}
        text={input} placeholder={thread?.placeholder ?? (context.canvasTarget && cardHost ? cardHost.placeholder : props.studioProduction ? t("studioMessage")
          : briefEditor ? t("briefMessage") : cardHost && !conversation && !issue ? t("load") : cardHost?.placeholder ?? t("placeholder"))} onText={value => {
          setInput(value);
          if (briefEditor && value.trim() && prepared) { setPrepared(undefined); setView("chat"); }
        }} readOnly={conversation?.canReply === false || briefEditor?.disabled === true} canCompose={canCompose}
        onOptimize={briefEditor && !thread ? message => void work("sending", () => send(message || t("optimizeCurrent"), undefined, true, "optimize")) : undefined}
        canOptimize={Boolean(briefEditor?.value.trim() || context.prompt || context.sourceText)}
        skills={cardHost?.skills} modes={cardHost?.modes} onMode={cardHost?.onMode ? (kind, text) =>
          void work("applying", () => cardHost.onMode?.(kind, briefEditor ? includeAddition() : text)) : undefined}
        requiredReference={missingSkillReference ? props.cardSkill?.reference : undefined}
        skillId={skillId} onSkill={setSkillId} references={references}
        onAttach={files => void work("uploading", () => addFiles(files))}
        linked={props.linkedMedia} onLink={item => void work("uploading", () => attachLinked(item))}
        onRemove={id => { setReferences(all => all.filter(item => item.id !== id)); setPrepared(undefined); }}
        sending={busy === "sending"} canStop={!!activeTurn?.accepted && !activeTurn.stopping} onStop={() => void stopReply()}
        onSend={message => void work("sending", () => send(message, undefined, true))}/> : <>
      {!!references.length && <ul className="xj-creative-references">{references.map(item => <li key={item.id}>
        {item.kind === "video" ? <Clapperboard size={14}/> : <Image size={14}/>}<span title={item.fileName}>{item.fileName}</span>
        <button className="xj-creative-icon" type="button" disabled={!editable} aria-label={t("remove", { name: item.fileName })} onClick={() => { setReferences(all => all.filter(ref => ref.id !== item.id)); setPrepared(undefined); }}><X size={13}/></button>
      </li>)}</ul>}
      {missingSkillReference && <p className="xj-creative-muted">{props.cardSkill?.referenceHint}</p>}
      <form onSubmit={event => { event.preventDefault(); if (canSendInput) void work("sending", () => send(input)); }}>
        <textarea ref={composer} aria-label={t("message")} placeholder={t("placeholder")} rows={2} value={input} maxLength={6000} readOnly={conversation?.canReply === false} onChange={event => setInput(event.target.value)} onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (canSendInput) void work("sending", () => send(input));
          }
        }}/>
        <div className="xj-creative-actions">
          <AiActionSettings scopeKey={chatChoice.key} workspaceId={workspaceId} projectId={projectId} kind={chatKind}
            label={t(references.length ? "replyWithReferences" : "replyToMessage")} value={chatChoice.value} onChange={chatChoice.setValue} disabled={!canCompose}/>
          <label className="xj-creative-trigger" aria-disabled={!canCompose || references.length >= 4}><Paperclip size={15}/>{t("attach")}
            <input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm" multiple disabled={!canCompose || references.length >= 4}
              onChange={event => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; if (files.length) void work("uploading", () => addFiles(files)); }}/></label>
          {busy === "sending" ? <button type="button" disabled={!activeTurn?.accepted || activeTurn.stopping} className="xj-creative-trigger xj-creative-send" onClick={() => void stopReply()}><Square size={14}/>{t("stopReply")}</button>
            : <button type="submit" className="xj-creative-primary xj-creative-send" disabled={!canSendInput}><Send size={15}/>{t("send")}</button>}
        </div>
      </form></>}
      </div>}
      {briefEditor && !thread && !showReview && <div className="xj-brief-production">
        {props.productionSettings}
        {briefEditor.primary}
        {(onPrepare || briefEditor.onPrimary) && <div className="xj-brief-actions">
          {briefEditor.onPrimary && <button type="button" className={onPrepare ? "xj-creative-trigger" : "xj-creative-primary"}
            disabled={briefLocked || briefEditor.primaryDisabled} onClick={() => void work("applying", async () => { await briefEditor.onPrimary?.(includeAddition(), references); })}>{briefEditor.primaryLabel ?? t("apply")}</button>}
          {onPrepare && !(showReview && ready && !result) && <button type="button" className="xj-creative-primary" disabled={briefLocked || briefEditor.prepareDisabled || !!props.submissionActivity}
            onClick={reviewBrief}>{briefEditor.prepareLabel ?? t("reviewBrief")}</button>}
        </div>}
      </div>}
    </footer>
  </>;

  if (briefEditor) return <section ref={dock} className={`xj-creative-panel xj-brief-panel${thread ? " xj-asset-thread" : ""}`} aria-label={cardHost?.label ?? context.title}>{content}</section>;
  if (cardHost) return <section ref={dock} className="xj-creative-panel xj-card-thread" aria-busy={!conversation && !issue}
    data-has-messages={Boolean(conversation?.messages.length || activeTurn || issue || view !== "chat")} aria-label={cardHost.label}>{content}</section>;
  if (props.cardSkill) return <section ref={dock} className="xj-creative-panel xj-card-skill-chat" aria-labelledby={titleId}>{content}</section>;
  if (props.inline) return <section ref={dock} className="xj-creative-panel xj-shot-inline-assistant" aria-labelledby={titleId}>{content}</section>;
  return docked ? createPortal(<aside ref={dock} className="xj-creative-panel xj-creative-dock" aria-labelledby={titleId}>{content}</aside>, document.body)
    : <ModalShell open labelledBy={titleId} onClose={onClose} closeOnEscape={!busy || busy === "sending"} closeOnBackdrop={false}
      backdropStyle={wide ? { background: "rgb(8 9 14 / 32%)", backdropFilter: "none", WebkitBackdropFilter: "none" } : undefined}
      className={wide ? "xj-creative-panel xj-creative-review-drawer" : "xj-creative-panel xj-creative-mobile"}>{content}</ModalShell>;
}
