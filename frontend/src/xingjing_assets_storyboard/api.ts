import type { AiOptions } from "@/xingjing_ai/overrides";
import { readCreationStep } from "@/xingjing_ai/creation-progress";
import { generationServicesPath, type GenerationService } from "@/xingjing_generation_center/services";
import { AuthSessionError, createAuthenticatedFetcher, getSessionEpoch } from "@/utils/auth";
import { decodeSseEvent, type SseEvent } from "@/xingjing_platform_runtime/sse";
import i18n from "@/i18n";
import type {
  ActionInput,
  AssetAction,
  AssetActionResult,
  AssetDraftEvent,
  AssetDraftSettings,
  AssetItem,
  AssetListQuery,
  EpisodeImageNeeds,
  LibraryProduction,
  ProjectArtDirection,
  AssetsStoryboardPort,
  CharacterArtworkPage,
  ExtractionHistory,
  FrozenScriptSources,
  PageResult,
  PromptTemplateItem,
  ShotAction,
  ShotActionResult,
  ShotItem,
  SmartStoryboardInputs,
  ShotListQuery,
  TaskReceipt,
  RightsEvidenceUpload,
  UploadReceipt,
  WorkspaceProjectScope,
} from "./contracts";

interface MarketItemPayload {
  readonly id: string;
  readonly source_workspace_id: string;
  readonly source_version_id: string;
  readonly title: string;
  readonly template_kind: string | null;
  readonly tags: readonly string[];
  readonly price_minor: number;
  readonly rights: {
    readonly id: string;
    readonly scope: string;
    readonly commercial_use: boolean;
    readonly inheritable_scopes: readonly string[];
    readonly allow_fork: boolean;
  };
  readonly revision: number;
  readonly published_at: string;
}

interface MarketPagePayload {
  readonly items: readonly MarketItemPayload[];
  readonly next_cursor: string | null;
}

interface ResponseMeta {
  readonly requestId?: string;
  readonly page?: { readonly nextToken?: string | null; readonly total?: number };
  readonly collectionVersion?: number;
  readonly qualityPolicy?: import("./contracts").QualityPolicyDescriptor;
  readonly shotList?: import("./contracts").ShotListInfo;
}

interface Envelope<T> {
  readonly data: T;
  readonly meta?: ResponseMeta;
}

type ReadSuccess<T> = (response: Response, requestId: string) => Promise<Envelope<T>>;

interface ErrorEnvelope {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly retryable?: boolean;
    readonly details?: unknown;
  };
  readonly meta?: ResponseMeta;
}

interface GenerationTaskDetailPayload {
  readonly productionTrace?: TaskReceipt["productionTrace"] | null;
  readonly creatorImport?: TaskReceipt["creatorImport"];
  readonly task: {
    readonly task_id: string;
    readonly status: TaskReceipt["status"];
    readonly output_asset_ids: readonly string[];
    readonly request?: { readonly capability?: string; readonly prompt?: string };
    readonly creator?: TaskReceipt["creator"];
    readonly failure?: { readonly message?: string } | null;
  };
  readonly generatedAssets: readonly { readonly asset_id: string }[];
  readonly progress?: {
    readonly latest?: { readonly percent?: number } | null;
    readonly queue_position?: number | null;
    readonly nativeExecution?: { readonly status?: string } | null;
    readonly modelReservation?: { readonly submissionUnconfirmed?: boolean };
  } | null;
  readonly billing?: {
    readonly currency?: string;
    readonly estimated_minor?: number;
    readonly actual_minor?: number;
    readonly status?: string;
  } | null;
}

interface IdentitySessionContext {
  readonly user?: {
    readonly id?: string;
    readonly displayName?: string;
    readonly email?: string;
  };
  readonly currentWorkspace?: {
    readonly id?: string;
    readonly name?: string;
    readonly role?: string;
    readonly status?: string;
  };
}

export class AssetsStoryboardApiError extends Error {
  constructor(
    public readonly status: number | null,
    public readonly code: string,
    message: string,
    public readonly requestId?: string,
    public readonly retryable = false,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AssetsStoryboardApiError";
  }
}

export interface AssetsStoryboardApiOptions {
  readonly fetcher?: typeof fetch;
  readonly baseUrl?: string;
  readonly createId?: () => string;
  readonly getAccessToken?: () => string | null | Promise<string | null>;
}

