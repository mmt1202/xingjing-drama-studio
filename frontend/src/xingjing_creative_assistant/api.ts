import i18n from "@/i18n";
import { AuthSessionError, createAuthenticatedFetcher, getSessionEpoch } from "@/utils/auth";
import type { AiSelection } from "@/xingjing_ai/overrides";
import { readCreationStep, type CreationStep } from "@/xingjing_ai/creation-progress";
import { decodeSseEvent } from "@/xingjing_platform_runtime/sse";

export type CreativeTopic = "script" | "character" | "shot" | "audio";
export type CreativeAction = "adaptScript" | "replaceDialogue" | "characterReference" | "turnaround" | "characterExpressions" | "shotImage" | "shotVideo" | "rewriteShotDescription" | "regenerateAudio" | "none";
export type CreativeReference = { id: string; fileName: string; kind: "image" | "video"; mediaType?: string; role?: string; linkedKey?: string; observations?: { atSeconds?: number; observation: string }[] };
export type LinkedChatMedia = { key: string; name: string; detail: string; url: string; projectId: string; kind: "image" | "video" };
export type CreativeProposal = {
  intent: "discuss" | "clarify" | "propose" | "confirm";
  action: CreativeAction;
  brief: string;
  prompt: string;
  sourceBase?: "original" | "latest";
  originalText?: string;
  replacementText?: string;
  continuity?: { subject: string; attribute: string; value: string; effectiveFrom?: ContinuityChange["effectiveFrom"] | null } | null;
  references: CreativeReference[];
  applied?: AppliedShot;
  cardBasis?: string;
  briefEdit?: { before: string; version?: string | number };
};
export type ChatModelInput = { kind: "model"; model?: string; systemPrompt: string; prompt: string; references: (CreativeReference & { frameTimes?: number[] | null })[]; responseSchema?: object; maxOutputTokens?: number } | { kind: "local" };
export type CanvasChatTarget = {
  nodeId: string; kind: "candidate" | "asset" | "generator"; media: "image" | "video";
  assetId?: string; versionId?: string; expectedOutput?: string;
  sourceCandidate?: { id: string; taskId?: string; mediaType: "image" | "video" };
  references?: readonly { assetId: string; versionId?: string; role: string }[];
  aspectRatio?: "9:16" | "16:9" | "1:1"; duration?: number; blocked?: boolean;
};
export type CanvasChatRun = { media: "image" | "video"; prompt: string; taskId?: string; errorCode?: string; basis: string;
  sourceBase?: "original" | "latest" | "new" };
export type ProfileChangeCard = { revision: number; changes: { field: string; before: string; value: string }[] };
export type CreativeMessage = { id: string; role: "user" | "assistant"; text: string; approach?: string; steps?: CreationStep[]; references?: CreativeReference[]; modelInput?: ChatModelInput; canvasRun?: CanvasChatRun; profileCard?: ProfileChangeCard };
export type CreativeTurn = {
  id: string; message: string; reply: string; approach: string; steps: CreationStep[]; references: CreativeReference[];
  status: "running" | "stopping" | "done" | "failed" | "stopped"; sequence: number; startedAt: number;
  modelAccepted: boolean; aiOptions: AiSelection; resolvedOptions?: AiSelection; action?: "rewriteShotDescription" | null; code?: string; httpStatus?: number;
  briefMode?: "chat" | "optimize";
};
export type CreativeConversation = {
  canReply?: boolean;
  revision: number;
  messages: CreativeMessage[];
  proposal: CreativeProposal | null;
  turn?: CreativeTurn | null;
};
export type CreativeContext = { title: string; sourceText?: string; prompt?: string; workingPrompt?: string; continuity?: string;
  briefAction?: CreativeAction; briefMode?: "chat" | "optimize"; reviewedPrompt?: string;
  cardBrief?: { kind: string; preserve: string[]; linkedInputs: { name: string; role: string; versionId?: string; version?: number; description?: string }[] };
  shotSource?: { board: string; shot: string; version: number };
  cardBasis?: string;
  canvasTarget?: CanvasChatTarget;
  studioProduction?: boolean;
  assetProfile?: { revision: number; fields: Record<string, string>; editing?: "profile" | "prompt" };
  medium?: "image" | "video" | "audio"; referencePurposes?: string[]; version?: string | number; targetId?: string; storyboardId?: string; boardVersion?: number; frozen?: boolean };
