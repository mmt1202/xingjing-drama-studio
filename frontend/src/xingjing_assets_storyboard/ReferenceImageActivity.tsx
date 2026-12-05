import { useId, useState } from "react";
import { ArrowUpRight, Check, CircleAlert, Clock3, Image as ImageIcon } from "lucide-react";
import { useQueueText } from "@/xingjing_generation_center/queue-i18n";
import type { AssetImageControls } from "./asset-image-models";
import { profileDetails } from "./asset-profile-i18n";
import type { AssetItem, AssetVersion, TaskReceipt } from "./contracts";
import { activeAssetArtwork } from "./asset-artwork";
import { useReferenceActivityText } from "./reference-activity-i18n";
import "./reference-activity.css";

interface ActivityProps {
  asset: AssetItem;
  workspaceId: string;
  projectId?: string;
  task?: TaskReceipt;
  submission?: AssetImageControls["referenceSubmission"];
  recordInNewTab?: boolean;
}

export function referenceImageTask(assetId: string, task?: TaskReceipt, projectId?: string) {
  if (task?.capability !== "image_generation") return undefined;
  if (projectId && task.projectId && projectId !== task.projectId) return undefined;
  if (task.creator && (task.creator.kind !== "reference" || (task.creator.sourceAssetId && task.creator.sourceAssetId !== assetId))) return undefined;
  return task;
}

function imageStage(task: TaskReceipt) {
  if (task.detailUnavailable) return "unavailable";
  if (task.status === "succeeded") {
    if (!task.outputAssetIds) return "loadingOutputs";
    return task.outputAssetIds.length ? "returned" : "noOutputs";
  }
  if (task.status === "failed" || task.status === "cancelled" || task.status === "timeout") return task.status;
  const state = task.creator?.state ?? task.status;
  if (state === "waiting_stopped" || task.waitingStopped) return "waiting_stopped";
  if (state === "publishing" || task.nativeStage === "result_ready") return "publishing";
  if (state === "checking" || task.executionUnconfirmed) return "checking";
  if (state === "queued" && task.nativeStage === "preparing") return "preparing";
  if (state === "running") return "waiting";
  if (state === "queued" || state === "retrying" || state === "cancelling") return state;
  return "unknown";
}

function visibleBrief(asset: AssetItem, sourceId: string | undefined, version: AssetVersion | undefined, prompt: string | undefined) {
  const text = prompt?.trim();
  if (!text) return undefined;
  const current = !!sourceId && sourceId === asset.currentVersionId;
  for (const field of ["description", ...profileDetails[asset.type]]) {
    const value = version?.profile?.[field] ?? (current ? field === "description" ? asset.description : asset.metadata?.[field] : undefined);
    if (typeof value !== "string" || !value.trim()) continue;
    const source = value.trim();
    if (text.includes(source) || text.includes(JSON.stringify(source))) return { label: "basis", text: source };
  }
  if (text.length <= 360 && !/[{}[\]]/.test(text) && !text.startsWith("Create a production reference image for ")) {
    return { label: "brief", text };
  }
  return undefined;
}

export function ReferenceImageActivity({ asset, workspaceId, projectId, task, submission, recordInNewTab }: ActivityProps) {
  const { t } = useReferenceActivityText();
  const { t: queue } = useQueueText();
  const titleId = useId();
  const receipt = referenceImageTask(asset.id, task, projectId);
  const pending = submission && submission.key !== receipt?.submissionKey ? submission : undefined;
  if (!pending && !receipt) return null;
  const sourceId = pending ? pending.sourceVersionId : receipt?.sourceVersionId;
  const source = asset.versions.find(version => version.id === sourceId);
  const prompt = pending ? pending.prompt : receipt?.submittedPrompt;
  const brief = visibleBrief(asset, sourceId, source, prompt);
  const stage = pending?.state ?? (receipt ? imageStage(receipt) : "unknown");
  const inQueue = stage === "queued" && receipt?.queuePosition !== undefined && Number.isSafeInteger(receipt.queuePosition) && receipt.queuePosition > 0;
  const percent = stage === "waiting" && typeof receipt?.progress === "number" && Number.isFinite(receipt.progress)
    && receipt.progress >= 0 && receipt.progress <= 100 ? receipt.progress : undefined;
  const reference = activeAssetArtwork(asset, "image_generation");
  const adopted = stage === "returned" && reference && receipt?.outputAssetIds?.includes(reference.generatedAssetId);
  const stateLabel = ["queued", "retrying", "cancelling", "cancelled", "failed", "timeout", "waiting_stopped"].includes(stage) ? queue(stage) : t(stage);
  const help = stage === "returned" ? t(adopted ? "adopted" : "choose")
    : stage === "waiting" && percent === undefined ? t("noProgress")
    : stage === "waiting_stopped" ? queue("stoppedHelp") : stage === "failed" ? queue("failedHelp")
    : stage === "timeout" ? queue("timeoutHelp") : undefined;
  const needsAttention = ["checking", "unconfirmed", "unavailable", "waiting_stopped", "failed", "timeout", "noOutputs"].includes(stage);
  const Icon = stage === "returned" ? Check : needsAttention ? CircleAlert : Clock3;
  const record = !pending && receipt && projectId ? `/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/tasks?taskId=${encodeURIComponent(receipt.taskId)}` : undefined;

  return <section className="xj-ref-activity" aria-labelledby={titleId}>
    <div className="xj-ref-heading"><ImageIcon size={16} aria-hidden="true"/><h3 id={titleId}>{t("title", { name: asset.name })}</h3></div>
    <p className="xj-ref-source">{source ? t("version", { number: source.versionNo }) : t("unknownVersion")}{sourceId && asset.currentVersionId && sourceId !== asset.currentVersionId ? ` · ${t("earlierVersion")}` : null}</p>
    <div role="status" aria-atomic="true">
      <ol className="xj-ref-steps">
        {!pending && <li><Check size={15} aria-hidden="true"/><span>{t("received")}</span></li>}
        <li className={needsAttention ? "xj-ref-attention" : "xj-ref-current"}><Icon size={15} aria-hidden="true"/>
          <div><strong>{stateLabel}</strong>{inQueue && <small>{queue("queuePlace", { number: receipt?.queuePosition })}</small>}{help && <small>{help}</small>}</div>
        </li>
      </ol>
      {percent !== undefined && <label className="xj-ref-percent">{queue("progress")} · {percent}%<progress max={100} value={percent}/></label>}
    </div>
    {brief && <div className="xj-ref-basis"><h4>{t(brief.label)}</h4><p>{brief.text}</p></div>}
    {prompt && <details><summary>{t("prompt")}</summary><p>{prompt}</p></details>}
    {record && <a className="xj-ref-record" href={record} target={recordInNewTab ? "_blank" : undefined} rel={recordInNewTab ? "noopener noreferrer" : undefined}>{queue("detail")}<ArrowUpRight size={13} aria-hidden="true"/></a>}
  </section>;
}

export function useReferenceImageSubmission(props: ActivityProps) {
  const [key, setKey] = useState<string>();
  const submission = key && props.submission?.key === key ? props.submission : undefined;
  const task = key && referenceImageTask(props.asset.id, props.task, props.projectId)?.submissionKey === key ? props.task : undefined;
  return {
    begin(chatTurnId?: string) {
      const next = chatTurnId ? `asset-action:chat:${chatTurnId}` : `asset-action:${crypto.randomUUID()}`;
      setKey(next);
      return next;
    },
    clear: () => setKey(undefined),
    activity: submission || task ? <ReferenceImageActivity {...props} task={task} submission={submission}/> : undefined,
  };
}
