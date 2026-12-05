import type { GenerationQuote, GenerationService } from "@/xingjing_generation_center/services";
import type { CreatorTaskInfo } from "@/xingjing_generation_center/contracts";
import type { ProductionTrace } from "@/xingjing_creative_assistant/api";
import type { AiOptions } from "@/xingjing_ai/overrides";
import type { CreationStep } from "@/xingjing_ai/creation-progress";

export type Locale = "zh" | "en" | "vi";

export interface WorkspaceProjectScope {
  readonly workspaceId: string;
  readonly projectId?: string;
  readonly episodeId?: string;
}

export interface GenerationCreditBalance {
  readonly currency: string;
  readonly availableMinor: number;
  readonly heldMinor: number;
}

export interface SessionContext {
  readonly user: { readonly id: string; readonly name: string };
  readonly workspace: { readonly id: string; readonly name: string };
  readonly project?: {
    readonly id: string;
    readonly name: string;
    readonly version: number;
    readonly status: string;
  };
  readonly episode?: { readonly id: string; readonly title: string };
  readonly permissions: readonly string[];
  readonly featureFlags: Readonly<Record<string, boolean>>;
}

export interface PageQuery {
  readonly pageToken?: string;
  readonly pageSize?: number;
  readonly sort?: string;
  readonly search?: string;
}

export interface FrozenScriptVersion {
  readonly id: string;
  readonly title: string;
  readonly version: number;
  readonly readingScript: boolean;
}

export interface FrozenScriptSources {
  readonly scripts: readonly FrozenScriptVersion[];
  readonly canManage: boolean;
}

export interface PageResult<T> {
  readonly total?: number;
  readonly items: readonly T[];
  readonly nextToken: string | null;
  readonly collectionVersion?: number;
  readonly requestId?: string;
  readonly qualityPolicy?: QualityPolicyDescriptor;
  readonly shotList?: ShotListInfo;
}

export interface ShotListInfo {
  readonly boards: readonly { id: string; episodeId: string; version: number; status: WorkStatus; count: number; selectedFrames?: number }[];
  readonly boardId: string | null;
  readonly canEdit?: boolean;
  readonly canGenerate?: boolean;
  readonly requestedBoardUnavailable?: boolean;
  readonly order: readonly string[];
  readonly offset: number;
}

export interface QualityPolicyDescriptor {
  readonly configured: boolean;
  readonly policyId?: string;
  readonly version?: number;
  readonly digest?: string;
  readonly keywordScreeningEnabled?: boolean;
  readonly rules?: {
    readonly minimum_duration_ms: number;
    readonly maximum_duration_ms: number;
    readonly max_adjacent_duration_delta_ms: number;
    readonly max_dialogue_characters_per_second: number;
    readonly require_scene_reference: boolean;
    readonly require_character_for_dialogue: boolean;
    readonly compliance_terms: readonly string[];
  };
}

export type AssetType = "character" | "scene" | "prop" | "costume" | "voice";
export type RightsStatus =
  "missing" | "pending" | "verified" | "expired" | "blocked";
export type WorkStatus =
  | "draft"
  | "not_started"
  | "queued"
  | "running"
  | "retrying"
  | "cancelling"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timeout"
  | "frozen";

export interface AssetVersion {
  readonly id: string;
  readonly versionNo: number;
  readonly profile?: Readonly<Record<string, string>>;
  readonly label?: string;
  readonly status: WorkStatus;
  readonly source: string;
  readonly mediaUrl?: string;
  readonly thumbnailUrl?: string;
  readonly createdAt: string;
  readonly createdBy?: string;
  readonly generatedAssetId?: string;
  readonly generatedMediaType?: "image" | "video";
  readonly imageCapability?: string | null;
  readonly assetContentSha256?: string;
}

export interface RightsRecord {
  readonly id?: string;
  readonly holder?: string;
  readonly licenseScope?: string;
  readonly allowedProjectIds?: readonly string[];
  readonly proofUploadId?: string;
  readonly validFrom?: string;
  readonly validTo?: string;
  readonly status: RightsStatus;
}