export type AppliedShot = { storyboardId: string; shotId: string; episodeId: string; shotNo: string; version: number; revisionCreated: boolean };
export type CreativeScope = { workspaceId: string; projectId: string };
export type ProductionReference = { id?: string; name: string; mediaType: string; versionId?: string; version?: string | number; role?: string;
  artworkKind?: string; sourceAssetId?: string; sourceName?: string };
export type ShotMediaOperation = {
  kind: "variant" | "region" | "first_frame" | "first_last" | "extend" | "replacement";
  sourceId?: string; sourceTaskId?: string; rectangle?: [number, number, number, number];
  startMs?: number; endMs?: number; renderDurationMs?: number; preserve?: string;
  reviewNoteId?: string; reviewAtMs?: number;
};
export type ProductionTrace = {
  kind: "text" | "image" | "video" | "audio";
  stage?: "platform" | "adapter";
  prompt: string;
  systemPrompt?: string;
  negativePrompt?: string;
  effectivePrompt?: string;
  settings: Record<string, string | number | boolean | string[]>;
  references: ProductionReference[];
  sources: string[];
  continuity?: ContinuityFact[];
  responseSchema?: object;
  edit?: ShotMediaOperation;
};
export type CreativePreview = {
  prompt: string; systemPrompt?: string; negativePrompt?: string; previewToken?: string; sources?: string[];
  references?: ProductionReference[]; trace?: ProductionTrace; continuity?: ContinuityFact[];
  outputAspectRatio?: string;
  supportedOutputAspectRatios?: string[];
  aspectRatioConflict?: { outputRatio: string; promptRatios: string[] };
};
export type ShotVisualInput = { id: string; versionId: string; digest: string; mediaDigest: string; role?: string; sourceAssetId?: string };
export type ShotVisualOption = { version: number; outputId: string; sourceProject: string; selection: ShotVisualInput;
  artworkKind: "image_generation" | "character_turnaround" | "character_expressions";
  basis: "bound" | "adopted" | "historical" | "shared"; sourceName?: string };
export type ShotVisualChoice = Partial<ShotVisualOption> & { id: string; name?: string;
  reason?: "conflict" | "missing" | "voice" | "changed" | "permission" | "unavailable"; boundVersion?: number; options?: ShotVisualOption[] };
export type PreferredShotVisual = { id: string; versionId: string; sourceAssetId?: string };
export function getShotVisualChoices(scope: CreativeScope, storyboardId: string, shotId: string, version: number,
  preferred: PreferredShotVisual | PreferredShotVisual[] | undefined, signal: AbortSignal) {
  const query = new URLSearchParams();
  for (const item of preferred ? Array.isArray(preferred) ? preferred : [preferred] : []) {
    query.append("preferredAsset", item.id);
    query.append("preferredVersion", item.versionId);
    query.append("preferredSource", item.sourceAssetId ?? "");
  }
  return request<ShotVisualChoice[]>(scope, `storyboards/${encodeURIComponent(storyboardId)}/shots/${encodeURIComponent(shotId)}/visual-inputs?${query}`, {
    signal, headers: { "If-Match": `"${version}"` },
  });
}
export type CreativeApproval = { visualInputs?: ShotVisualInput[]; mediaOperation?: ShotMediaOperation; approvedPrompt: string; referenceIds: string[]; previewToken?: string; creativeDirection?: string; outputAspectRatio?: string; replaceUnaccepted?: boolean };
export type ContinuityChange = { subject: string; subjectId?: string; attribute: string; value: string; effectiveFrom: "thisShot" | "afterShot" | "onlyThisShot" };
export type ContinuityFact = { id: string; subject: string; attribute: string; value: string; source: "script" | "creator" | "shot";
  evidence?: string; assetId?: string; episodeId?: string; shotNumber?: string; effectiveFrom?: ContinuityChange["effectiveFrom"] };

