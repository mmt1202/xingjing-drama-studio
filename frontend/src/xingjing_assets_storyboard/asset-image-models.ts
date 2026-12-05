import { useCallback, useEffect, useMemo, useState } from "react";
import { useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import { AssetsStoryboardApiError } from "./api";
import type { GenerationService } from "@/xingjing_generation_center/services";
import type { AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";

export const assetImageCapabilities = {
  generateReferenceImage: "image_generation",
  generateTurnaround: "character_turnaround",
  generateExpressions: "character_expressions",
} as const;

export type AssetImageCapability = (typeof assetImageCapabilities)[keyof typeof assetImageCapabilities];
type OfferResult = { scope: string; model?: string; service?: GenerationService; error?: "modelDenied" | "modelError" };

export function useAssetImageChoices(scope: WorkspaceProjectScope, assetId?: string) {
  const key = (action: keyof typeof assetImageCapabilities) => JSON.stringify([scope.episodeId, assetId, action]);
  const reference = useActionAiOptions(scope.workspaceId, scope.projectId, "image", key("generateReferenceImage"));
  const turnaround = useActionAiOptions(scope.workspaceId, scope.projectId, "image", key("generateTurnaround"));
  const expressions = useActionAiOptions(scope.workspaceId, scope.projectId, "image", key("generateExpressions"));
  return { generateReferenceImage: reference, generateTurnaround: turnaround, generateExpressions: expressions };
}

export function useAssetImageModels(api: AssetsStoryboardPort, workspaceId: string, projectId?: string,
  referenceModel?: string, turnaroundModel?: string, expressionModel?: string) {
  const [revision, setRevision] = useState(0);
  const [results, setResults] = useState<Record<string, OfferResult>>({});
  const scope = JSON.stringify([workspaceId, projectId, revision]);
  const selected = useMemo<Record<string, string | undefined>>(() => ({
    image_generation: referenceModel, character_turnaround: turnaroundModel, character_expressions: expressionModel,
  }), [referenceModel, turnaroundModel, expressionModel]);
  const recheck = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    if (!projectId || !api.getGenerationServices) return;
    const controller = new AbortController();
    const groups = new Map<string | undefined, string[]>();
    for (const [capability, model] of Object.entries(selected)) {
      groups.set(model, [...(groups.get(model) ?? []), capability]);
    }
    for (const [model, capabilities] of groups) {
      const received = (services: readonly GenerationService[], error?: OfferResult["error"]) => {
        if (controller.signal.aborted) return;
        setResults(previous => ({ ...previous, ...Object.fromEntries(capabilities.map(capability => [
          capability, { scope, model, service: services.find(item => item.capability === capability), error },
        ])) }));
      };
      void api.getGenerationServices({ workspaceId, projectId }, capabilities, controller.signal, "image", model)
        .then(services => received(services), (cause: unknown) => received([], cause instanceof AssetsStoryboardApiError && cause.status === 403 ? "modelDenied" : "modelError"));
    }
    return () => controller.abort();
  }, [api, scope, projectId, workspaceId, selected]);
  function current(capability: string) {
    const result = results[capability];
    return result?.scope === scope && result.model === selected[capability] ? result : undefined;
  }
  const offer = (capability: string) => current(capability)?.service;
  function supports(capability: string) {
    const service = offer(capability);
    return Boolean(service?.available && (capability === "image_generation" || service.acceptsReferences));
  }
  const notice = (capability: string) => !api.getGenerationServices ? "modelError" : !current(capability) ? "checking" : current(capability)?.error;
  return { supports, notice, offer, workspaceId, projectId, recheck };
}

export interface AssetImageControls {
  readonly choices: ReturnType<typeof useAssetImageChoices>;
  readonly models: ReturnType<typeof useAssetImageModels>;
  readonly activeAction?: string;
  readonly pending: boolean;
  readonly referenceSubmission?: { key: string; state: "sending" | "unconfirmed"; sourceVersionId?: string; prompt?: string };
  readonly history?: { state: "checking" | "failed"; retry: () => void };
  readonly rejection?: string;
  readonly creditRejection?: AssetImageCapability;
  readonly getCreditBalance: AssetsStoryboardPort["getGenerationCreditBalance"];
}
