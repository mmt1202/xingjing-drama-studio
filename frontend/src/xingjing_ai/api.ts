import { createAuthenticatedFetcher } from "@/utils/auth";
import i18n from "@/i18n";
import type { AiOptions } from "./overrides";
export interface AiModel { id: string; provider: string; providerLabel?: string; model: string; label: string; media: string; thinking: boolean; thinkingRequired?: boolean; efforts: string[]; search: boolean; searchEngine?: string; searchScopes?: Record<string, { toolCalls: number; contextSize: string }>; vision: boolean; assistant?: boolean }
export interface AiResolved { id?: string; taskKind: string; config: AiOptions; sources: Record<string, string>; issues: string[]; workspaceVersion: number; projectVersion: number; searchLimits: { rounds: number; queries: number; results: number; fetches: number }; model: AiModel | null }
export interface ObjectChoice { action: string; target: string; version: number; options: Partial<AiOptions> }
export interface AiSettings { version: number; enabled: boolean; overrides: Record<string, Partial<AiOptions>>; tasks: Record<string, AiResolved>; actionChoices?: ObjectChoice[] }
export interface AiRecord { aiExecution: AiResolved & { createdAt: string }; status: string; candidate: { action: string; scriptId: string; revision: number; content: string; original: string; analysis?: { characters: { name: string; description: string }[]; locations: string[]; props: string[]; story_beats: { label: string; summary: string }[] } } | null; calls: { inputTokens?: number; outputTokens?: number; reasoningTokens?: number; latencyMs: number; search?: { citations: { url: string; title: string }[] } }[] }
export function aiApi(workspaceId: string) {
  const fetcher = createAuthenticatedFetcher({ workspaceId });
  return async function request<T>(path: string, body?: unknown, method = "POST", headers: Record<string, string> = {}): Promise<T> {
    const response = await fetcher(`/api/v1${path}`, { method: body === undefined ? "GET" : method, headers: { "Content-Type": "application/json", "Accept-Language": i18n.resolvedLanguage ?? "zh", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json() as { data?: unknown; error?: { code?: string }; detail?: { code?: string } };
    if (!response.ok) throw new Error(value.error?.code ?? value.detail?.code ?? "error");
    return value.data as T;
  };
}