export class CreativeError extends Error {
  constructor(readonly code: string, readonly status: number, readonly turnRejected = false) {
    super(code);
  }
}

export function getShotGenerationReceipt(scope: CreativeScope, board: string, shot: string, key?: string, signal?: AbortSignal) {
  return request<{ taskId: string | null; pendingBinding: boolean }>(scope, `storyboards/${encodeURIComponent(board)}/shots/${encodeURIComponent(shot)}/generation-receipt`, {
    headers: key ? { "Idempotency-Key": key } : {}, signal,
  });
}

export function bindShotGenerationReceipt(scope: CreativeScope, board: string, shot: string, taskId: string) {
  return request<{ taskId: string; pendingBinding: boolean }>(scope, `storyboards/${encodeURIComponent(board)}/shots/${encodeURIComponent(shot)}/generation-receipt`, {
    method: "POST", body: JSON.stringify({ taskId }),
  });
}

function creativeFetch(scope: CreativeScope, path: string, init: RequestInit, accept = "application/json") {
  const headers = new Headers(init.headers);
  headers.set("Accept", accept);
  headers.set("Accept-Language", i18n.resolvedLanguage ?? "zh");
  if (init.body && typeof init.body === "string") headers.set("Content-Type", "application/json");
  const fetcher = createAuthenticatedFetcher({ workspaceId: scope.workspaceId });
  return fetcher(`/api/v1/projects/${encodeURIComponent(scope.projectId)}/${path}`, { ...init, headers, cache: "no-store" });
}

async function readData<T>(response: Response, isTurn = false): Promise<T> {
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok || !result || typeof result !== "object" || !("data" in result)) {
    const error = result && typeof result === "object" && "error" in result ? result.error : undefined;
    let code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "CREATIVE_REQUEST_FAILED";
    if (isTurn && response.status === 422 && result && typeof result === "object" && "detail" in result && Array.isArray(result.detail)) {
      const rejectsModelSettings = result.detail.some((item: unknown) => {
        if (!item || typeof item !== "object" || !("type" in item) || item.type !== "extra_forbidden" || !("loc" in item)) return false;
        const path = item.loc;
        return Array.isArray(path) && path.length === 2 && path[0] === "body" && path[1] === "aiOptions";
      });
      code = rejectsModelSettings ? "CREATIVE_MODEL_OPTIONS_UNSUPPORTED" : "CREATIVE_INPUT_INVALID";
    }
    throw new CreativeError(code, response.status, isTurn && response.status >= 400 && response.status < 500);
  }
  return result.data as T;
}

async function request<T>(scope: CreativeScope, path: string, init: RequestInit = {}): Promise<T> {
  return readData<T>(await creativeFetch(scope, path, init));
}

export function getConversation(scope: CreativeScope, topic: CreativeTopic, scopeKey: string, signal?: AbortSignal) {
  return request<CreativeConversation>(scope, `creative-assistant/conversation?${new URLSearchParams({ topic, scopeKey })}`, { signal });
}

type TurnInput = { topic: CreativeTopic; scopeKey: string; clientTurnId: string; expectedRevision: number; message: string; context: CreativeContext; referenceIds: string[]; aiOptions?: AiSelection; action?: "rewriteShotDescription" };

type CreativeUpdate = { type: "activity"; step: CreationStep } | { type: "approach"; text: string }
  | { type: "snapshot"; turn: CreativeTurn } | { type: "reconnecting" };
type Update = (update: CreativeUpdate) => void;
type TurnLocation = Pick<TurnInput, "topic" | "scopeKey" | "clientTurnId">;

function turnPath(turn: TurnLocation, operation: "stream" | "stop") {
  return `creative-assistant/conversation/turns/${encodeURIComponent(turn.clientTurnId)}/${operation}?${new URLSearchParams({ topic: turn.topic, scopeKey: turn.scopeKey })}`;
}

export function stopTurn(scope: CreativeScope, turn: TurnLocation) {
  return request<CreativeTurn>(scope, turnPath(turn, "stop"), { method: "POST" });
}

