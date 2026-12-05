import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { ArrowRight, Check, Layers3 } from "lucide-react";
import { CreativeAssistant } from "@/xingjing_creative_assistant/CreativeAssistant";
import { CreativeError, prepareCreativePrompt, type CreativeApproval, type CreativeProposal, type CreativeReference } from "@/xingjing_creative_assistant/api";
import { useCreativeBrief } from "@/xingjing_creative_assistant/useCreativeBrief";
import { generationQuote } from "@/xingjing_generation_center/services";
import { AssetImageBilling, AssetImageSettings, ReferencePreview } from "./AssetReferenceGeneration";
import { TurnaroundPlanSuggestions } from "./TurnaroundPlanSuggestions";
import { activeAssetArtwork } from "./asset-artwork";
import { useAssetGenerationTranslation } from "./asset-generation-i18n";
import { assetImageCapabilities, type AssetImageControls } from "./asset-image-models";
import { initialAssetBrief } from "./asset-profile-i18n";
import { assetTaskBlocksGeneration } from "./asset-task-recovery";
import { allViews, basicViews, characterArtworkSource, drawingActions, isLayoutDraft, turnaroundViews, type DrawingStage, type LayoutDraft } from "./character-board";
import type { AssetItem, AssetsStoryboardPort, TaskReceipt } from "./contracts";
import { productionDraftSlot, readProductionDraft, writeProductionDraft, type ProductionDraftScope } from "./draft-state";
import { useTurnaroundTranslation } from "./turnaround-i18n";

interface Props {
  asset: AssetItem;
  api: AssetsStoryboardPort;
  scope: ProductionDraftScope & { episodeId?: string };
  generation: AssetImageControls;
  stage: DrawingStage;
  design: string;
  task?: TaskReceipt;
  submissionActivity?: ReactNode;
  displayedImage?: string;
  dirty: boolean;
  busy: boolean;
  canEdit: boolean;
  historyState: "checking" | "ready" | "failed";
  reloadHistory: () => void;
  onReload: () => void;
  onReference: () => void;
  onShowResult: () => void;
  onGenerate: (action: keyof typeof assetImageCapabilities, payload: Record<string, unknown>) => Promise<boolean>;
}