export type ProductionStep = "profile" | "reference" | "turnaround";
export interface LibraryImageProgress { state: string; taskId?: string; source: string; updatedAt?: string; outputId?: string | null; outputIds?: readonly string[]; hasOutput?: boolean }
export interface LibraryProduction {
  reference?: LibraryImageProgress;
  turnaround?: LibraryImageProgress;
  expression?: LibraryImageProgress;
  order?: { state: "active" | "done" | "failed"; step: ProductionStep; reason?: string | null; failedAt?: string } | null;
}
export interface ImageNeedShot {
  id: string;
  number: string;
  version?: number;
  sourceName?: string;
  reason?: "permission" | "unavailable" | "changed" | "conflict";
}
export interface EpisodeImageNeed {
  id: string;
  name: string;
  type: Exclude<AssetType, "voice">;
  priority: "cast" | "location" | "closeUp" | "recurring" | "optional";
  ready: ImageNeedShot[];
  missing: ImageNeedShot[];
  attention: ImageNeedShot[];
  reuseOptions?: readonly EpisodeImageReuseOption[];
}
export interface EpisodeImageReuseOption {
  id: string;
  name: string;
  description: string;
  profileVersionId: string;
  version: number;
  outputId: string;
  sourceProject: string;
  match: "sameName" | "alias";
}
export interface EpisodeImageNeeds {
  board: { id: string; version: number } | null;
  shots: number;
  remaining: number;
  items: EpisodeImageNeed[];
}
export interface ProductionRequest {
  runId: string; steps: ProductionStep[]; style: string; sources: Record<string, string>; redraw?: boolean;
  stepAiOptions?: Partial<Record<ProductionStep, Readonly<Partial<AiOptions>>>>;
  stepQuotes?: Partial<Record<"reference" | "turnaround", GenerationQuote>>;
}

export const characterArtworkKinds = ["image_generation", "character_turnaround", "character_expressions"] as const;
export type CharacterArtworkKind = typeof characterArtworkKinds[number];
export interface AdoptedArtwork {
  readonly generatedAssetId: string;
  readonly versionId?: string;
  readonly versionNo?: number;
  readonly creatorDirection?: string;
}

export interface AssetItem {
  readonly id: string;
  readonly projectId?: string;
  readonly type: AssetType;
  readonly name: string;
  readonly tags: readonly string[];
  readonly source: string;
  readonly status: WorkStatus;
  readonly rightsStatus: RightsStatus;
  readonly currentVersionId?: string;
  readonly version: number;
  readonly referenceCount: number;
  readonly updatedAt: string;
  readonly thumbnailUrl?: string;
  readonly description?: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly creativeSource?: { readonly scriptExcerpt?: string; readonly projectStyle?: string; readonly referenceDirection?: string };
  readonly versions: readonly AssetVersion[];
  readonly adoptedArtwork?: Readonly<Partial<Record<CharacterArtworkKind, AdoptedArtwork>>>;
  readonly rights?: RightsRecord;
  readonly affectedShotIds?: readonly string[];
  readonly jointSpeech?: readonly { name: string; assetId?: string }[];
}

export interface PromptVersion {
  readonly id: string;
  readonly versionNo: number;
  readonly type: "image" | "video" | "director" | "consistency" | "negative";
  readonly text: string;
  readonly negativeText?: string;
  readonly variables: Readonly<Record<string, string>>;
  readonly modelVersion?: string;
}

export interface StoryboardCandidate {
  readonly id: string;
  readonly version: number;
  readonly mediaUrl?: string;
  readonly thumbnailUrl?: string;
  readonly selected: boolean;
  readonly mediaType?: "image" | "video";
  readonly status: WorkStatus;
}

export interface ShotVersion {
  readonly id: string;
  readonly versionNo: number;
  readonly shotSize: string;
  readonly cameraMove: string;
  readonly durationMs: number;
  readonly dialogue?: string;
  readonly prompt?: string;
  readonly status: WorkStatus;
  readonly createdAt: string;
}

export interface QualityIssue {
  readonly id: string;
  readonly code: string;
  readonly severity: "info" | "warning" | "blocking";
  readonly message: string;
  readonly retryable?: boolean;
  readonly recoveryAction?: string;
}

