import { useEffect, useRef, useState } from "react";
import type { AiSelection } from "@/xingjing_ai/overrides";
import { canvasGenerationRequest } from "@/xingjing_creative_assistant/api";
import { createGenerationCenterApi } from "@/xingjing_generation_center/api";
import type { GeneratedAsset, GenerationTask, GenerationTaskDetail } from "@/xingjing_generation_center/contracts";
import type { GenerationQuote } from "@/xingjing_generation_center/services";
import { getSessionEpoch } from "@/utils/auth";
import type { CanvasProductionDraft } from "./creation-canvas-model";
import type { WorkspaceProjectScope } from "./contracts";
import { readProductionDraft } from "./draft-state";

export type FreeRunDraft = Pick<CanvasProductionDraft, "media" | "prompt" | "references" | "sourceCandidate"> & {
  aspectRatio: string; duration?: number; aiOptions: AiSelection;
};
export interface FreeRunCommand {
  key: string;
  draft: FreeRunDraft;
  previewToken: string;
  expectedQuote: GenerationQuote;
  modelLabel?: string;
  taskId?: string;
  collected?: boolean;
  ended?: "failed" | "timeout" | "cancelled";
}

export function freeRunSlot(scope: WorkspaceProjectScope, node: string) {
  const epoch = getSessionEpoch();
  return { epoch, key: JSON.stringify(["free-canvas-command", epoch, scope.workspaceId, scope.projectId, node]) };
}

export function canvasInputChoice(scope: WorkspaceProjectScope, node: string, draft: CanvasProductionDraft) {
  const base = freeRunSlot(scope, node);
  const slot = { ...base, key: base.key + ":excluded-inputs" };
  const version = JSON.stringify([draft.references, draft.sourceCandidate]);
  const saved = readProductionDraft(slot, (value): value is string[] =>
    Array.isArray(value) && value.every(id => typeof id === "string"));
  return { slot, version, excluded: saved?.sourceVersion === version ? saved.value : [] };
}

export function readFreeRun(scope: WorkspaceProjectScope, node: string) {
  return readProductionDraft(freeRunSlot(scope, node), (value): value is FreeRunCommand =>
    !!value && typeof value === "object" && "key" in value && typeof value.key === "string"
    && "draft" in value && !!value.draft && typeof value.draft === "object"
    && "references" in value.draft && Array.isArray(value.draft.references)
    && "expectedQuote" in value && "previewToken" in value)?.value;
}

export interface FreeRunObserver {
  scope: WorkspaceProjectScope;
  command?: FreeRunCommand;
  onUpdate: (value: FreeRunCommand) => void;
  onOutputs: (files: readonly GeneratedAsset[]) => Promise<boolean>;
}

/** The review form and the canvas observe the same accepted command. Receipt reads never submit a job. */
export function useFreeRunReceipt({ scope, command, onUpdate, onOutputs }: FreeRunObserver, revision = 0) {
  const { workspaceId, projectId } = scope;
  const key = command?.key;
  const taskId = command?.taskId;
  const [state, setState] = useState<{ key: string; detail?: GenerationTaskDetail; notice?: string }>();
  const latest = useRef({ command, onUpdate, onOutputs });
  useEffect(() => { latest.current = { command, onUpdate, onOutputs }; }, [command, onUpdate, onOutputs]);
  useEffect(() => {
    if (!projectId || !key) return;
    const controller = new AbortController();
    const api = createGenerationCenterApi({ workspaceId });
    let timer: number | undefined;
    let delay = 2300;
    async function read(project: string, originalKey: string) {
      const current = latest.current.command;
      if (!current || current.key !== originalKey || controller.signal.aborted) return;
      try {
        if (!taskId) {
          const receipt = await canvasGenerationRequest<{ task: GenerationTask | null }>(
            { workspaceId, projectId: project }, "receipt", {}, originalKey, controller.signal);
          if (controller.signal.aborted) return;
          if (receipt.task) {
            latest.current.onUpdate({ ...current, taskId: receipt.task.task_id });
            return;
          }
        } else {
          const result = await api.detail(project, taskId, controller.signal);
          if (controller.signal.aborted) return;
          const { task } = result;
          if (task.task_id !== taskId || task.request.project_id !== project || task.request.workspace_id !== workspaceId)
            throw new Error("CANVAS_RECEIPT_SCOPE_CHANGED");
          setState({ key: originalKey, detail: result });
          if (task.status === "succeeded") {
            if (current.collected) return;
            const files = result.generatedAssets.filter(file => file.task_id === taskId && file.size_bytes > 0
              && task.output_asset_ids.includes(file.asset_id));
            if (!files.length) { setState({ key: originalKey, detail: result, notice: "noFile" }); return; }
            if (await latest.current.onOutputs(files)) {
              if (!controller.signal.aborted) latest.current.onUpdate({ ...current, collected: true });
              return;
            }
          } else if (task.status === "failed" || task.status === "cancelled" || task.status === "timeout") {
            if (!current.ended) latest.current.onUpdate({ ...current, ended: task.status });
            return;
          }
        }
      } catch {
        if (controller.signal.aborted) return;
        setState({ key: originalKey, notice: "receiptUnknown" });
        delay = Math.min(15000, delay * 2);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void read(project, originalKey), delay);
    }
    void read(projectId, key);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [workspaceId, projectId, key, taskId, revision]);
  return state?.key === key ? state : undefined;
}
