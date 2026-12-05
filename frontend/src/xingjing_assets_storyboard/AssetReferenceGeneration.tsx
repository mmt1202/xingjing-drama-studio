import { useAssetEditorTranslation } from "./editor-i18n";
import { useEffect, useState, type ComponentProps } from "react";
import { ZoomIn } from "lucide-react";
import { ArtworkViewer } from "./ArtworkViewer";
import { useTurnaroundTranslation } from "./turnaround-i18n";
import type { AssetItem, GenerationCreditBalance, TaskReceipt } from "./contracts";
import { useAssetGenerationTranslation } from "./asset-generation-i18n";
import { button, panel } from "./ui";
import { assetTaskBlocksGeneration } from "./asset-task-recovery";
import { ReferenceImageActivity, referenceImageTask, useReferenceImageSubmission } from "./ReferenceImageActivity";
import { useReferenceActivityText } from "./reference-activity-i18n";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import { CreativeAssistant } from "@/xingjing_creative_assistant/CreativeAssistant";
import { AiActionSettings } from "@/xingjing_ai/AiActionSettings";
import { generationQuote } from "@/xingjing_generation_center/services";
import { CreativeError, prepareCreativePrompt, type CreativeProposal, type CreativeReference } from "@/xingjing_creative_assistant/api";
import type { AssetImageCapability, AssetImageControls } from "./asset-image-models";
import { activeAssetArtwork } from "./asset-artwork";

export function AssetImageSettings({ generation, action, label, disabled }: {
  generation: AssetImageControls; action: keyof AssetImageControls["choices"]; label: string; disabled: boolean;
}) {
  const choice = generation.choices[action];
  return <AiActionSettings workspaceId={generation.models.workspaceId} projectId={generation.models.projectId} scopeKey={choice.key} kind="image"
    label={label} value={choice.value} onChange={choice.setValue} disabled={disabled}/>;
}

export function ReferencePreview({ source, alt, workspaceId, projectId, className, compact }: { source: string; alt: string; workspaceId: string; projectId: string; className?: string; compact?: boolean }) {
  const { t } = useAssetGenerationTranslation();
  const { t: art } = useTurnaroundTranslation();
  const media = useAuthenticatedMedia({ source, workspaceId, projectId });
  const [openedUrl, setOpenedUrl] = useState<string>();
  if (media.error) return <div className="mt-3 text-sm text-amber-200" role="status">
    {t("previewFailed")} <button type="button" className={button} onClick={media.retry}>{t("retryImage")}</button>
  </div>;
  return media.url ? <>
    <button type="button" className="xj-art-open" aria-label={art("enlarge", { name: alt })} onClick={() => setOpenedUrl(media.url)}>
      <img src={media.url} alt={alt} onError={media.decodeFailed} className={className ?? "mt-3 max-h-64 w-full rounded-xl object-contain"} />
      <span aria-hidden="true"><ZoomIn size={15} />{!compact && art("viewOriginal")}</span>
    </button>
    {openedUrl === media.url && <ArtworkViewer url={media.url} mime={media.mimeType} title={alt} onClose={() => setOpenedUrl(undefined)} />}
  </> :
    <p role="status" className="mt-2 text-xs text-slate-400">{t("loadingImage")}</p>;
}

function imagePrice(minor: number, currency: string, language: string | undefined) {
  const formatter = new Intl.NumberFormat(language, { style: "currency", currency });
  return formatter.format(minor / 10 ** (formatter.resolvedOptions().maximumFractionDigits ?? 2));
}