export interface ShotSourceAnchor {
  readonly heading?: { readonly text: string; readonly start: number };
  readonly sceneId: string;
  readonly sceneTitle: string;
  readonly paragraphId: string;
  readonly kind: "action" | "dialogue" | "narration";
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface ShotItem {
  readonly id: string;
  readonly referenceClips?: readonly { referenceId: string; fileName: string; startMs: number; endMs: number; sound: string }[];
  readonly productionDirections?: {
    readonly audience: string;
    readonly evidence?: readonly { paragraphId: string; quote: string; visibleCue: string }[];
    readonly references: readonly { assetId: string; purpose: string }[];
    readonly image: string;
    readonly video: string;
    readonly audio: string;
  };
  readonly sourceAnchors?: readonly ShotSourceAnchor[];
  readonly sourceContext?: {
    readonly scriptVersionId: string;
    readonly scriptContentDigest: string;
    readonly assetSnapshotId: string;
    readonly directorConfirmationId: string;
    readonly directorCandidateId: string;
    readonly directorProfileDigest: string;
  } | null;
  readonly generationSubmissionPending?: boolean;
  readonly generationPendingReplaceable?: boolean;
  readonly generationPendingMediaType?: "image" | "video";
  readonly generationPendingReviewToken?: string;
  readonly storyboardId: string;
  readonly episodeId?: string;
  readonly shotNo: string;
  readonly sequenceNo: number;
  readonly version: number;
  readonly status: WorkStatus;
  readonly shotSize: string;
  readonly cameraMove: string;
  readonly durationMs: number;
  readonly dialogue?: string;
  readonly prompt?: string;
  readonly negativePrompt?: string;
  readonly promptTemplateId?: string;
  readonly promptVariables?: Readonly<Record<string, string>>;
  readonly promptModelAdapterVersion?: string;
  readonly assetReferences: readonly {
    readonly id: string;
    readonly versionId?: string;
    readonly type: AssetType;
    readonly name: string;
  }[];
  readonly generationStatus?: WorkStatus;
  readonly generationMediaType?: "image" | "video";
  readonly generationOutputCount?: number;
  readonly generatedCandidates?: readonly {
    readonly id: string;
    readonly taskId: string;
    readonly mediaType: "image" | "video";
    readonly mediaUrl: string;
    readonly source?: "manual";
    readonly fileName?: string;
  }[];
  readonly generationHistoryUnavailable?: boolean;
  readonly generationPreviewUrl?: string;
  readonly generationTaskId?: string;
  readonly generationFailure?: string;
  readonly generationCurrency?: string;
  readonly estimatedCostMinor?: number;
  readonly actualCostMinor?: number;
  readonly billingStatus?: string;
  readonly estimatedCredit?: number;
  readonly actualCredit?: number;
  readonly issueCount: number;
  readonly qualityIssues: readonly QualityIssue[];
  readonly candidates: readonly StoryboardCandidate[];
  readonly versions: readonly ShotVersion[];
  readonly prompts?: readonly PromptVersion[];
  readonly updatedAt: string;
}

export type BatchItemStatus = "succeeded" | "failed" | "cancelled" | "skipped";

export interface BatchItemResult {
  readonly id: string;
  readonly name?: string;
  readonly type?: AssetType;
  readonly description?: string | null;
  readonly status: BatchItemStatus;
  readonly message?: string;
  readonly code?: string;
  readonly retryable?: boolean;
  readonly version?: number;
}

export interface BatchReceipt {
  readonly operationId: string;
  readonly items: readonly BatchItemResult[];
  readonly succeeded: number;
  readonly failed: number;
  readonly requestId?: string;
}

export interface ExtractionHistory {
  readonly runs: readonly { readonly operationId: string; readonly savedAt: string; readonly count: number }[];
  readonly batch: BatchReceipt | null;
}

export interface TaskReceipt {
  readonly creatorImport?: { fileName: string; actorId: string; sourceId?: string | null; importedAt: string };
  readonly taskId: string;
  readonly productionTrace?: ProductionTrace;
  readonly capability?: string;
  readonly sourceVersionId?: string;
  readonly creator?: Pick<CreatorTaskInfo, "state" | "kind" | "sourceAssetId">;
  readonly submittedPrompt?: string;
  readonly submissionKey?: string;
  readonly nativeStage?: string;
  readonly queuePosition?: number;
  readonly detailUnavailable?: boolean;
  readonly executionUnconfirmed?: boolean;
  readonly waitingStopped?: boolean;
  readonly projectId?: string;
  readonly status: WorkStatus;
  readonly progress?: number;
  readonly statusUrl?: string;
  readonly requestId?: string;
  readonly downloadUrl?: string;
  readonly downloadExpiresAt?: string;
  readonly outputAssetIds?: readonly string[];
  readonly outputUrls?: readonly string[];
  readonly failureMessage?: string;
  readonly billingCurrency?: string;
  readonly estimatedCostMinor?: number;
  readonly actualCostMinor?: number;
  readonly billingStatus?: string;
}

export interface PromptTemplateItem {
  readonly id: string;
  readonly name: string;
  readonly mediaType: "image" | "video" | "both";
  readonly template: string;
  readonly negativePrompt: string;
  readonly variables: readonly string[];
  readonly modelAdapterVersions: readonly string[];
  readonly version: number;
  readonly usageCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PromptTemplateInput {
  readonly name: string;
  readonly mediaType: "image" | "video" | "both";
  readonly template: string;
  readonly negativePrompt: string;
  readonly variables: readonly string[];
  readonly modelAdapterVersions: readonly string[];
}

export interface AssetActionResult {
  readonly profileDraft?: AssetProfileDraft;
  readonly turnaroundPlan?: AssetProfileDraft;
  readonly asset?: AssetItem;
  readonly task?: TaskReceipt;
  readonly batch?: BatchReceipt;
  readonly message?: string;
  readonly requestId?: string;
}

export interface AssetProfileDraft {
  readonly fields: Readonly<Record<string, string>>;
  readonly usedScript: boolean;
  readonly assetVersion: number;
  readonly reply?: string;
  readonly excerpt?: string;
  readonly referenceNames?: readonly string[];
}

export type AssetDraftEvent =
  | { readonly type: "activity"; readonly step: CreationStep }
  | { readonly type: "sources"; readonly usedScript: boolean; readonly excerpt?: string }
  | { readonly type: "writing" }
  | { readonly type: "reply"; readonly text: string }
  | { readonly type: "field"; readonly key: string; readonly text: string };

export interface AssetDraftSettings {
  readonly locale: string;
  readonly aiOptions: Readonly<Partial<AiOptions>>;
}

export interface CharacterArtwork {
  readonly id: string;
  readonly capability: CharacterArtworkKind;
  readonly created_at: string;
  readonly views: readonly string[];
  readonly direction: string;
}

export interface CharacterArtworkPage {
  readonly items: readonly CharacterArtwork[];
  readonly total: number;
}

export interface ShotActionResult {
  readonly storyboardId?: string;
  readonly shot?: ShotItem;
  readonly shots?: readonly ShotItem[];
  readonly task?: TaskReceipt;
  readonly batch?: BatchReceipt;
  readonly issues?: readonly QualityIssue[];
  readonly qualityPolicy?: QualityPolicyDescriptor;
  readonly message?: string;
  readonly requestId?: string;
}

export type AssetAction =
  | "draftAssetProfile"
  | "recoverAssetProfile"
  | "draftTurnaroundPlan"
  | "recoverTurnaroundPlan"
  | "extractAssets"
  | "createAsset"
  | "updateAsset"
  | "createVersion"
  | "setPrimaryVersion"
  | "restoreVersion"
  | "saveRights"
  | "confirmRights"
  | "bindReference"
  | "generateReferenceImage"
  | "generateTurnaround"
  | "generateExpressions"
  | "adoptGenerationOutput"
  | "licenseMarketAsset"
  | "confirmAssets"
  | "batchUpdate"
  | "retryFailedItems";

export type ShotAction =
  | "generateShots"
  | "reviseStoryboard"
  | "updateShot"
  | "batchUpdate"
  | "reorder"
  | "splitShot"
  | "mergeShots"
  | "runQualityCheck"
  | "replaceShot"
  | "preflightImport"
  | "commitImport"
  | "createExport"
  | "savePrompt"
  | "confirmStoryboard"
  | "selectStoryboardCandidate"
  | "restoreVersion"
  | "retryFailedItems"
  | "generateShotMedia"
  | "adoptShotMedia";

export interface ActionInput<TAction extends string> {
  readonly action: TAction;
  readonly aiOptions?: Readonly<Partial<AiOptions>>;
  readonly idempotencyKey?: string;
  readonly targetId?: string;
  readonly version?: number;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export interface AssetListQuery extends PageQuery {
  readonly assetType?: AssetType;
  readonly rightsStatus?: RightsStatus;
  readonly status?: WorkStatus;
  readonly marketItemId?: string;
}

export interface ShotListQuery extends PageQuery {
  readonly omitHistory?: boolean;
  readonly browseStoryboard?: boolean;
  readonly storyboardId?: string;
  readonly includeQualityPolicy?: boolean;
  readonly status?: WorkStatus;
  readonly hasIssues?: boolean;
}

export interface UploadReceipt {
  readonly uploadId: string;
  readonly sha256: string;
  readonly fileName: string;
}

export interface RightsEvidenceUpload {
  readonly objectKey: string;
  readonly sha256: string;
  readonly fileName: string;
  readonly mediaType: string;
}

export interface SmartEpisodeInputs {
  number: number; title: string; canManage: boolean; scriptId: string | null;
  scriptState: "ready" | "missing" | "bind" | "stale" | "invalid" | "denied";
  directorState: "ready" | "waiting" | "missing" | "unconfirmed" | "denied";
  assetState: "ready" | "waiting" | "missing" | "bind" | "stale" | "denied";
  scriptTitle: string | null; version: number | null; sceneCount: number; candidateNumber: number | null;
  scriptVersionId: string | null; assetSnapshotId: string | null; confirmationId: string | null;
  assetCount: number; assetNames: Record<string, string>;
  boards: { id: string; version: number; shots: number; frozen: boolean }[];
  command: { key: string; payload: { episodeId: string; scriptVersionId: string; assetSnapshotId: string } } | null;
}
export interface SmartStoryboardInputs {
  episodes: { number: number; title: string; bound: boolean }[];
  selected: SmartEpisodeInputs | null;
}

export interface DirectionChoices { world: string; look: string; notes: string }
export interface ProjectArtDirection { style: string; design?: DirectionChoices | null; canGenerate: boolean }

export interface AssetsStoryboardPort {
  getReferenceImpact?(scope: WorkspaceProjectScope, assetId: string, signal: AbortSignal): Promise<import("./reference-impact").ReferenceImpact>;
  readArtStyle?(scope: WorkspaceProjectScope, signal?: AbortSignal): Promise<ProjectArtDirection>;
  saveArtStyle?(scope: WorkspaceProjectScope, previous: string, style: string, design: DirectionChoices): Promise<ProjectArtDirection>;
  getLibraryProduction?(scope: WorkspaceProjectScope, ids: string[], signal?: AbortSignal): Promise<Record<string, LibraryProduction>>;
  readEpisodeImageNeeds?(scope: WorkspaceProjectScope, signal: AbortSignal): Promise<EpisodeImageNeeds>;
  startLibraryProduction?(scope: WorkspaceProjectScope, input: ProductionRequest): Promise<{ accepted: number; skipped: number }>;
  getCharacterArtworks?(scope: WorkspaceProjectScope, assetId: string, offset: number, limit: number, signal?: AbortSignal, capability?: CharacterArtworkKind): Promise<CharacterArtworkPage>;
  getSmartInputs?(scope: WorkspaceProjectScope, signal?: AbortSignal): Promise<SmartStoryboardInputs>;
  getFrozenScriptSources?(scope: WorkspaceProjectScope, signal?: AbortSignal): Promise<FrozenScriptSources>;
  getExtractionHistory?(scope: WorkspaceProjectScope, version: string, operationId?: string, signal?: AbortSignal): Promise<ExtractionHistory>;
  getAsset?(
    scope: WorkspaceProjectScope,
    assetId: string,
    signal?: AbortSignal,
  ): Promise<AssetItem>;
  getSessionContext(
    scope: WorkspaceProjectScope,
    signal?: AbortSignal,
  ): Promise<SessionContext>;
  listAssets(
    scope: WorkspaceProjectScope,
    query?: AssetListQuery,
    signal?: AbortSignal,
  ): Promise<PageResult<AssetItem>>;
  listMarketAssets(
    scope: WorkspaceProjectScope,
    query?: AssetListQuery,
    signal?: AbortSignal,
  ): Promise<PageResult<AssetItem>>;
  listShots(
    scope: WorkspaceProjectScope,
    query?: ShotListQuery,
    signal?: AbortSignal,
  ): Promise<PageResult<ShotItem>>;
  listPromptTemplates(
    scope: WorkspaceProjectScope,
    signal?: AbortSignal,
  ): Promise<readonly PromptTemplateItem[]>;
  createPromptTemplate(
    scope: WorkspaceProjectScope,
    input: PromptTemplateInput,
    signal?: AbortSignal,
  ): Promise<PromptTemplateItem>;
  updatePromptTemplate(
    scope: WorkspaceProjectScope,
    promptId: string,
    version: number,
    input: PromptTemplateInput,
    signal?: AbortSignal,
  ): Promise<PromptTemplateItem>;
  archivePromptTemplate(
    scope: WorkspaceProjectScope,
    promptId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<void>;
  assetAction(
    scope: WorkspaceProjectScope,
    input: ActionInput<AssetAction> & { readonly draftSettings?: AssetDraftSettings },
    signal?: AbortSignal,
    onDraftEvent?: (event: AssetDraftEvent) => void,
  ): Promise<AssetActionResult>;
  getGenerationServices?(scope: WorkspaceProjectScope, capabilities: readonly string[], signal?: AbortSignal, mediaType?: "image" | "video", model?: string): Promise<readonly GenerationService[]>;
  readonly getGenerationCreditBalance?: (workspaceId: string, signal: AbortSignal) => Promise<GenerationCreditBalance | null>;
  getLatestCharacterImage?(scope: WorkspaceProjectScope, assetId: string, signal?: AbortSignal): Promise<TaskReceipt | null>;
  getAssetGenerationReceipt?(scope: WorkspaceProjectScope, assetId: string, sourceVersionId: string, idempotencyKey: string, signal?: AbortSignal): Promise<TaskReceipt | null>;
  getGenerationTask(
    scope: WorkspaceProjectScope,
    task: Pick<TaskReceipt, "taskId"> & Partial<TaskReceipt>,
    signal?: AbortSignal,
  ): Promise<TaskReceipt>;
  downloadRightsEvidence?(scope: WorkspaceProjectScope, asset: AssetItem, recordId: string, signal?: AbortSignal): Promise<Blob>;
  uploadRightsEvidence(
    scope: WorkspaceProjectScope,
    asset: AssetItem,
    file: File,
    signal?: AbortSignal,
  ): Promise<RightsEvidenceUpload>;
  shotAction(
    scope: WorkspaceProjectScope,
    input: ActionInput<ShotAction>,
    signal?: AbortSignal,
  ): Promise<ShotActionResult>;
  uploadImportFile(
    scope: WorkspaceProjectScope,
    file: File,
    signal?: AbortSignal,
  ): Promise<UploadReceipt>;
}

export function moveStableItem<T extends { readonly id: string }>(
  items: readonly T[],
  id: string,
  delta: -1 | 1,
): T[] {
  const currentIndex = items.findIndex((item) => item.id === id);
  if (currentIndex < 0) return [...items];
  const nextIndex = Math.max(
    0,
    Math.min(items.length - 1, currentIndex + delta),
  );
  if (nextIndex === currentIndex) return [...items];
  const next = [...items];
  const [moved] = next.splice(currentIndex, 1);
  if (moved) next.splice(nextIndex, 0, moved);
  return next;
}

export function failedBatchItemIds(
  items: readonly BatchItemResult[],
): string[] {
  return items
    .filter((item) => item.status !== "succeeded" && item.retryable === true)
    .map((item) => item.id);
}
