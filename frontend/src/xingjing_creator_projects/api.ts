import type { AiSelection } from "@/xingjing_ai/overrides";
import type { CreatorProjectsPort, ContentAiReadiness, PageResult, ProjectAction, ProjectDetail, ProjectSummary, ProjectSetupOptions, ScriptAction, ScriptActionResult, ScriptCatalogItem, ScriptDocument, ScriptRecognition, SessionContext } from "./types";
import i18n from "@/i18n";
import type { ScriptSuggestion } from "./types";
import { createAuthenticatedFetcher, getSessionEpoch } from "@/utils/auth";

interface Envelope<T> { data: T; meta?: { requestId?: string; total?: number; page?: { nextToken?: string | null } } }
interface ErrorEnvelope { error?: { code?: string; message?: string; retryable?: boolean; details?: Record<string, unknown> }; meta?: { requestId?: string } }
interface IdentitySessionContext {
  user: { id: string; displayName?: string; email?: string };
  currentWorkspace: { id: string; name: string; role: string } | null;
}
type ScriptActionEnvelope = ScriptActionResult | { script: ScriptDocument } | { comparison: ScriptActionResult };

export class CreatorApiError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId?: string, public retryable = false, public details?: Record<string, unknown>) {
    super(message);
    this.name = "CreatorApiError";
  }
}

// workspaceId is intentionally retained only for route-bridge compatibility. Identity and scope come from the host session.
interface ApiOptions {
  workspaceId?: string;
  fetcher?: typeof fetch;
  createId?: () => string;
  baseUrl?: string;
  getAccessToken?: () => string | null | Promise<string | null>;
}