export function CharacterBoardProduction({ asset, api, scope, stage, design, generation, task, submissionActivity, displayedImage, dirty,
  busy, canEdit, historyState, reloadHistory, onReload, onReference, onShowResult, onGenerate }: Props) {
  const { t } = useTurnaroundTranslation();
  const { t: gen } = useAssetGenerationTranslation();
  const { models } = generation;
  const projectId = asset.projectId ?? models.projectId;
  const creativeScope = projectId ? { workspaceId: models.workspaceId, projectId } : undefined;
  const [slot] = useState(() => productionDraftSlot({ ...scope, projectId: projectId ?? scope.projectId }, "asset", `view-notes:${asset.id}`));
  const [layout, setLayout] = useState<LayoutDraft>(() => readProductionDraft(slot, isLayoutDraft)?.value
    ?? { selected: basicViews, customViews: "", direction: "" });
  const { selected, customViews } = layout;
  const expressions = layout.expressions ?? t("defaultExpressions");
  const drawingReference = stage === "reference";
  const drawingViews = stage === "sheet";
  const selectedViews = allViews.filter(key => selected.includes(key));
  const extraViews = customViews.split("\n").map(value => value.trim()).filter(Boolean);
  const requested = drawingViews ? [...new Set([...selectedViews.map(key => turnaroundViews[key]), ...extraViews])]
    : stage === "expressions" ? [...new Set(expressions.split(/[,，、;；\n]+/).map(value => value.trim()).filter(Boolean))] : [];
  const displayItems = drawingViews ? [...new Set([...selectedViews.map(key => t(key)), ...extraViews])] : requested;
  const sheetItems = displayItems.join(t("listSeparator")) || t(drawingViews ? "selectedViews" : "selectedExpressions");
  const initialDirection = drawingReference ? initialAssetBrief(asset) : drawingViews
    ? layout.direction || t("initialSheet", { name: asset.name, items: sheetItems })
    : t("initialExpressions", { name: asset.name, items: sheetItems });
  const [direction, setDirection, resetDirection] = useCreativeBrief(creativeScope, `asset:${asset.id}:${stage}`, initialDirection);
  useEffect(() => {
    if (canEdit) writeProductionDraft(slot, String(asset.version), layout);
  }, [slot, canEdit, asset.version, layout]);

  const reference = activeAssetArtwork(asset, "image_generation");
  const missingReference = !drawingReference && !reference;
  const { action, briefAction, prepare, confirm } = drawingActions[stage];
  const capability = assetImageCapabilities[action];
  const supportsReferences = models.offer(capability)?.acceptsReferences === true;
  const available = models.supports(capability);
  const serviceNotice = models.notice(capability);
  const selectedImage = (drawingReference && displayedImage) || reference?.generatedAssetId;
  const inputImage = supportsReferences ? selectedImage : undefined;
  const selectedAdopted = !!reference && selectedImage === reference.generatedAssetId;
  const referenceNotes = selectedAdopted ? reference.creatorDirection : undefined;
  const options = generation.choices[action].value;
  const quote = generationQuote(models.offer(capability));
  const working = assetTaskBlocksGeneration(task);
  const retryingStopped = task?.waitingStopped && task.capability === capability;
  const missingItems = !drawingReference && !requested.length;
  const blocked = !canEdit || busy || dirty || generation.pending || historyState !== "ready" || !asset.currentVersionId;
  const ready = !blocked && !working && available && !missingReference && !missingItems;
  const imageLabel = t(!inputImage ? "availableReference" : selectedAdopted ? "inputReference" : "inputCandidate", { name: asset.name });
  const sections = [
    design,
    asset.creativeSource?.scriptExcerpt && t("scriptSource") + "\n" + asset.creativeSource.scriptExcerpt,
    asset.creativeSource?.projectStyle && t("projectStyle") + "\n" + asset.creativeSource.projectStyle,
    selectedImage && imageLabel,
    referenceNotes && t("referenceDirections") + "\n" + referenceNotes,
    displayItems.length && t(drawingViews ? "angles" : "chosenExpressions") + "\n" + displayItems.join(t("listSeparator")),
  ].filter(Boolean);
  const productionVersion = JSON.stringify([asset.version, action, selectedImage, displayedImage, supportsReferences, requested, options, quote, design,
    asset.creativeSource?.scriptExcerpt, asset.creativeSource?.projectStyle]);
  const imageSource = selectedImage && projectId ? characterArtworkSource(projectId, selectedImage) : undefined;
  const linkedKey = "character-artwork:";
  const inputPreview = imageSource && projectId && <figure className="xj-turn-input">
    <div className="xj-turn-input-image"><ReferencePreview key={imageSource} source={imageSource} workspaceId={models.workspaceId}
      projectId={projectId} compact alt={imageLabel} className="xj-turn-input-thumb"/></div>
    <figcaption><strong>{imageLabel}</strong>
      {selectedAdopted && reference.versionNo != null && <span>{t("version", { number: reference.versionNo })}</span>}
      {referenceNotes && <details><summary>{t("referenceDirections")}</summary><p>{referenceNotes}</p></details>}
    </figcaption>
  </figure>;

  function generationPayload(proposal: CreativeProposal | null, files: CreativeReference[]) {
    const notes = proposal?.prompt ?? "";
    const editedArtwork = proposal?.intent === "confirm" && displayedImage && displayedImage !== inputImage ? [displayedImage] : [];
    return {
      sourceVersionId: asset.currentVersionId,
      ...(!drawingReference ? { items: requested } : {}),
      ...(drawingViews ? { direction: notes } : notes ? { creativeDirection: notes } : {}),
      ...(inputImage ? { referenceOutputId: inputImage } : {}),
      referenceIds: supportsReferences ? [...new Set([...editedArtwork,
        ...files.filter(item => item.kind === "image" && !item.linkedKey?.startsWith(linkedKey)).map(item => item.id)])] : [],
      ...(quote ? { expectedQuote: quote } : {}),
    };
  }
  function submit(approval: CreativeApproval, proposal: CreativeProposal | null, files: CreativeReference[]) {
    if (!ready || !approval.previewToken) return Promise.resolve(false);
    return onGenerate(action, { ...generationPayload(proposal, files), approvedPrompt: approval.approvedPrompt, previewToken: approval.previewToken,
      ...(approval.outputAspectRatio ? { outputAspectRatio: approval.outputAspectRatio } : {}) });
  }
  const assistant = creativeScope && canEdit ? {
    scope: creativeScope, scopeKey: drawingReference ? asset.id : `${asset.id}:${stage}`, topic: "character", versionKey: productionVersion,
    studioProduction: (displayedImage || selectedImage) && !supportsReferences ? "needsReferenceModel" : "ready",
    context: { title: asset.name + " · " + t(stage), sourceText: sections.join("\n\n"), medium: "image" },
    linkedMedia: selectedImage ? [{ key: linkedKey + selectedImage, name: asset.name, detail: t("discussReference"),
      url: characterArtworkSource(creativeScope.projectId, selectedImage), projectId: creativeScope.projectId, kind: "image" }] : undefined,
    briefEditor: { value: direction, onChange: setDirection, onReset: resetDirection, action: briefAction, label: t("drawingDirections", { kind: t(stage) }),
      placeholder: t(drawingReference ? "referenceDirectionHint" : drawingViews ? "directionHint" : "expressionDirectionHint"),
      prepareLabel: t(prepare), disabled: busy, prepareDisabled: !ready },
    onClose: onShowResult, submittedReturnLabel: t("boardProgress"), canGenerate: ready, acceptImageReferences: supportsReferences, submissionActivity,
    confirmLabel: retryingStopped ? gen("restartConfirm") : t(confirm),
    productionNote: retryingStopped ? gen("restartDetail", { name: asset.name }) : generation.rejection,
    productionSettings: <><AssetImageSettings generation={generation} action={action} label={asset.name + " · " + t(stage)} disabled={busy || generation.pending || working}/>
      <AssetImageBilling key={capability} generation={generation} capability={capability}/></>,
    reviewedImages: displayItems.length > 0 && <p className="xj-turn-input-items">
      <strong>{t(drawingViews ? "angles" : "chosenExpressions")}</strong>{displayItems.join(t("listSeparator"))}</p>,
    onPrepare: async (proposal, files, revised) => {
      const payload = { ...generationPayload(proposal, files), ...revised };
      const preview = await prepareCreativePrompt(creativeScope, "assets", asset.id, asset.version, action, payload, options);
      if (!preview.previewToken) throw new CreativeError("ASSET_GENERATION_PREVIEW_CHANGED", 409);
      return preview;
    },
    onGenerate: submit,
  } satisfies ComponentProps<typeof CreativeAssistant> : undefined;

  return <section className="xj-turn-panel">
    <header><h2><Layers3 aria-hidden="true"/>{t(stage)}</h2></header>
    <div className="xj-turn-body">
      {missingReference && <div className="xj-turn-dependency" role="status"><p>{t("refFirst")}</p>
        <button type="button" className="xj-turn-link" onClick={onReference}>{t("goReference")} <ArrowRight size={15}/></button>
      </div>}
      {inputPreview}
      {drawingReference && selectedImage && available && !supportsReferences && <p role="status">{t("textOnlyReference")}</p>}
      {drawingViews && <><fieldset><legend>{t("angles")}</legend><div className="xj-turn-choices">
        {allViews.map(key => <button type="button" key={key} aria-pressed={selected.includes(key)} disabled={!canEdit}
          onClick={() => setLayout(current => ({ ...current, selected: current.selected.includes(key)
            ? current.selected.filter(view => view !== key) : [...current.selected, key] }))}>
          {selected.includes(key) && <Check size={13} aria-hidden="true"/>}{t(key)}
        </button>)}
      </div></fieldset>
        <label>{t("customLabel")}<textarea rows={2} maxLength={500} value={customViews} readOnly={!canEdit} placeholder={t("customHint")}
          onChange={event => setLayout({ ...layout, customViews: event.target.value })}/></label></>}
      {stage === "expressions" && <label>{t("expressionItems")}<textarea rows={2} value={expressions} readOnly={!canEdit}
        onChange={event => setLayout({ ...layout, expressions: event.target.value })}/></label>}
      {missingItems && <p role="status">{t(drawingViews ? "selectOne" : "selectExpression")}</p>}
      {dirty && <p className="xj-turn-notice" role="status">{t("saveFirst")}</p>}
      {historyState !== "ready" && <p role="status">{t(historyState === "checking" ? "pending" : "lookupFailed")} {historyState === "failed" &&
        <button type="button" className="xj-turn-link" onClick={reloadHistory}>{t("retry")}</button>}</p>}
      {generation.rejection && <p className="xj-turn-notice" role="status">{generation.rejection}</p>}
      {canEdit && !available && <p role="status">{gen(serviceNotice ?? (drawingReference ? "modelMissing" : "noDerivative"))} {serviceNotice !== "checking" &&
        <button type="button" className="xj-turn-link" onClick={models.recheck}>{t("retry")}</button>}</p>}
      {canEdit && !creativeScope && <p role="status">{gen("ownerProjectRequired")}</p>}
      {assistant && (drawingViews ? <TurnaroundPlanSuggestions key={JSON.stringify([asset.version, selectedViews])}
        assistant={assistant} api={api} asset={asset} scope={{ ...assistant.scope, episodeId: scope.episodeId }} draftScope={scope}
        viewIds={selectedViews} views={selectedViews.map(key => t(key))} notes={{ customViews, direction }} disabled={busy || dirty} onReload={onReload}
        onApply={notes => {
          setLayout(current => ({ ...current, customViews: notes.customViews }));
          if (notes.direction !== direction) setDirection(notes.direction);
        }}/>
        : <CreativeAssistant {...assistant}/>)}
    </div>
  </section>;
}
