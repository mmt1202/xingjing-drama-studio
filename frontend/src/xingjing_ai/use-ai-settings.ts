import { useEffect, useMemo, useSyncExternalStore } from "react";
import { getSessionEpoch } from "@/utils/auth";
import { aiApi, type AiModel, type AiSettings, type ObjectChoice } from "./api";

interface SettingsSnapshot {
  data?: AiSettings;
  models: AiModel[];
  error?: string;
  actionChoices?: ObjectChoice[];
  savingChoices?: ReadonlySet<string>;
  choiceReadiness?: "loading" | "ready" | "error";
}
interface SettingsResource {
  epoch: string;
  workspace: string;
  project?: string;
  request: ReturnType<typeof aiApi>;
  path: string;
  snapshot: SettingsSnapshot;
  pending?: Promise<void>;
  subscribers: Set<() => void>;
}

const resources = new Map<string, SettingsResource>();

function resourceFor(epoch: string, workspace: string, project?: string): SettingsResource {
  const key = JSON.stringify([epoch, workspace, project]);
  const existing = resources.get(key);
  if (existing) return existing;
  for (const [id, resource] of resources) if (resource.epoch !== epoch) resources.delete(id);
  const resource: SettingsResource = {
    epoch, workspace, project, request: aiApi(workspace),
    path: project ? `/projects/${encodeURIComponent(project)}/ai-settings` : "/ai/settings",
    snapshot: { models: [] }, subscribers: new Set(),
  };
  resources.set(key, resource);
  return resource;
}

function publish(resource: SettingsResource, snapshot: SettingsSnapshot) {
  resource.snapshot = snapshot;
  for (const listener of resource.subscribers) listener();
}

function load(resource: SettingsResource) {
  if (resource.pending && resource.snapshot.choiceReadiness !== "error") return resource.pending;
  const query = resource.project ? `?${new URLSearchParams({ projectId: resource.project })}` : "";
  const current = () => resource.pending === pending && getSessionEpoch() === resource.epoch;
  const settings = resource.request<AiSettings>(resource.path).then(data => {
    if (!data?.tasks || data.actionChoices !== undefined && !Array.isArray(data.actionChoices)) throw new Error("AI_SETTINGS_UNAVAILABLE");
    if (current()) publish(resource, { ...resource.snapshot, actionChoices: data.actionChoices ?? [], choiceReadiness: "ready" });
    return data;
  }).catch((error: unknown) => {
    if (current()) publish(resource, { ...resource.snapshot, actionChoices: undefined, choiceReadiness: "error" });
    throw error;
  });
  const pending = Promise.allSettled([
    settings,
    resource.request<{ models: AiModel[] }>(`/ai/catalog${query}`).then(catalog => {
      if (!Array.isArray(catalog?.models)) throw new Error("AI_CATALOG_UNAVAILABLE");
      return catalog.models;
    }),
  ]).then(([profile, catalog]) => {
    if (!current()) return;
    const failure: unknown = profile.status === "rejected" ? profile.reason : catalog.status === "rejected" ? catalog.reason : undefined;
    publish(resource, {
      ...resource.snapshot, data: profile.status === "fulfilled" ? profile.value : undefined,
      models: catalog.status === "fulfilled" ? catalog.value : [],
      error: failure === undefined ? undefined : failure instanceof Error ? failure.message : "error",
    });
  }).finally(() => {
    if (pending === resource.pending) resource.pending = undefined;
  });
  resource.pending = pending;
  if (resource.snapshot.choiceReadiness !== "loading") publish(resource, { ...resource.snapshot, choiceReadiness: "loading" });
  return pending;
}

function updateSettings(resource: SettingsResource, data: AiSettings) {
  if (getSessionEpoch() !== resource.epoch) return;
  resource.pending = undefined;
  const actionChoices = data.actionChoices ?? resource.snapshot.actionChoices;
  publish(resource, { ...resource.snapshot, data: { ...data, actionChoices }, actionChoices, choiceReadiness: "ready", error: undefined });
  if (resource.project) return;
  for (const dependent of resources.values()) {
    if (dependent.epoch !== resource.epoch || dependent.workspace !== resource.workspace || !dependent.project) continue;
    dependent.pending = undefined;
    if (dependent.subscribers.size) void load(dependent);
    else publish(dependent, { models: [] });
  }
}

export function useAiSettings(workspace: string, project?: string | null) {
  const epoch = getSessionEpoch();
  const resource = useMemo(() => resourceFor(epoch, workspace, project ?? undefined), [epoch, workspace, project]);
  const subscribe = useMemo(() => (listener: () => void) => {
    const first = resource.subscribers.size === 0;
    resource.subscribers.add(listener);
    if (first && workspace) void load(resource);
    return () => { resource.subscribers.delete(listener); };
  }, [resource, workspace]);
  const snapshot = useSyncExternalStore(subscribe, () => resource.snapshot, () => resource.snapshot);
  useEffect(() => {
    const refresh = () => { if (!document.hidden && workspace) void load(resource); };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [resource, workspace]);
  async function reload() {
    await load(resource);
    return resource.snapshot.data;
  }
  function setChoice(choice: ObjectChoice) {
    const data = resource.snapshot.data;
    if (data) updateSettings(resource, { ...data, actionChoices: [
      ...(data.actionChoices ?? []).filter(item => item.action !== choice.action || item.target !== choice.target), choice,
    ] });
  }
  async function saveActionChoice(action: string, target: string, options: ObjectChoice["options"]) {
    const id = JSON.stringify([action, target]);
    if (!resource.snapshot.data || resource.snapshot.choiceReadiness !== "ready" || resource.snapshot.savingChoices?.has(id)) {
      throw new Error("AI_REQUEST_CONFLICT");
    }
    const saved = resource.snapshot.actionChoices?.find(item => item.action === action && item.target === target);
    publish(resource, { ...resource.snapshot, savingChoices: new Set(resource.snapshot.savingChoices).add(id) });
    try {
      const choice = await resource.request<ObjectChoice>(resource.path + "/action", { action, target, options, version: saved?.version ?? 0 }, "PUT");
      setChoice(choice);
    } catch (error) {
      await reload();
      throw error;
    } finally {
      const savingChoices = new Set(resource.snapshot.savingChoices);
      savingChoices.delete(id);
      publish(resource, { ...resource.snapshot, savingChoices });
    }
  }
  return { ...snapshot, path: resource.path, request: resource.request, load: reload, setData: (data: AiSettings) => updateSettings(resource, data), saveActionChoice };
}