export function createCreatorProjectsApi({ fetcher: providedFetcher, workspaceId, createId = () => crypto.randomUUID(), baseUrl = "/api/v1", getAccessToken }: ApiOptions = {}): CreatorProjectsPort {
  const fetcher = createAuthenticatedFetcher({ workspaceId, fetcher: providedFetcher });
  const retryKeys = new Map<string, string>();

  async function request<T>(path: string, init: RequestInit = {}, revision?: number): Promise<{ value: T; nextToken: string | null; total?: number }> {
    const headers: Record<string, string> = { Accept: "application/json", "Accept-Language": i18n.resolvedLanguage ?? "zh", ...(init.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}) };
    const token = await getAccessToken?.();
    if (token) headers.Authorization = `Bearer ${token}`;
    if (revision !== undefined) headers["If-Match"] = `"${revision}"`;
    const response = await fetcher(`${baseUrl}${path}`, { ...init, credentials: "same-origin", headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
    const body = await response.json().catch(() => ({})) as Envelope<T> & ErrorEnvelope;
    if (!response.ok) {
      throw new CreatorApiError(response.status, body.error?.code ?? "REQUEST_FAILED", body.error?.message ?? "请求失败", body.meta?.requestId, body.error?.retryable, body.error?.details);
    }
    return { value: body.data, nextToken: body.meta?.page?.nextToken ?? null, total: body.meta?.total };
  }

  const action = async <T>(path: string, name: ScriptAction | ProjectAction | "suggestPassage", payload: unknown, revision?: number, targetId?: string, aiOptions?: AiSelection): Promise<T> => {
    const body = JSON.stringify({ action: name, ...(targetId ? { targetId } : {}), payload: payload ?? {}, ...(aiOptions && Object.keys(aiOptions).length ? { aiOptions } : {}) });
    const operation = `${path}:${revision ?? "new"}:${body}`;
    let storageKey: string | undefined;
    let restored: string | null = null;
    if (workspaceId && ["analyze", "suggestPassage", "rewrite", "generateDirector", "confirmProduction"].includes(name)) {
      try {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(operation));
        storageKey = `script-submission:${getSessionEpoch()}:${workspaceId}:${Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("")}`;
        restored = sessionStorage.getItem(storageKey);
      } catch { storageKey = undefined; }
    }
    const key = retryKeys.get(operation) ?? restored ?? createId();
    retryKeys.set(operation, key);
    if (storageKey) {
      try { sessionStorage.setItem(storageKey, key); } catch { /* The current page still retains the request key. */ }
    }
    const forget = () => {
      retryKeys.delete(operation);
      if (storageKey) {
        try { sessionStorage.removeItem(storageKey); } catch { /* Browser storage may be unavailable. */ }
      }
    };
    try {
      const result = await request<T>(path, { method: "POST", body, headers: { "Idempotency-Key": key } }, revision);
      forget();
      return result.value;
    } catch (error) {
      // 可重试的网关/服务故障并不能证明服务端没有接受写入；复用原键才能安全恢复。
      if (error instanceof CreatorApiError && !error.retryable && error.status !== 401 && error.status < 500 && error.code !== "CONTENT_AI_REQUEST_IN_PROGRESS") forget();
      throw error;
    }
  };

  return {
    getSessionContext: () => request<IdentitySessionContext>("/session/context").then((r): SessionContext => {
      if (!r.value.currentWorkspace) {
        throw new CreatorApiError(403, "WORKSPACE_CONTEXT_REQUIRED", "请先选择工作区");
      }
      const role = r.value.currentWorkspace.role.toUpperCase();
      const canManage = role === "OWNER" || role === "ADMIN" || role === "PLATFORM_ADMIN";
      return {
        user: { id: r.value.user.id, name: r.value.user.displayName || r.value.user.email || r.value.user.id },
        workspace: { id: r.value.currentWorkspace.id, name: r.value.currentWorkspace.name },
        permissions: canManage
          ? ["project.view", "project.manage", "script.view", "script.manage"]
          : ["project.view", "script.view"],
        featureFlags: {},
      };
    }),
    listProjects: (params = {}) => {
      const q = new URLSearchParams({ sort: params.sort ?? "updatedAt:desc,id:desc" });
      if (params.archived !== undefined) q.set("archived", String(params.archived));
      if (params.pageToken) q.set("pageToken", params.pageToken);
      return request<ProjectSummary[]>(`/projects?${q}`).then((r): PageResult<ProjectSummary> => ({ items: r.value, nextToken: r.nextToken }));
    },
    getProject: (id) => request<ProjectDetail>(`/projects/${encodeURIComponent(id)}`).then((r) => r.value),
    getProjectSetupOptions: () => request<ProjectSetupOptions>("/project-setup/options").then((r) => r.value),
    getContentAiReadiness: (id, signal, kind = "script", aiOptions) => request<ContentAiReadiness>(
      `/projects/${encodeURIComponent(id)}/content-ai-readiness?${new URLSearchParams({ taskKind: kind, ...aiOptions })}`, { signal, cache: "no-store" },
    ).then((r) => r.value),
    projectAction: (id, name: ProjectAction, payload, version) => action(`/projects/${encodeURIComponent(id)}/actions`, name, payload, version),
    async listScriptCatalog(id, { query, offset, limit }, signal) {
      const params = new URLSearchParams({ q: query, offset: String(offset), limit: String(limit) });
      const result = await request<{ scripts: ScriptCatalogItem[] }>(`/projects/${encodeURIComponent(id)}/script-catalog?${params}`, { signal });
      return { items: result.value.scripts, total: result.total ?? result.value.scripts.length };
    },
    listScripts: (id, params = {}) => {
      const offset = params.offset ?? 0;
      const limit = params.limit ?? 50;
      const q = new URLSearchParams({ offset: String(offset), limit: String(limit) });
      if (params.query) q.set("q", params.query);
      if (params.locked !== undefined) q.set("locked", String(params.locked));
      return request<{ scripts: ScriptDocument[] }>(`/projects/${encodeURIComponent(id)}/scripts?${q}`).then((r): PageResult<ScriptDocument> => ({
        items: r.value.scripts,
        nextToken: offset + r.value.scripts.length < (r.total ?? 0) ? String(offset + r.value.scripts.length) : null,
        total: r.total,
        offset,
        limit,
      }));
    },
    getScript: (id, scriptId, signal) => request<{ script: ScriptDocument }>(
      `/projects/${encodeURIComponent(id)}/script-documents/${encodeURIComponent(scriptId)}`, { signal },
    ).then((r) => r.value.script),
    inspectScriptSource: (id, scriptId, signal) => request<ScriptRecognition>(
      `/projects/${encodeURIComponent(id)}/script-documents/${encodeURIComponent(scriptId)}/recognition`, { signal },
    ).then((r) => r.value),
    importScriptFile: async (id, title, file) => {
      const form = new FormData();
      form.set("title", title);
      form.set("file", file);
      const operation = JSON.stringify(["script-import", id, title, file.name, file.size, file.lastModified]);
      const key = retryKeys.get(operation) ?? createId();
      retryKeys.set(operation, key);
      try {
        const result = await request<{ script: ScriptDocument }>(
          `/projects/${encodeURIComponent(id)}/scripts/imports`,
          { method: "POST", body: form, headers: { "Idempotency-Key": key } },
        );
        retryKeys.delete(operation);
        return result.value.script;
      } catch (error) {
        if (error instanceof CreatorApiError && !error.retryable && error.status !== 401 && error.status < 500) retryKeys.delete(operation);
        throw error;
      }
    },
    suggestScriptPassage: async (id, scriptId, revision, paragraphId, aiOptions) => {
      const result = await action<{ suggestion: ScriptSuggestion }>(`/projects/${encodeURIComponent(id)}/scripts/actions`, "suggestPassage", { paragraphId }, revision, scriptId, aiOptions);
      return result.suggestion;
    },
    scriptAction: async (id, name: ScriptAction, payload, revision, targetId, aiOptions) => {
      const result = await action<ScriptActionEnvelope>(`/projects/${encodeURIComponent(id)}/scripts/actions`, name, payload, revision, targetId, aiOptions);
      if ("script" in result) return "candidateReady" in result && result.candidateReady === true ? { script: result.script, candidateReady: true } : result.script;
      if ("comparison" in result) return result.comparison;
      return result;
    },
  };
}
