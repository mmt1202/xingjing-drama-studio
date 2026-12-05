import { useEffect, useEffectEvent } from "react";
import type { CanvasChatRun, CanvasChatTarget } from "@/xingjing_creative_assistant/api";
import type { CanvasNode, CanvasProductionDraft } from "./creation-canvas-model";
import type { AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";
import { CanvasMedia } from "./CanvasLibrary";
import { useCurrentTask } from "./ShotVisuals";
import { useCanvasText } from "./creation-canvas-i18n";
import { useShotMediaText } from "./shot-media-i18n";
import { useShotReviewTranslation } from "./shot-review-i18n";

export function generatorChatTarget(node: CanvasNode, draft: CanvasProductionDraft, blocked: boolean): CanvasChatTarget {
  return { nodeId: node.id, kind: "generator", media: draft.media, sourceCandidate: draft.sourceCandidate,
    references: draft.references.map(ref => ({ assetId: ref.sourceAssetId ?? ref.assetId, versionId: ref.versionId, role: ref.role })),
    aspectRatio: node.aspectRatio, duration: node.duration, blocked };
}

export type CanvasOutputFile = { asset_id: string; task_id: string; media_type: "image" | "video" };

export function CanvasChatOutput({ scope, api, run, onAccepted, onOutputs, compact = false }: {
  scope: WorkspaceProjectScope; api: AssetsStoryboardPort;
  run: Pick<CanvasChatRun, "media" | "taskId" | "errorCode" | "sourceBase"> & { prompt?: string };
  onAccepted?: (id: string) => void;
  onOutputs?: (files: CanvasOutputFile[]) => Promise<boolean>;
  compact?: boolean;
}) {
  const t = useCanvasText();
  const { t: media } = useShotMediaText();
  const { t: statusText } = useShotReviewTranslation();
  const { state, retry } = useCurrentTask(api, scope, run.taskId);
  const accepted = useEffectEvent((id: string) => onAccepted?.(id));
  const deliver = useEffectEvent((files: CanvasOutputFile[]) => onOutputs?.(files));
  const receipt = state?.receipt;
  const success = receipt?.status === "succeeded" && receipt.taskId === run.taskId && receipt.projectId === scope.projectId;
  const track = Boolean(onAccepted), collect = Boolean(onOutputs);
  useEffect(() => { if (run.taskId && track) accepted(run.taskId); }, [run.taskId, track]);
  useEffect(() => {
    if (success && receipt?.outputAssetIds?.length && collect) {
      void deliver(receipt.outputAssetIds.map(id => ({ asset_id: id, task_id: receipt.taskId, media_type: run.media })));
    }
  }, [receipt, success, run.media, collect]);
  const code = run.errorCode;
  let problem: string | undefined;
  if (code === "CREATIVE_CANVAS_PREVIOUS_RUNNING") problem = t("chatWait");
  else if (code === "CREATIVE_CANVAS_VIDEO_SOURCE_REQUIRED") problem = t("chatImportedVideo");
  else if (code === "CREATIVE_CANVAS_INPUT_NOT_READY") problem = t("chatInputMissing");
  else if (code === "PERMISSION_DENIED") problem = media("noPermission");
  else if (code?.includes("CREDIT") || code?.includes("BALANCE") || code?.includes("BUDGET")) problem = media("noCredit");
  else if (code?.includes("MODEL") || code?.includes("PROVIDER") || code?.includes("QUOTE")) problem = media("unconfigured");
  else if (code?.includes("ASSET") || code?.includes("REFERENCE")) problem = media("authFiles");
  else if (code) problem = media("reviewFailed");
  const project = scope.projectId;
  const failed = receipt?.status === "failed";
  return <section className={compact ? "xj-canvas-chat-status" : "xj-canvas-chat-result"} aria-label={t("chatVersion")}>
    <strong role="status">{problem || (state?.failed ? t("chatReadFailed") : !receipt ? media("accepted")
      : success && !receipt.outputAssetIds?.length ? media("noFile")
      : success ? t("chatVersion") : statusText(failed ? "generationFailed" : receipt.status))}</strong>
    {state?.failed && <button type="button" onClick={retry}>{t("retry")}</button>}
    {!compact && success && project && receipt.outputAssetIds?.map(id => <CanvasMedia key={id} scope={scope} kind={run.media}
      url={`/api/v1/generation-assets/${encodeURIComponent(id)}/content?projectId=${encodeURIComponent(project)}`} title={t("chatVersion")} controls/>)}
    {!compact && failed && receipt.failureMessage && <small>{receipt.failureMessage}</small>}
    {!compact && run.prompt && <details><summary>{t("chatInstructions")}</summary>
      {run.sourceBase && run.sourceBase !== "new" && <small>{t(run.sourceBase === "latest" ? "chatPreviousSource" : "chatOriginalSource")}</small>}
      <p>{run.prompt}</p></details>}
  </section>;
}
