import { useEffect, useState, useSyncExternalStore } from "react";
import { getSessionEpoch } from "@/utils/auth";
import { actionChoiceKey, readActionChoice, subscribeActionChoices, type AiSelection } from "@/xingjing_ai/overrides";
import { useAiSettings } from "@/xingjing_ai/use-ai-settings";
import type { GenerationService } from "@/xingjing_generation_center/services";
import type { AssetsStoryboardPort, ShotItem, WorkspaceProjectScope } from "./contracts";

export const shotModelTarget = (shot: Pick<ShotItem, "id" | "episodeId" | "storyboardId">, scope: WorkspaceProjectScope) => JSON.stringify([shot.episodeId ?? scope.episodeId, shot.storyboardId, shot.id, "generateShotMedia"]);

export function useBatchMediaPlan(api: AssetsStoryboardPort, scope: WorkspaceProjectScope, shots: ShotItem[], kind: "image" | "video",
  common: AiSelection, base: GenerationService | undefined, revision: number) {
  const { workspaceId, projectId } = scope;
  const { actionChoices, choiceReadiness } = useAiSettings(projectId && shots.length ? workspaceId : "", projectId);
  const byShot = useSyncExternalStore(subscribeActionChoices, () => JSON.stringify(shots.map(shot => {
    const target = shotModelTarget(shot, scope);
    const remembered = actionChoices?.find(item => item.action === kind && item.target === target)?.options;
    const once = readActionChoice(actionChoiceKey(getSessionEpoch(), workspaceId, projectId ?? "", kind, target));
    return [shot.id, { ...common, ...remembered, ...once }];
  })), () => "[]");
  const options = new Map(JSON.parse(byShot) as [string, AiSelection][]);
  const models = JSON.stringify([...new Set([...options.values()].map(value => value.model).filter((model): model is string => !!model && model !== common.model))].sort());
  const key = JSON.stringify([workspaceId, projectId, kind, models, revision]);
  const [prices, setPrices] = useState<{ key: string; values: Map<string, GenerationService | undefined> }>();
  useEffect(() => {
    if (!projectId || !api.getGenerationServices || models === "[]") return;
    const controller = new AbortController();
    const capability = kind === "image" ? "image_generation" : "video_generation";
    const list = JSON.parse(models) as string[];
    void Promise.all(list.map(async model => {
      try {
        const items = await api.getGenerationServices!({ workspaceId, projectId }, [capability], controller.signal, kind, model);
        return [model, items.find(item => item.capability === capability)] as const;
      } catch { return [model, undefined] as const; }
    })).then(entries => { if (!controller.signal.aborted) setPrices({ key, values: new Map(entries) }); });
    return () => controller.abort();
  }, [api, workspaceId, projectId, models, kind, key]);
  return {
    options: (id: string) => options.get(id) ?? common,
    offer: (id: string) => {
      if (choiceReadiness !== "ready") return undefined;
      const model = options.get(id)?.model;
      return !model || model === common.model ? base : prices?.key === key ? prices.values.get(model) : undefined;
    },
  };
}