export function applyShotReply(scope: CreativeScope, turnId: string, scopeKey: string, replacement: string) {
  return request<AppliedShot>(scope, `creative-assistant/conversation/turns/${encodeURIComponent(turnId)}/apply-shot`,
    { method: "POST", body: JSON.stringify({ scopeKey, replacement }) });
}

export async function resumeTurn(scope: CreativeScope, turn: TurnLocation, signal: AbortSignal, onDelta: (text: string) => void, onUpdate?: Update) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await creativeFetch(scope, turnPath(turn, "stream"), { signal }, "text/event-stream");
      return await readTurnStream(response, onDelta, onUpdate);
    } catch (error) {
      const transient = error instanceof TypeError || error instanceof CreativeError
        && ["CREATIVE_STREAM_INTERRUPTED", "CREATIVE_TURN_NOT_FOUND"].includes(error.code);
      if (signal.aborted || !transient || attempt >= 4) throw error;
      onUpdate?.({ type: "reconnecting" });
      await new Promise<void>(resolve => window.setTimeout(resolve, Math.min(4000, 350 * 2 ** attempt)));
    }
  }
}

export async function sendTurn(scope: CreativeScope, body: TurnInput, signal: AbortSignal,
  onDelta: (text: string) => void, onUpdate?: Update) {
  const { aiOptions, ...turn } = body;
  const payload = aiOptions && Object.keys(aiOptions).length ? { ...turn, aiOptions } : turn;
  const init = { method: "POST", body: JSON.stringify(payload), signal };
  try {
    const response = await creativeFetch(scope, "creative-assistant/conversation/stream", init, "text/event-stream");
    return await readTurnStream(response, onDelta, onUpdate);
  } catch (error) {
    if (signal.aborted || !(error instanceof TypeError || error instanceof CreativeError && error.code === "CREATIVE_STREAM_INTERRUPTED")) throw error;
    onUpdate?.({ type: "reconnecting" });
    return resumeTurn(scope, body, signal, onDelta, onUpdate);
  }
}

async function readTurnStream(response: Response, onDelta: (text: string) => void, onUpdate?: Update) {
  if (!response.ok) return readData<CreativeConversation>(response, true);
  if (!response.body || !response.headers.get("Content-Type")?.includes("text/event-stream")) {
    throw new CreativeError("CREATIVE_STREAM_INTERRUPTED", 502);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let hasSnapshot = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";
      if (chunk.done && buffer) blocks.push(buffer);
      for (const block of blocks) {
        const event = decodeSseEvent(block);
        if (!event || !event.data || typeof event.data !== "object") continue;
        if (event.type === "snapshot" && "id" in event.data && "sequence" in event.data && onUpdate) {
          hasSnapshot = true;
          onUpdate({ type: "snapshot", turn: event.data as CreativeTurn });
        }
        if (!hasSnapshot && event.type === "delta" && "text" in event.data && typeof event.data.text === "string") onDelta(event.data.text);
        if (!hasSnapshot && event.type === "activity") {
          const step = readCreationStep(event.data);
          if (step) onUpdate?.({type: "activity", step});
        }
        if (!hasSnapshot && event.type === "approach" && "text" in event.data && typeof event.data.text === "string") onUpdate?.({type: "approach", text: event.data.text});
        if (event.type === "done" && "data" in event.data) return event.data.data as CreativeConversation;
        if (event.type === "error" && "code" in event.data && typeof event.data.code === "string") {
          throw new CreativeError(event.data.code, "status" in event.data && typeof event.data.status === "number" ? event.data.status : 502);
        }
      }
      if (chunk.done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  throw new CreativeError("CREATIVE_STREAM_INTERRUPTED", 502);
}

export function uploadReference(scope: CreativeScope, topic: CreativeTopic, file: File, signal?: AbortSignal) {
  const body = new FormData();
  body.set("topic", topic);
  body.set("file", file);
  return request<CreativeReference>(scope, "creative-assistant/references", { method: "POST", body, signal });
}

export interface ReferenceSegment {
  startMs: number; endMs: number; picture: string; camera: string; dialogue: string; sound: string;
}
export interface SourceCaption { startMs: number; endMs: number; text: string }
export interface ReferenceBreakdown { durationMs: number; cutsMs: number[]; detection: "complete" | "limited" | "manual"; captions?: SourceCaption[] }
export interface ReferenceDestination { episodeId: string; boardId?: string; boardVersion?: number }
export interface ReferenceShotResult { boardId: string; version: number; firstShotId: string; count: number }

export function inspectReferenceVideo(scope: CreativeScope, referenceId: string, signal?: AbortSignal) {
  return request<ReferenceBreakdown>(scope, `creative-assistant/references/${encodeURIComponent(referenceId)}/cuts`, { signal });
}
export function commitReferenceShots(scope: CreativeScope, referenceId: string, destination: ReferenceDestination,
  segments: ReferenceSegment[], key: string) {
  return request<ReferenceShotResult>(scope, `creative-assistant/references/${encodeURIComponent(referenceId)}/shots`, {
    method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ ...destination, segments }),
  });
}