export function createAssetRequestKey(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

function currentLocale(): string {
  return i18n.resolvedLanguage ?? i18n.language ?? "zh";
}

export function captureAssetDraftSettings(options: Readonly<Partial<AiOptions>> = {}): AssetDraftSettings {
  return {
    locale: currentLocale(),
    aiOptions: { ...options },
  };
}

function networkError(requestId: string, cause?: unknown) {
  return new AssetsStoryboardApiError(null, "NETWORK_ERROR", i18n.t("errors:network_error"), requestId, true, cause);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isDraftEnvelope(value: unknown, key: "profileDraft" | "turnaroundPlan"): value is Envelope<AssetActionResult> {
  if (!isRecord(value) || !isRecord(value.data)) return false;
  const draft = value.data[key];
  if (!isRecord(draft)) return false;
  return Number.isSafeInteger(draft.assetVersion) && typeof draft.usedScript === "boolean" &&
    isRecord(draft.fields) && Object.values(draft.fields).every((field) => typeof field === "string") &&
    (draft.reply === undefined || typeof draft.reply === "string") &&
    (draft.excerpt === undefined || typeof draft.excerpt === "string") &&
    (draft.referenceNames === undefined || Array.isArray(draft.referenceNames) && draft.referenceNames.every(name => typeof name === "string"));
}

function draftUpdate({ type, data }: SseEvent): AssetDraftEvent | undefined {
  if (!isRecord(data)) return;
  if (type === "activity") {
    const step = readCreationStep(data);
    if (step) return { type, step };
  }
  if (type === "stage" && data.stage === "writing") return { type: "writing" };
  if (type === "stage" && data.stage === "sources" && typeof data.usedScript === "boolean") {
    return { type: "sources", usedScript: data.usedScript, ...(typeof data.excerpt === "string" ? { excerpt: data.excerpt } : {}) };
  }
  if (type === "reply" && typeof data.text === "string") return { type, text: data.text };
  if (type === "field" && typeof data.key === "string" && typeof data.text === "string") {
    return { type, key: data.key, text: data.text };
  }
}

async function readAssetDraft(
  response: Response,
  requestId: string,
  key: "profileDraft" | "turnaroundPlan",
  signal?: AbortSignal,
  onEvent?: (event: AssetDraftEvent) => void,
): Promise<Envelope<AssetActionResult>> {
  const complete = (body: unknown) => {
    if (!isDraftEnvelope(body, key)) throw networkError(requestId);
    return body;
  };
  const interrupted = (cause: unknown): never => {
    signal?.throwIfAborted();
    throw networkError(requestId, cause);
  };
  if (response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "text/event-stream") {
    return complete(await response.json().catch(interrupted));
  }
  const reader = response.body?.getReader();
  if (!reader) throw networkError(requestId);
  const session = getSessionEpoch();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read().catch(interrupted);
      signal?.throwIfAborted();
      if (getSessionEpoch() !== session) throw new AuthSessionError("AUTH_SESSION_CHANGED", 409);
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";
      if (chunk.done && buffer) blocks.push(buffer);
      for (const block of blocks) {
        const event = decodeSseEvent(block);
        if (!event) continue;
        if (event.type === "done") return complete(event.data);
        if (event.type === "error") {
          const error = event.data;
          if (!isRecord(error) || typeof error.code !== "string" || typeof error.status !== "number") throw networkError(requestId);
          throw new AssetsStoryboardApiError(error.status, error.code, i18n.t("errors:unknown_error"), requestId,
            error.code === "ASSET_PROFILE_IN_PROGRESS" || error.status >= 500);
        }
        const update = draftUpdate(event);
        if (update) onEvent?.(update);
        signal?.throwIfAborted();
      }
      if (chunk.done) throw networkError(requestId);
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

function requireProject(scope: WorkspaceProjectScope): string {
  if (!scope.projectId?.trim())
    throw new Error("projectId is required for this operation");
  return encodeURIComponent(scope.projectId);
}

function actionProject(
  scope: WorkspaceProjectScope,
  input: ActionInput<AssetAction>,
): string {
  if (scope.projectId?.trim()) return scope.projectId;
  const ownerProjectId = input.payload?.ownerProjectId;
  if (typeof ownerProjectId !== "string" || !ownerProjectId.trim()) {
    throw new Error(
      "ownerProjectId is required when an asset action starts from the workspace library",
    );
  }
  return ownerProjectId;
}

function stableFingerprint(
  scope: WorkspaceProjectScope,
  path: string,
  body: unknown,
): string {
  return `${scope.workspaceId}:${scope.projectId ?? "workspace"}:${path}:${JSON.stringify(body)}`;
}

async function sha256(file: File): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    await file.arrayBuffer(),
  );
  return Array.from(new Uint8Array(digest), (part) =>
    part.toString(16).padStart(2, "0"),
  ).join("");
}

function marketAssetType(kind: string | null): AssetItem["type"] {
  if (kind === "character") return "character";
  if (kind === "storyboard") return "scene";
  if (kind === "style") return "costume";
  if (kind === "message") return "voice";
  return "prop";
}

function marketAsset(item: MarketItemPayload, referenceCount = 0): AssetItem {
  return {
    id: item.id,
    type: marketAssetType(item.template_kind),
    name: item.title,
    tags: item.tags,
    source: "marketplace",
    status: "frozen",
    rightsStatus: "verified",
    currentVersionId: item.source_version_id,
    version: item.revision,
    referenceCount,
    updatedAt: item.published_at,
    metadata: {
      marketItemId: item.id,
      sourceWorkspaceId: item.source_workspace_id,
      templateKind: item.template_kind,
      priceMinor: item.price_minor,
      commercialUse: item.rights.commercial_use,
      inheritableScopes: item.rights.inheritable_scopes,
      allowFork: item.rights.allow_fork,
      sourceVersionId: item.source_version_id,
      marketRevision: item.revision,
    },
    versions: [
      {
        id: item.source_version_id,
        versionNo: item.revision,
        status: "frozen",
        source: "marketplace",
        createdAt: item.published_at,
      },
    ],
    rights: {
      id: item.rights.id,
      licenseScope: item.rights.scope,
      status: "verified",
    },
  };
}

export function createAssetsStoryboardApi(
  options: AssetsStoryboardApiOptions = {},
): AssetsStoryboardPort {
  const fetcher = createAuthenticatedFetcher({ fetcher: options.fetcher });
  const createId = options.createId ?? createAssetRequestKey;
  const baseUrl = options.baseUrl ?? "/api/v1";
  const replayKeys = new Map<string, string>();

  async function request<T>(
    scope: WorkspaceProjectScope,
    path: string,
    init: RequestInit = {},
    signal?: AbortSignal,
    readSuccess?: ReadSuccess<T>,
  ): Promise<Envelope<T>> {
    const requestId = createId();
    const headers = new Headers(init.headers);
    if (!headers.has("Accept")) headers.set("Accept", "application/json");
    if (!headers.has("Accept-Language")) headers.set("Accept-Language", currentLocale());
    headers.set("X-Request-Id", requestId);
    const token = await options.getAccessToken?.();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    let response: Response;
    try {
      response = await fetcher(`${baseUrl}${path}`, {
        ...init,
        headers,
        signal,
        credentials: "include",
      });
    } catch (cause) {
      if (
        signal?.aborted ||
        (cause instanceof Error && cause.name === "AbortError")
      )
        throw cause;
      throw networkError(requestId, cause);
    }
    const responseId = response.headers.get("X-Request-Id") ?? requestId;
    if (response.ok && readSuccess) return readSuccess(response, responseId);
    const raw: unknown = await response.json().catch(() => undefined);
    const body = (isRecord(raw) ? raw : {}) as Partial<Envelope<T>> & ErrorEnvelope;
    if (!response.ok) {
      throw new AssetsStoryboardApiError(
        response.status,
        body.error?.code ?? "REQUEST_FAILED",
        body.error?.message ?? "请求失败",
        body.meta?.requestId ?? responseId,
        body.error?.retryable ?? (body.error?.code === "ASSET_PROFILE_IN_PROGRESS" || response.status >= 500),
        body.error?.details,
      );
    }
    return { data: body.data as T, meta: body.meta };
  }

  async function list<T>(
    scope: WorkspaceProjectScope,
    path: string,
    query: AssetListQuery | ShotListQuery,
    defaultSort: string,
    signal?: AbortSignal,
  ): Promise<PageResult<T>> {
    const search = new URLSearchParams({
      pageSize: String(query.pageSize ?? 20),
      sort: query.sort ?? defaultSort,
    });
    if (query.pageToken) search.set("pageToken", query.pageToken);
    if (query.search) search.set("search", query.search);
    if (query.status) search.set("status", query.status);
    if ("assetType" in query && query.assetType)
      search.set("assetType", query.assetType);
    if ("rightsStatus" in query && query.rightsStatus)
      search.set("rightsStatus", query.rightsStatus);
    if ("hasIssues" in query && query.hasIssues !== undefined)
      search.set("hasIssues", String(query.hasIssues));
    if (scope.episodeId) search.set("episodeId", scope.episodeId);
    if ("storyboardId" in query && query.storyboardId) search.set("storyboardId", query.storyboardId);
    if ("browseStoryboard" in query && query.browseStoryboard) search.set("browseStoryboard", "true");
    if ("includeQualityPolicy" in query && query.includeQualityPolicy) search.set("includeQualityPolicy", "true");
    if ("omitHistory" in query && query.omitHistory) search.set("omitHistory", "true");
    const response = await request<readonly T[]>(
      scope,
      `${path}?${search}`,
      {},
      signal,
    );
    return {
      items: response.data,
      nextToken: response.meta?.page?.nextToken ?? null,
      total: response.meta?.page?.total,
      collectionVersion: response.meta?.collectionVersion,
      qualityPolicy: response.meta?.qualityPolicy,
      shotList: response.meta?.shotList,
      requestId: response.meta?.requestId,
    };
  }

  async function action<T, TAction extends string>(
    scope: WorkspaceProjectScope,
    path: string,
    input: ActionInput<TAction>,
    signal?: AbortSignal,
    draft?: { settings: AssetDraftSettings; stream: boolean; read: ReadSuccess<T> },
  ): Promise<T> {
    const payload =
      (input.action === "commitImport" || input.action === "generateShots") &&
      scope.episodeId &&
      !input.payload?.episodeId
        ? { ...input.payload, episodeId: scope.episodeId }
        : (input.payload ?? {});
    const aiOptions = draft?.settings.aiOptions ?? input.aiOptions;
    const body = { action: input.action, targetId: input.targetId, payload, ...(aiOptions ? { aiOptions } : {}) };
    const fingerprint = stableFingerprint(scope, path, {
      ...body,
      ...(draft ? { action: input.action === "recoverAssetProfile" ? "draftAssetProfile" : input.action === "recoverTurnaroundPlan" ? "draftTurnaroundPlan" : input.action, locale: draft.settings.locale } : {}),
      version: input.version ?? null,
    });
    const idempotencyKey = input.idempotencyKey ?? replayKeys.get(fingerprint) ?? createId();
    replayKeys.set(fingerprint, idempotencyKey);
    const headers = new Headers({
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    });
    if (draft) headers.set("Accept-Language", draft.settings.locale);
    if (draft?.stream) headers.set("Accept", "text/event-stream");
    if (input.version !== undefined)
      headers.set("If-Match", `"${input.version}"`);
    const response = await request<T>(
      scope,
      path,
      { method: "POST", headers, body: JSON.stringify(body) },
      signal,
      draft?.read,
    );
    if (replayKeys.get(fingerprint) === idempotencyKey) replayKeys.delete(fingerprint);
    return response.data;
  }

  return {
    getSessionContext: async (scope, signal) => {
      const raw = (
        await request<IdentitySessionContext>(
          scope,
          "/session/context",
          {},
          signal,
        )
      ).data;
      const workspace = raw.currentWorkspace;
      if (!raw.user?.id || !workspace?.id || workspace.status !== "ACTIVE") {
        throw new AssetsStoryboardApiError(
          403,
          "WORKSPACE_CONTEXT_REQUIRED",
          "当前没有可用工作区",
        );
      }
      const permissions =
        workspace.role === "OWNER" ||
        workspace.role === "ADMIN" ||
        workspace.role === "PLATFORM_ADMIN"
          ? ["asset.view", "asset.manage", "shot.view", "shot.manage"]
          : ["asset.view", "shot.view"];
      return {
        user: {
          id: raw.user.id,
          name: raw.user.displayName ?? raw.user.email ?? raw.user.id,
        },
        workspace: { id: workspace.id, name: workspace.name ?? workspace.id },
        permissions,
        featureFlags: {},
      };
    },
    async getFrozenScriptSources(scope, signal) {
      const path = `/projects/${requireProject(scope)}/assets/sources/frozen-scripts`;
      return (await request<FrozenScriptSources>(scope, path, {}, signal)).data;
    },
    async getSmartInputs(scope, signal) {
      const query = scope.episodeId ? "?" + new URLSearchParams({ episode: scope.episodeId }).toString() : "";
      const path = `/projects/${requireProject(scope)}/episodes/storyboard-inputs${query}`;
      return (await request<SmartStoryboardInputs>(scope, path, { cache: "no-store" }, signal)).data;
    },
    async getExtractionHistory(scope, version, operationId, signal) {
      const query = new URLSearchParams({ scriptVersionId: version });
      if (operationId) query.set("operationId", operationId);
      return (await request<ExtractionHistory>(scope, `/projects/${requireProject(scope)}/assets/extractions?${query}`, {}, signal)).data;
    },
    async getAsset(scope, assetId, signal) {
      const base = scope.projectId
        ? `/projects/${requireProject(scope)}/assets`
        : `/workspaces/${encodeURIComponent(scope.workspaceId)}/assets`;
      const result = await request<{ asset: AssetItem }>(scope, `${base}/${encodeURIComponent(assetId)}`, {}, signal);
      return result.data.asset;
    },
    async readArtStyle(scope, signal) {
      return (await request<ProjectArtDirection>(scope, `/projects/${requireProject(scope)}/assets/production/style`, {}, signal)).data;
    },
    async saveArtStyle(scope, previous, style, design) {
      return (await request<ProjectArtDirection>(scope, `/projects/${requireProject(scope)}/assets/production/style`,
        { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ previous, style, design }) })).data;
    },
    async getLibraryProduction(scope, ids, signal) {
      return (await request<Record<string, LibraryProduction>>(scope, `/projects/${requireProject(scope)}/assets/production/status`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) }, signal)).data;
    },
    async readEpisodeImageNeeds(scope, signal) {
      if (!scope.episodeId) throw new Error("Episode required");
      const query = new URLSearchParams({ episodeId: scope.episodeId });
      return (await request<EpisodeImageNeeds>(scope, `/projects/${requireProject(scope)}/shots/image-needs?${query}`, {}, signal)).data;
    },
    async startLibraryProduction(scope, input) {
      return (await request<{accepted: number; skipped: number}>(scope, `/projects/${requireProject(scope)}/assets/production/orders`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })).data;
    },
    listAssets: (scope, query = {}, signal) =>
      list<AssetItem>(
        scope,
        scope.projectId
          ? `/projects/${requireProject(scope)}/assets`
          : `/workspaces/${encodeURIComponent(scope.workspaceId)}/assets`,
        query,
        "updatedAt:desc,id:desc",
        signal,
      ),
    async listMarketAssets(scope, query = {}, signal) {
      if (query.marketItemId) {
        const itemPath = `/market/items/${encodeURIComponent(query.marketItemId)}`;
        const [detail, usage] = await Promise.all([
          request<MarketItemPayload>(scope, itemPath, {}, signal),
          request<{ reference_count: number }>(
            scope,
            `${itemPath}/usage`,
            {},
            signal,
          ),
        ]);
        return {
          items: [marketAsset(detail.data, usage.data.reference_count)],
          nextToken: null,
          requestId: detail.meta?.requestId,
        };
      }
      const search = new URLSearchParams({
        page_size: String(Math.min(query.pageSize ?? 20, 100)),
      });
      if (query.pageToken) search.set("cursor", query.pageToken);
      if (query.search) search.set("search", query.search);
      const kind =
        query.assetType === "character"
          ? "character"
          : query.assetType === "scene"
            ? "storyboard"
            : query.assetType === "costume"
              ? "style"
              : query.assetType === "voice"
                ? "message"
                : query.assetType === "prop"
                  ? "project"
                  : undefined;
      if (kind) search.append("kind", kind);
      const page = await request<MarketPagePayload>(
        scope,
        `/market/items?${search}`,
        {},
        signal,
      );
      const items = page.data.items
        .map(marketAsset)
        .filter(
          (item) =>
            !query.rightsStatus || item.rightsStatus === query.rightsStatus,
        );
      return {
        items,
        nextToken: page.data.next_cursor,
        requestId: page.meta?.requestId,
      };
    },
    async getReferenceImpact(scope, assetId, signal) {
      const path = `/projects/${requireProject(scope)}/assets/${encodeURIComponent(assetId)}/reference-impact`;
      return (await request<import("./reference-impact").ReferenceImpact>(scope, path, { cache: "no-store" }, signal)).data;
    },
    listShots: (scope, query = {}, signal) =>
      list<ShotItem>(
        scope,
        `/projects/${requireProject(scope)}/shots`,
        query,
        "sequenceNo:asc,id:asc",
        signal,
      ),
    listPromptTemplates: async (scope, signal) =>
      (
        await request<readonly PromptTemplateItem[]>(
          scope,
          `/projects/${requireProject(scope)}/prompt-templates`,
          {},
          signal,
        )
      ).data,
    async createPromptTemplate(scope, input, signal) {
      const path = `/projects/${requireProject(scope)}/prompt-templates`;
      const fingerprint = stableFingerprint(scope, path, input);
      const idempotencyKey = replayKeys.get(fingerprint) ?? createId();
      replayKeys.set(fingerprint, idempotencyKey);
      const response = await request<PromptTemplateItem>(
        scope,
        path,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify(input),
        },
        signal,
      );
      replayKeys.delete(fingerprint);
      return response.data;
    },
    async updatePromptTemplate(scope, promptId, version, input, signal) {
      const path = `/projects/${requireProject(scope)}/prompt-templates/${encodeURIComponent(promptId)}`;
      const fingerprint = stableFingerprint(scope, path, { version, ...input });
      const idempotencyKey = replayKeys.get(fingerprint) ?? createId();
      replayKeys.set(fingerprint, idempotencyKey);
      const response = await request<PromptTemplateItem>(
        scope,
        path,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
            "If-Match": `"${version}"`,
          },
          body: JSON.stringify(input),
        },
        signal,
      );
      replayKeys.delete(fingerprint);
      return response.data;
    },
    async archivePromptTemplate(scope, promptId, version, signal) {
      const path = `/projects/${requireProject(scope)}/prompt-templates/${encodeURIComponent(promptId)}`;
      const fingerprint = stableFingerprint(scope, path, {
        version,
        operation: "archive",
      });
      const idempotencyKey = replayKeys.get(fingerprint) ?? createId();
      replayKeys.set(fingerprint, idempotencyKey);
      await request<PromptTemplateItem>(
        scope,
        path,
        {
          method: "DELETE",
          headers: {
            "Idempotency-Key": idempotencyKey,
            "If-Match": `"${version}"`,
          },
        },
        signal,
      );
      replayKeys.delete(fingerprint);
    },
    async assetAction(scope, input, signal, onDraftEvent) {
      if (input.action === "licenseMarketAsset") {
        if (!input.targetId || input.version === undefined)
          throw new Error("market item and revision are required");
        const sourceVersionId = input.payload?.sourceVersionId;
        const projectName = input.payload?.projectName;
        const intendedCommercialUse = input.payload?.intendedCommercialUse;
        const requestedInheritableScopes =
          input.payload?.requestedInheritableScopes;
        if (
          typeof sourceVersionId !== "string" ||
          typeof projectName !== "string" ||
          typeof intendedCommercialUse !== "boolean" ||
          !Array.isArray(requestedInheritableScopes)
        ) {
          throw new Error("market fork input is incomplete");
        }
        const forkBody = {
          market_item_id: input.targetId,
          expected_market_revision: input.version,
          expected_source_version_id: sourceVersionId,
          project_name: projectName,
          intended_commercial_use: intendedCommercialUse,
          requested_inheritable_scopes: requestedInheritableScopes,
        };
        const fingerprint = stableFingerprint(scope, "/forks", forkBody);
        const idempotencyKey = replayKeys.get(fingerprint) ?? createId();
        replayKeys.set(fingerprint, idempotencyKey);
        const fork = await request<{ target_project_id: string }>(
          scope,
          "/forks",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": idempotencyKey,
            },
            body: JSON.stringify(forkBody),
          },
          signal,
        );
        replayKeys.delete(fingerprint);
        return { message: `已创建授权副本项目 ${fork.data.target_project_id}` };
      }
      const projectId = actionProject(scope, input);
      const turnaround = input.action === "draftTurnaroundPlan" || input.action === "recoverTurnaroundPlan";
      const isProfile = input.action === "draftAssetProfile" || input.action === "recoverAssetProfile" || turnaround;
      return action<AssetActionResult, AssetAction>(
        scope,
        `/projects/${encodeURIComponent(projectId)}/assets/actions`,
        input,
        signal,
        isProfile ? {
          settings: input.draftSettings ?? captureAssetDraftSettings(input.aiOptions),
          stream: Boolean(onDraftEvent),
          read: (response, requestId) => readAssetDraft(response, requestId,
            turnaround ? "turnaroundPlan" : "profileDraft", signal, onDraftEvent),
        } : undefined,
      );
    },
    async downloadRightsEvidence(scope, asset, recordId, signal) {
      const projectId = scope.projectId ?? asset.projectId;
      if (!projectId) throw new AssetsStoryboardApiError(404, "ASSET_NOT_FOUND", "");
      const headers = new Headers({ "X-Request-Id": createId() });
      const token = await options.getAccessToken?.();
      if (token) headers.set("Authorization", `Bearer ${token}`);
      const path = [projectId, asset.id, recordId].map(encodeURIComponent);
      const response = await fetcher(`${baseUrl}/projects/${path[0]}/assets/${path[1]}/rights-evidence/${path[2]}`,
        { headers, signal, credentials: "include" });
      if (!response.ok) throw new AssetsStoryboardApiError(response.status, "RIGHTS_EVIDENCE_UNAVAILABLE", "",
        response.headers.get("X-Request-Id") ?? undefined);
      return response.blob();
    },
    async uploadRightsEvidence(scope, asset, file, signal) {
      const projectId = scope.projectId ?? asset.projectId;
      if (!projectId?.trim())
        throw new Error("asset owner project is required for rights evidence");
      const body = new FormData();
      body.set("file", file);
      const idempotencyKey = createId();
      const response = await request<RightsEvidenceUpload>(
        scope,
        `/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(asset.id)}/rights-evidence`,
        {
          method: "POST",
          headers: { "Idempotency-Key": idempotencyKey },
          body,
        },
        signal,
      );
      return response.data;
    },
    async getGenerationServices(scope, capabilities, signal, mediaType = "image", model) {
      if (!scope.projectId) throw new Error("PROJECT_REQUIRED");
      return (await request<{ services: GenerationService[] }>(scope, generationServicesPath(scope.projectId, mediaType, capabilities, model), {}, signal)).data.services;
    },
    async getGenerationCreditBalance(workspaceId, signal) {
      const path = `/workspaces/${encodeURIComponent(workspaceId)}/credit-account`;
      const { data } = await request<{ object: {
        workspace_id: string; currency: string; available_minor: number; held_minor: number; version: number;
      } }>({ workspaceId }, path, { cache: "no-store", headers: { "X-Workspace-Id": workspaceId } }, signal);
      const account = data.object;
      if (!account || account.workspace_id !== workspaceId || !account.version || !/^[A-Z]{3}$/.test(account.currency)
        || !Number.isSafeInteger(account.available_minor) || !Number.isSafeInteger(account.held_minor)) return null;
      return { currency: account.currency, availableMinor: account.available_minor, heldMinor: account.held_minor };
    },
    async getAssetGenerationReceipt(scope, assetId, sourceVersionId, idempotencyKey, signal) {
      const query = new URLSearchParams({ sourceVersionId });
      const path = `/projects/${requireProject(scope)}/assets/${encodeURIComponent(assetId)}/generation-receipt?${query}`;
      return (await request<{ task: TaskReceipt | null }>(scope, path, {
        cache: "no-store", headers: { "Idempotency-Key": idempotencyKey },
      }, signal)).data.task;
    },
    async getLatestCharacterImage(scope, assetId, signal) {
      const path = `/projects/${requireProject(scope)}/assets/${encodeURIComponent(assetId)}/latest-character-image`;
      return (await request<{ task: TaskReceipt | null }>(scope, path, { cache: "no-store" }, signal)).data.task;
    },
    async getCharacterArtworks(scope, assetId, offset, limit, signal, capability) {
      const query = new URLSearchParams({ offset: String(offset), limit: String(limit) });
      if (capability) query.set("capability", capability);
      const path = `/projects/${requireProject(scope)}/assets/${encodeURIComponent(assetId)}/character-artworks?${query}`;
      return (await request<CharacterArtworkPage>(scope, path, { cache: "no-store" }, signal)).data;
    },
    async getGenerationTask(scope, task, signal) {
      const projectId = encodeURIComponent(
        scope.projectId?.trim() || task.projectId?.trim() || "",
      );
      if (!projectId)
        throw new Error("projectId is required to read a generation task");
      const detail = await request<GenerationTaskDetailPayload>(
        scope,
        `/generation-tasks/${encodeURIComponent(task.taskId)}?projectId=${projectId}&creatorView=1`,
        { cache: "no-store" },
        signal,
      );
      const outputAssetIds = detail.data.generatedAssets.map(
        (asset) => asset.asset_id,
      );
      return {
        taskId: detail.data.task.task_id,
        productionTrace: detail.data.productionTrace ?? undefined,
        creatorImport: detail.data.creatorImport,
        capability: detail.data.task.request?.capability ?? task.capability,
        sourceVersionId: task.sourceVersionId,
        creator: detail.data.task.creator,
        submittedPrompt: detail.data.task.request?.prompt ?? task.submittedPrompt,
        submissionKey: task.submissionKey,
        nativeStage: detail.data.progress?.nativeExecution?.status,
        queuePosition: detail.data.progress?.queue_position ?? undefined,
        executionUnconfirmed: detail.data.task.creator?.state === "checking"
          || detail.data.progress?.nativeExecution?.status === "unknown" || detail.data.progress?.modelReservation?.submissionUnconfirmed === true,
        waitingStopped: detail.data.task.creator?.state === "waiting_stopped",
        projectId: decodeURIComponent(projectId),
        status: detail.data.task.status,
        progress: detail.data.progress?.latest?.percent,
        statusUrl: `/api/v1/generation-tasks/${encodeURIComponent(task.taskId)}?projectId=${projectId}`,
        outputAssetIds,
        outputUrls: outputAssetIds.map(
          (assetId) =>
            `${baseUrl}/generation-assets/${encodeURIComponent(assetId)}/content?projectId=${projectId}`,
        ),
        failureMessage: detail.data.task.failure?.message,
        billingCurrency: detail.data.billing?.currency,
        estimatedCostMinor: detail.data.billing?.estimated_minor,
        actualCostMinor: detail.data.billing?.actual_minor,
        billingStatus: detail.data.billing?.status,
        requestId: detail.meta?.requestId,
      };
    },
    shotAction: (scope, input, signal) =>
      action<ShotActionResult, ShotAction>(
        scope,
        `/projects/${requireProject(scope)}/shots/actions`,
        input,
        signal,
      ),
    uploadImportFile: async (scope, file, signal): Promise<UploadReceipt> => {
      const digest = await sha256(file);
      const created = await action<
        {
          uploadId: string;
          uploadUrl: string;
          uploadHeaders?: Record<string, string>;
        },
        string
      >(
        scope,
        "/uploads",
        {
          action: "createUpload",
          payload: {
            projectId: requireProject(scope),
            fileName: file.name,
            sizeBytes: file.size,
            mediaType: file.type || "application/octet-stream",
            sha256: digest,
          },
        },
        signal,
      );
      const uploadResponse = await fetcher(created.uploadUrl, {
        method: "PUT",
        body: file,
        headers: created.uploadHeaders,
        signal,
      });
      if (!uploadResponse.ok)
        throw new AssetsStoryboardApiError(
          uploadResponse.status,
          "UPLOAD_FAILED",
          "文件上传失败",
          undefined,
          uploadResponse.status >= 500,
        );
      await action(
        scope,
        `/projects/${requireProject(scope)}/uploads/${encodeURIComponent(created.uploadId)}/complete`,
        { action: "completeUpload", payload: { sha256: digest } },
        signal,
      );
      return {
        uploadId: created.uploadId,
        sha256: digest,
        fileName: file.name,
      };
    },
  };
}