export function AssetImageBilling({ generation, capability }: { generation: AssetImageControls; capability: AssetImageCapability }) {
  const { t, i18n } = useAssetGenerationTranslation();
  const { models, getCreditBalance } = generation;
  const offer = models.offer(capability);
  const workspaceId = models.workspaceId;
  const canView = offer?.canViewBilling === true;
  const rejected = generation.creditRejection === capability;
  const [expanded, setExpanded] = useState(false);
  const [balance, setBalance] = useState<GenerationCreditBalance | null>();
  const showBalance = canView && (expanded || rejected);

  useEffect(() => {
    if (!showBalance || !getCreditBalance) return;
    const controller = new AbortController();
    void getCreditBalance(workspaceId, controller.signal).then(
      (value) => { if (!controller.signal.aborted) setBalance(value); },
      () => { if (!controller.signal.aborted) setBalance(null); },
    );
    return () => controller.abort();
  }, [showBalance, rejected, getCreditBalance, workspaceId]);

  return <>
    {models.supports(capability) && offer?.currency && offer.estimatedMinor != null ? <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-slate-300">
      <p>{t(offer.successfulOutputMinor === 0 ? "freeReserve" : "estimate", { amount: imagePrice(offer.estimatedMinor, offer.currency, i18n.resolvedLanguage) })}
        {offer.successfulOutputMinor != null && offer.successfulOutputMinor > 0 ? ` ${t("charge", { amount: imagePrice(offer.successfulOutputMinor, offer.currency, i18n.resolvedLanguage) })}` : null}</p>
      {canView && !rejected ? <button type="button" aria-expanded={expanded} className="text-violet-300 underline underline-offset-2" onClick={() => { setBalance(undefined); setExpanded(!expanded); }}>{t(expanded ? "hideBalance" : "showBalance")}</button> : null}
    </div> : null}
    {rejected || showBalance ? <div role="status" className={`mt-3 space-y-1 rounded-lg border px-3 py-2 text-sm leading-6 ${rejected ? "border-amber-300/20 bg-amber-300/5 text-amber-100" : "border-white/10 text-slate-300"}`}>
      {rejected ? <p>{t("insufficient")}</p> : null}
      {showBalance && (balance ? <p>{t("balanceAmounts", {
        available: imagePrice(balance.availableMinor, balance.currency, i18n.resolvedLanguage),
        held: imagePrice(balance.heldMinor, balance.currency, i18n.resolvedLanguage),
      })} {rejected && balance.heldMinor > 0 ? t("heldHint") : null}</p> : <p>{t(balance === undefined && getCreditBalance ? "balanceLoading" : "balanceUnavailable")}</p>)}
      {rejected && offer && !offer.canManageBilling ? <p>{t("askOwner")}</p> : null}
      {showBalance ? <a className="inline-block underline underline-offset-2" href={`/app/workspaces/${encodeURIComponent(workspaceId)}/billing`}>{t("balanceLink")}</a> : null}
    </div> : null}
  </>;
}

export function AssetImageCandidates({ asset, task, projectId, workspaceId, disabled, onAdopt }: {
  asset: AssetItem; task?: TaskReceipt; projectId?: string; workspaceId: string; disabled: boolean; onAdopt: (id: string) => void;
}) {
  const { t } = useAssetGenerationTranslation();
  const { t: art } = useTurnaroundTranslation();
  if (task?.status !== "succeeded" || !task.outputAssetIds?.length) return null;
  const reference = task.capability === "image_generation";
  const current = activeAssetArtwork(asset, reference ? "image_generation" : "character_expressions");
  return <div className="mt-4">
    <h3 className="text-sm font-semibold">{reference ? t("candidateTitle") : art("expressions")}</h3>
    {reference && <p className="mt-2 text-xs leading-6 text-slate-400">{t("candidateHint")}</p>}
    <div className="mt-3 grid gap-3 sm:grid-cols-2">{task.outputAssetIds.map((id, index) => {
      const label = reference ? t("candidate", { name: asset.name, number: index + 1 }) : art("candidateNumber", { number: index + 1 });
      const adopted = current?.generatedAssetId === id;
      return <div key={id} className="rounded-xl border border-white/10 p-3">
        {task.outputUrls?.[index] && projectId ? <ReferencePreview source={task.outputUrls[index]} workspaceId={workspaceId} projectId={projectId} alt={label}/> : <p className="text-sm">{label}</p>}
        <button type="button" className={`${button} mt-3 w-full`} disabled={disabled || adopted} onClick={() => onAdopt(id)}>
          {t(adopted ? "adopted" : reference ? "adopt" : "adoptExpression")}
        </button>
      </div>;
    })}</div>
  </div>;
}

export type AssetReferenceWorkflow = {
  canManage: boolean; busy: boolean; draftBlocked: boolean; ownerProject: boolean; task?: TaskReceipt;
  generation: AssetImageControls;
  onGenerate: (payload: Record<string, unknown>, submissionKey?: string) => Promise<boolean>; onAdopt: (generatedAssetId: string) => void;
};

type ProfileAssistant = Pick<ComponentProps<typeof CreativeAssistant>, "scope" | "scopeKey" | "context" | "versionKey" | "assetThread"> & {
  briefEditor: NonNullable<ComponentProps<typeof CreativeAssistant>["briefEditor"]>;
};