export interface ImportedCreatorMedia {
  id: string;
  taskId: string;
  mediaUrl: string;
  mediaType: "image" | "video";
  fileName: string;
  source: "manual";
}

export function importShotCandidate(scope: CreativeScope, boardId: string, shotId: string, version: number, uploadId: string, sourceId?: string) {
  return request<{ candidate: ImportedCreatorMedia }>(
    scope, "shots/actions", { method: "POST", headers: { "If-Match": `"${version}"`, "Idempotency-Key": uploadId },
      body: JSON.stringify({ action: "importShotCandidate", targetId: shotId, payload: { storyboardId: boardId, uploadId, sourceId } }) });
}

export function importCanvasMedia(scope: CreativeScope, uploadId: string) {
  return request<{ candidate: ImportedCreatorMedia }>(scope, "creative-canvas/import", {
    method: "POST", body: JSON.stringify({ uploadId }),
  });
}

export function canvasGenerationRequest<T>(scope: CreativeScope, action: "review" | "submit" | "receipt", payload: unknown,
  key?: string, signal?: AbortSignal) {
  return request<T>(scope, `canvas-generation/${action}`, { method: "POST", headers: key ? { "Idempotency-Key": key } : {},
    body: JSON.stringify(payload), signal });
}

export async function prepareCreativePrompt(scope: CreativeScope, resource: "scripts" | "assets" | "shots", targetId: string, version: number,
  forAction: string, payload: Record<string, unknown>, aiOptions?: AiSelection, signal?: AbortSignal) {
  const epoch = getSessionEpoch();
  const init = { method: "POST", signal, headers: { "If-Match": `"${version}"` },
    body: JSON.stringify({ action: "prepareCreativePrompt", targetId, payload: { ...payload, forAction }, aiOptions }) };
  const path = `${resource}/actions`;
  try {
    return await request<CreativePreview>(scope, path, init);
  } catch (error) {
    // The preview only reads production inputs. Reuse them after the same login renews.
    if (!(error instanceof AuthSessionError) || error.code !== "AUTH_WRITE_RETRY_REQUIRED" || epoch !== getSessionEpoch()) throw error;
    return request<CreativePreview>(scope, path, init);
  }
}

export function prepareRecording(scope: CreativeScope, resourceId: string, approvedSpeechText?: string) {
  return request<CreativePreview>(scope, "audio-actions", { method: "POST", body: JSON.stringify({
    action: "preview_cue_recording", resourceId, approvedSpeechText,
  }) });
}

function continuityPath(storyboardId: string, shotId: string) {
  return `storyboards/${encodeURIComponent(storyboardId)}/shots/${encodeURIComponent(shotId)}/continuity`;
}

export function getContinuity(scope: CreativeScope, storyboardId: string, shotId: string, signal?: AbortSignal) {
  return request<{ version: number; facts: ContinuityFact[] }>(scope, continuityPath(storyboardId, shotId), { signal });
}

export function saveContinuity(scope: CreativeScope, storyboardId: string, shotId: string, expectedVersion: number, change: ContinuityChange, requestId: string) {
  return request<{ fact: ContinuityFact; facts: ContinuityFact[] }>(scope, continuityPath(storyboardId, shotId), { method: "POST",
    headers: { "Idempotency-Key": requestId }, body: JSON.stringify({ ...change, expectedVersion }) });
}