export function AssetReferenceGeneration({ asset, canManage, busy, generation, draftBlocked, ownerProject, assistant, task, onGenerate, onAdopt }: AssetReferenceWorkflow & {
  asset: AssetItem; assistant?: ProfileAssistant;
}) {
  const { t } = useAssetGenerationTranslation();
  const { t: editor } = useAssetEditorTranslation();
  const thread = assistant?.assetThread;
  const { t: art } = useTurnaroundTranslation();
  const { t: activityText } = useReferenceActivityText();
  const version = asset.versions.find((item) => item.id === asset.currentVersionId);
  const reference = activeAssetArtwork(asset, "image_generation");
  const hasReference = Boolean(reference);
  const working = assetTaskBlocksGeneration(task);
  const blocked = busy || generation.pending || draftBlocked || !canManage || !ownerProject;
  const { models } = generation;
  const ready = models.supports("image_generation");
  const serviceNotice = models.notice("image_generation");
  const projectId = asset.projectId ?? models.projectId;
  const referenceTask = referenceImageTask(asset.id, task, projectId);
  const latestChatOutput = referenceTask?.status === "succeeded" && referenceTask.sourceVersionId === asset.currentVersionId
    && referenceTask.submissionKey?.startsWith("asset-action:chat:") ? referenceTask.outputAssetIds?.[0] : undefined;
  const productionDisabled = blocked || !version || !ready || !!generation.history || working;
  const offer = models.offer("image_generation");
  const directReferences = offer?.acceptsReferences === true;
  const quote = generationQuote(offer);
  const options = generation.choices.generateReferenceImage.value;
  const submission = useReferenceImageSubmission({ asset, workspaceId: models.workspaceId, projectId, task: referenceTask, submission: generation.referenceSubmission });
  const stopped = referenceTask?.waitingStopped;
  const settings = ownerProject && canManage && <AssetImageSettings generation={generation} action="generateReferenceImage"
    label={asset.name + " · " + t("generate")} disabled={blocked || working}/>;
  const source = reference && projectId
    ? `/api/v1/generation-assets/${encodeURIComponent(reference.generatedAssetId)}/content?projectId=${encodeURIComponent(projectId)}` : undefined;
  const imageVersion = reference?.versionNo ?? asset.versions.find(item => item.id === reference?.versionId)?.versionNo;
  const imageLabel = t(directReferences ? "imageInput" : "savedImage", { name: asset.name, version: imageVersion ? ` v${imageVersion}` : "" });
  const sourceDirection = reference?.creatorDirection || asset.creativeSource?.referenceDirection;
  const linkedKey = reference ? `${asset.type === "character" ? "character" : "asset"}-artwork:${reference.generatedAssetId}` : undefined;
  function imageInput(proposal: CreativeProposal | null, files: CreativeReference[]) {
    const image = proposal?.intent === "confirm" && proposal.sourceBase !== "original"
      ? latestChatOutput ?? reference?.generatedAssetId : reference?.generatedAssetId;
    return {
      sourceVersionId: asset.currentVersionId,
      ...(proposal?.prompt ? { creativeDirection: proposal.prompt } : {}),
      ...(directReferences && image ? { referenceOutputId: image } : {}),
      referenceIds: directReferences ? files.filter(file => file.kind === "image" && (!linkedKey || file.linkedKey !== linkedKey)).map(file => file.id) : [],
      ...(quote ? { expectedQuote: quote } : {}),
    };
  }
  const currentActivity = Boolean(generation.referenceSubmission || assetTaskBlocksGeneration(referenceTask)) && submission.activity;
  const hasNewCandidate = referenceTask?.status === "succeeded" &&
    referenceTask.outputAssetIds?.some(id => id !== reference?.generatedAssetId);
  const availability = <>
      {!version && <p className="mt-2 text-xs text-amber-200">{t("sourceMissing")}</p>}
      {draftBlocked ? <p role="status" className="mt-3 text-xs text-amber-200">{t("savedFirst")}</p> : null}
      {generation.rejection ? <p role="status" className="mt-3 text-sm text-amber-200">{generation.rejection}</p> : null}
      {ownerProject && !ready ? <div className="mt-4 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3">
        <p role="status" className="text-sm leading-6 text-amber-100">{t(serviceNotice ?? "modelMissing")}</p>
        {serviceNotice === "checking" ? null : <div className="mt-2 flex flex-wrap items-center gap-3">
          <button type="button" className={button} onClick={models.recheck}>{t("checkModels")}</button>
        </div>}
      </div> : null}
      {ownerProject && generation.history && <p role="status" className="mt-3 text-sm text-slate-300">{art(generation.history.state === "checking" ? "pending" : "lookupFailed")}
        {generation.history.state === "failed" && <button type="button" className={button} onClick={generation.history.retry}>{art("retry")}</button>}</p>}
  </>;
  const mediaRecords = <>
      {!currentActivity && <ReferenceImageActivity asset={asset} workspaceId={models.workspaceId} projectId={projectId} task={referenceTask} submission={generation.referenceSubmission}/>}
      {(!generation.referenceSubmission || generation.referenceSubmission.key === referenceTask?.submissionKey) && <AssetImageCandidates asset={asset} workspaceId={models.workspaceId} projectId={projectId} task={referenceTask} disabled={blocked} onAdopt={onAdopt}/>}
  </>;
  return <section aria-label={thread ? editor("conversation") : t("title")} className={assistant ? "mt-3" : `${panel} mt-5 p-5`}>
    {!assistant && <h2 className="font-semibold">{t("title")}</h2>}
    {!ownerProject ? <p role="status" className="mt-3 text-xs leading-6 text-amber-200">{t("ownerProjectRequired")}</p> : null}
    {asset.type === "voice" ? <p className="mt-3 text-xs text-slate-400">{t("voice")}</p> : <>
      {!thread && source && projectId && <details className="mb-3 text-sm text-slate-300">
        <summary className="w-fit cursor-pointer">{imageLabel}</summary>
        <ReferencePreview source={source} workspaceId={models.workspaceId} projectId={projectId} alt={t("preview", { name: asset.name })}/>
        {sourceDirection && <details className="mt-2 text-xs"><summary className="cursor-pointer">{art("referenceDirections")}</summary>
          <p className="mt-1 whitespace-pre-wrap">{sourceDirection}</p></details>}
      </details>}
      {!thread && availability}
      {assistant && <CreativeAssistant {...assistant}
        assetThread={thread && { ...thread, media: <>{availability}{thread.media}
          {!!(referenceTask || generation.referenceSubmission) && !currentActivity &&
            (hasNewCandidate ? mediaRecords : <details className="xj-asset-media-record"><summary>{editor("artworkWork")}</summary>{mediaRecords}</details>)}</> }}
        topic="character" onClose={() => undefined}
        studioProduction={(hasReference || latestChatOutput) && !directReferences ? "needsReferenceModel" : "ready"}
        context={{ ...assistant.context, sourceText: [assistant.context.sourceText, reference && imageLabel,
          reference && sourceDirection && art("referenceDirections") + "\n" + sourceDirection].filter(Boolean).join("\n\n") }}
        linkedMedia={source && projectId && linkedKey ? [{ key: linkedKey, name: asset.name, detail: t("discussImage"), url: source, projectId, kind: "image" }] : undefined}
        versionKey={JSON.stringify([assistant.versionKey, asset.currentVersionId, reference?.generatedAssetId, latestChatOutput, directReferences, options, quote])}
        briefEditor={{ ...assistant.briefEditor, prepareDisabled: productionDisabled, prepareLabel: t(hasReference || stopped ? "reviewNext" : "reviewImage"),
          primary: <div className="flex flex-wrap items-center gap-2">{assistant.briefEditor.primary}{settings}</div> }}
        canGenerate={!productionDisabled} acceptImageReferences={directReferences}
        confirmLabel={stopped ? t("restartConfirm") : activityText("confirm")} submissionActivity={currentActivity}
        productionSettings={<AssetImageBilling generation={generation} capability="image_generation"/>}
        productionNote={stopped ? t("restartDetail", { name: asset.name })
          : generation.creditRejection === "image_generation" ? t("insufficient") : generation.rejection}
        onPrepare={async (proposal, files, revised) => {
          submission.clear();
          const input = imageInput(proposal, files);
          const preview = await prepareCreativePrompt(assistant.scope, "assets", asset.id, asset.version, "generateReferenceImage",
            { ...input, ...(revised && { approvedPrompt: revised.approvedPrompt }) }, options);
          if (!preview.previewToken) throw new CreativeError("ASSET_GENERATION_PREVIEW_CHANGED", 409);
          return preview;
        }}
        onGenerate={(approval, proposal, files, chatTurnId) => {
          if (productionDisabled || !approval.previewToken) return Promise.resolve(false);
          return onGenerate({ ...approval, ...imageInput(proposal, files) }, submission.begin(chatTurnId));
        }}/>}
      {!thread && mediaRecords}
    </>}
  </section>;
}
