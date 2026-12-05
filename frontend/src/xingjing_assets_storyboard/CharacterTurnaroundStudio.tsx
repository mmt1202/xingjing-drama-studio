import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Box, Check, ClipboardPenLine, Images, Save } from "lucide-react";
import { ReferencePreview } from "./AssetReferenceGeneration";
import { ReferenceImageActivity, referenceImageTask, useReferenceImageSubmission } from "./ReferenceImageActivity";
import { assetTaskBlocksGeneration } from "./asset-task-recovery";
import { activeAssetArtwork } from "./asset-artwork";
import { DraftRecoveryNotice } from "./DraftRecoveryNotice";
import { CharacterArtworkLibrary } from "./CharacterArtworkLibrary";
import { CharacterBoardProduction } from "./CharacterBoardProduction";
import { allViews, basicViews, characterArtworkSource, drawingStages, turnaroundViews, type DrawingStage } from "./character-board";
import { assetImageCapabilities, type AssetImageControls } from "./asset-image-models";
import { profileDetails, useAssetProfileTranslation } from "./asset-profile-i18n";
import type { AssetItem, AssetsStoryboardPort, CharacterArtworkKind, TaskReceipt } from "./contracts";
import type { ProductionDraftScope } from "./draft-state";
import { useTurnaroundTranslation } from "./turnaround-i18n";
import { useRecoverableDraft } from "./useRecoverableDraft";
import "./turnaround.css";

const briefFields = ["description", ...profileDetails.character] as const;
const kindStages: Record<CharacterArtworkKind, DrawingStage> = {
  image_generation: "reference", character_turnaround: "sheet", character_expressions: "expressions",
};
type Brief = Record<typeof briefFields[number], string>;
type SavedBrief = Pick<Brief, "description" | "appearance"> & Partial<Brief>;
function briefOf(asset: AssetItem): Brief {
  const metadata = asset.metadata;
  return {
    description: asset.description ?? "",
    appearance: typeof metadata.appearance === "string" ? metadata.appearance : "",
    personality: typeof metadata.personality === "string" ? metadata.personality : "",
    speakingStyle: typeof metadata.speakingStyle === "string" ? metadata.speakingStyle : "",
  };
}
function isBrief(value: unknown): value is SavedBrief {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<Brief>;
  return typeof entry.description === "string" && typeof entry.appearance === "string"
    && (entry.personality === undefined || typeof entry.personality === "string")
    && (entry.speakingStyle === undefined || typeof entry.speakingStyle === "string");
}

function CharacterBrief({ asset, scope, editable, busy, saving, saveLocked, conflict, onReload, onDirty, onSave, children }: {
  asset: AssetItem; scope: ProductionDraftScope; editable: boolean; busy: boolean; saving: boolean; saveLocked: boolean; conflict: boolean;
  onDirty: (dirty: boolean) => void; onReload: () => void; onSave: (change: Record<string, unknown>, version: number) => void;
  children: (design: string, draftBlocked: boolean) => ReactNode;
}) {
  const { t } = useTurnaroundTranslation();
  const { t: profile } = useAssetProfileTranslation();
  const [base, setBase] = useState(() => ({ ...briefOf(asset), version: asset.version }));
  const [draft, setDraft] = useState<Brief>(() => briefOf(asset));
  const dirty = briefFields.some(field => base[field] !== draft[field]);
  const value = dirty ? draft : briefOf(asset);
  const recovery = useRecoverableDraft<SavedBrief>({ scope, kind: "asset", objectId: `turnaround:${asset.id}`, sourceVersion: String(base.version),
    currentSourceVersion: String(asset.version), value: draft, dirty, validate: isBrief });
  const stale = dirty && base.version !== asset.version;
  const disabled = !editable || busy || !!recovery.pending;
  useEffect(() => {
    onDirty(dirty || !!recovery.pending);
    return () => onDirty(false);
  }, [dirty, recovery.pending, onDirty]);

  function change(field: keyof Brief, text: string) {
    if (!dirty) setBase({ ...briefOf(asset), version: asset.version });
    setDraft({ ...value, [field]: text });
  }
  function reset() {
    const saved = briefOf(asset);
    setBase({ ...saved, version: asset.version });
    setDraft(saved);
    recovery.clear();
  }
  function rebase() {
    const saved = briefOf(asset);
    const rebased = { ...saved };
    for (const field of briefFields) if (draft[field] !== base[field]) rebased[field] = draft[field];
    setDraft(rebased);
    setBase({ ...saved, version: asset.version });
  }
  function save() {
    const metadata = Object.fromEntries(profileDetails.character.filter(key => draft[key] !== base[key]).map(key => [key, draft[key]]));
    onSave({
      ...(draft.description !== base.description ? { description: draft.description } : {}),
      ...(Object.keys(metadata).length ? { metadata } : {}),
    }, base.version);
  }
  const version = asset.versions.find((item) => item.id === asset.currentVersionId);
  const fieldLabel = (key: keyof Brief) => key === "description" ? t("brief") : key === "appearance" ? t("appearance") : profile(key);
  const design = briefFields.filter(key => value[key].trim()).map(key => fieldLabel(key) + "\n" + value[key]).join("\n\n");
  return <><section className="xj-turn-panel xj-turn-brief">
    <header><h2><ClipboardPenLine aria-hidden="true" />{t("profile")}</h2>{version && <span>{t("version", { number: version.versionNo })}</span>}</header>
    <div className="xj-turn-body">
      {recovery.pending && <DraftRecoveryNotice busy={busy} canResume={editable && recovery.canResume} value={recovery.pending.value}
        onResume={() => recovery.resume((restored) => { const saved = briefOf(asset); setBase({ ...saved, version: asset.version }); setDraft({ ...saved, ...restored }); })} onDiscard={reset} />}
      {briefFields.map(key => <label key={key}>{fieldLabel(key)}<textarea rows={key === "description" ? 3 : 2} value={value[key]} readOnly={disabled}
        placeholder={key === "description" ? t("briefHint") : key === "appearance" ? t("appearanceHint") : undefined}
        onChange={event => change(key, event.target.value)}/></label>)}
      {(asset.creativeSource?.scriptExcerpt || asset.creativeSource?.projectStyle) && <details className="xj-turn-sources"><summary>{t("sourceMaterials")}</summary>
        {asset.creativeSource.scriptExcerpt && <div><strong>{t("scriptSource")}</strong><p>{asset.creativeSource.scriptExcerpt}</p></div>}
        {asset.creativeSource.projectStyle && <div><strong>{t("projectStyle")}</strong><p>{asset.creativeSource.projectStyle}</p></div>}
      </details>}
      {(conflict || stale) && <div className="xj-turn-notice" role="status">{t("staleDraft")} {stale
        ? <><details><summary>{t("compare")}</summary>{briefFields.map(key => <p key={key}><strong>{fieldLabel(key)}</strong> {briefOf(asset)[key]}</p>)}</details><button type="button" onClick={rebase} disabled={disabled}>{t("rebase")}</button></>
        : <button type="button" onClick={onReload} disabled={busy}>{t("load")}</button>}</div>}
      {editable ? <div className="xj-turn-save">
        <button type="button" className="xj-turn-secondary" disabled={disabled || saveLocked || !dirty || stale || conflict} onClick={save}><Save size={15} />{t(saving ? "saving" : "save")}</button>
        {dirty ? <button type="button" className="xj-turn-link" disabled={busy} onClick={reset}>{t("undo")}</button> : design && <span><Check size={14} />{t("saved")}</span>}
      </div> : <p>{t("readOnly")}</p>}
    </div>
  </section>{children(design, dirty || !!recovery.pending || conflict)}</>;
}

export function CharacterTurnaroundStudio({ asset, api, scope, generation, task, historyState, reloadHistory, canEdit, busy, dirty, reset, conflict,
  initialStage, onSave, onDirty, onReload, onGenerate, onAdopt }: {
  asset: AssetItem; api: AssetsStoryboardPort; scope: ProductionDraftScope & { episodeId?: string }; generation: AssetImageControls; task?: TaskReceipt;
  initialStage?: DrawingStage;
  historyState: "checking" | "ready" | "failed"; reloadHistory: () => void; canEdit: boolean; busy: boolean; dirty: boolean; reset: number; conflict: boolean;
  onSave: (change: Record<string, unknown>, version: number) => void; onDirty: (dirty: boolean) => void; onReload: () => void;
  onGenerate: (action: keyof typeof assetImageCapabilities, payload: Record<string, unknown>, submissionKey?: string) => Promise<boolean>;
  onAdopt: (id: string) => void;
}) {
  const { t } = useTurnaroundTranslation();
  const [chosenStage, setChosenStage] = useState<{ entry?: DrawingStage; value: DrawingStage }>();
  const [inspection, setInspection] = useState<{ task: string; id: string | null }>();
  const canvas = useRef<HTMLElement>(null);
  const { models } = generation;
  const projectId = asset.projectId ?? models.projectId;
  const referenceTask = referenceImageTask(asset.id, task, projectId);
  const activity = { asset, workspaceId: models.workspaceId, projectId, task: referenceTask, submission: generation.referenceSubmission };
  const referenceSubmission = useReferenceImageSubmission(activity);
  const artwork = {
    reference: activeAssetArtwork(asset, "image_generation"),
    sheet: activeAssetArtwork(asset, "character_turnaround"),
    expressions: activeAssetArtwork(asset, "character_expressions"),
  };
  const taskStage = task?.capability && Object.hasOwn(kindStages, task.capability) ? kindStages[task.capability as CharacterArtworkKind] : undefined;
  const taskKind = t(taskStage ?? "image");
  const outputs = task?.status === "succeeded" ? task.outputAssetIds ?? [] : [];
  const adoptedTaskImage = taskStage ? artwork[taskStage]?.generatedAssetId : undefined;
  const fresh = outputs.find(id => id !== adoptedTaskImage);
  const adoptedTaskResult = !!adoptedTaskImage && outputs.includes(adoptedTaskImage);
  const working = assetTaskBlocksGeneration(task);
  const pendingStage = (fresh || working || task?.waitingStopped) && taskStage;
  const defaultStage = artwork.reference ? pendingStage || "sheet" : "reference";
  const stage = chosenStage && chosenStage.entry === initialStage ? chosenStage.value : initialStage ?? defaultStage;
  const current = artwork[stage];
  const inspected = task && stage === taskStage && inspection?.task === task.taskId ? inspection.id : undefined;
  const candidate = stage === taskStage ? inspected === undefined ? adoptedTaskResult ? undefined : fresh : inspected : undefined;
  const shown = candidate ?? current?.generatedAssetId;
  const showingCandidate = !!candidate && candidate !== current?.generatedAssetId;
  const source = shown && projectId ? characterArtworkSource(projectId, shown) : undefined;
  const oldCandidate = showingCandidate && task?.sourceVersionId && task.sourceVersionId !== asset.currentVersionId;
  const blocked = !canEdit || busy || dirty || conflict || generation.pending || historyState !== "ready" || !asset.currentVersionId;
  const taskLink = projectId && task ? `/app/workspaces/${encodeURIComponent(models.workspaceId)}/projects/${encodeURIComponent(projectId)}/tasks?taskId=${encodeURIComponent(task.taskId)}` : undefined;
  function selectStage(value: DrawingStage) {
    setChosenStage({ entry: initialStage, value });
  }
  function showResult() {
    canvas.current?.focus({ preventScroll: true });
    canvas.current?.scrollIntoView({ block: "start" });
  }
  function adopt(id: string, kind?: CharacterArtworkKind) {
    if (blocked) return;
    if (kind) selectStage(kindStages[kind]);
    if (task) setInspection({ task: task.taskId, id: outputs.includes(id) ? id : null });
    onAdopt(id);
  }
  return <div className={asset.jointSpeech ? "xj-turn-studio xj-turn-readonly" : "xj-turn-studio"}>
    <div className="xj-turn-modebar"><div className="xj-turn-switch" role="group" aria-label={t("canvas")}>
      {drawingStages.map(key => <button type="button" key={key} aria-pressed={stage === key} onClick={() => selectStage(key)}>{t(key)}</button>)}
    </div></div>
    {!asset.jointSpeech && <div className="xj-turn-controls">
      <CharacterBrief key={reset} asset={asset} scope={scope} editable={canEdit} busy={busy} saving={generation.activeAction === "updateAsset"}
        saveLocked={generation.pending} conflict={conflict} onReload={onReload} onSave={onSave} onDirty={onDirty}>
        {(design, draftBlocked) => <CharacterBoardProduction asset={asset} api={api} scope={scope} stage={stage} design={design}
          generation={generation} task={task} displayedImage={shown}
          submissionActivity={stage === "reference" && generation.referenceSubmission ? referenceSubmission.activity : undefined}
          busy={busy} canEdit={canEdit} dirty={dirty || draftBlocked} historyState={historyState} reloadHistory={reloadHistory}
          onReload={onReload} onReference={() => selectStage("reference")} onShowResult={showResult}
          onGenerate={(action, payload) => {
            selectStage(stage);
            return onGenerate(action, payload, action === "generateReferenceImage" ? referenceSubmission.begin() : undefined);
          }}/>}
      </CharacterBrief>
    </div>}
    <div className="xj-turn-board-column">
      <section className="xj-turn-panel xj-turn-board" ref={canvas} tabIndex={-1}>
        <header><h2><Box aria-hidden="true"/>{t("canvas")}</h2></header>
        <figure>
          <div className="xj-turn-canvas">
            {source && projectId ? <ReferencePreview key={source} source={source} workspaceId={models.workspaceId} projectId={projectId} className="xj-turn-artwork"
              alt={t("imageAlt", { name: asset.name, kind: t(stage) })}/> : stage === "sheet" ? <div className="xj-turn-guide"><img src="/character-turnaround-guide.webp" alt={t("templateAlt")}/>
              <div aria-hidden="true">{basicViews.map(view => <span key={view}>{t(view)}</span>)}</div></div>
              : <div className="xj-turn-unselected-canvas"><Images size={28} aria-hidden="true"/>
                <strong>{t("noArtworkForStage", { kind: t(stage) })}</strong><p>{t("chooseArtworkForStage")}</p></div>}
            {(shown || stage === "sheet") && <span className="xj-turn-legend">{t(!shown ? "template" : showingCandidate ? "candidate" : "adopted")}</span>}
          </div>
          {(shown || stage === "sheet") && <figcaption><strong>{shown ? asset.name : t("guideCaption")}</strong><span>{shown
            ? t(showingCandidate ? "review" : stage === "sheet" ? "sheetVersion" : stage === "expressions" ? "expressionsVersion" : "refVersion")
            : t("templateHint", { name: asset.name })}</span></figcaption>}
        </figure>
        {stage === taskStage && fresh && task && <div className="xj-turn-review">
          {(outputs.length > 1 || current) && <div className="xj-turn-choices">
            {current && <button type="button" aria-pressed={!showingCandidate} onClick={() => setInspection({ task: task.taskId, id: null })}>{t("original")}</button>}
            {outputs.map((id, index) => id !== current?.generatedAssetId && <button type="button" key={id} aria-pressed={candidate === id}
              onClick={() => setInspection({ task: task.taskId, id })}>{outputs.length === 1 ? t("showCandidate") : t("candidateNumber", { number: index + 1 })}</button>)}
          </div>}
          {candidate && showingCandidate && canEdit && <>{oldCandidate && <p>{t("prior")}</p>}
            <button type="button" className="xj-turn-primary" disabled={blocked} onClick={() => adopt(candidate)}><Check size={16}/>
              {t(generation.activeAction === "adoptGenerationOutput" ? "savingImage" : current ? "replaceArtAs" : "adoptArtAs", { kind: t(stage) })}</button></>}
        </div>}
        {stage === "reference" && artwork.reference && !showingCandidate && !asset.jointSpeech && <div className="xj-turn-next">
          <button type="button" className="xj-turn-secondary" onClick={() => selectStage("sheet")}>{t("nextSheet")} <ArrowRight size={15}/></button>
          <button type="button" className="xj-turn-secondary" onClick={() => selectStage("expressions")}>{t("nextExpressions")} <ArrowRight size={15}/></button>
        </div>}
      </section>
      <ReferenceImageActivity {...activity}/>
      {referenceTask && fresh && stage !== "reference" && <button type="button" className="xj-turn-link" onClick={() => selectStage("reference")}>{t("showCandidate")}</button>}
      {task && !referenceTask && !generation.referenceSubmission && <section className="xj-turn-task" aria-live="polite"><Images aria-hidden="true" size={18}/><div>
        <strong>{taskKind}</strong><p>{task.waitingStopped ? t("waitStopped") : task.executionUnconfirmed && working ? t("unknown") : working ? t(task.status === "queued" ? "queued" : task.status === "cancelling" ? "stopping" : "waiting", { kind: taskKind }) :
          task.status !== "succeeded" ? t("failed") : !outputs.length ? t("emptyResult") : adoptedTaskResult ? t("adopted") : t("review")}</p>
        {task.submittedPrompt && <details className="xj-turn-sources"><summary>{t("submittedPrompt")}</summary><p>{task.submittedPrompt}</p></details>}
        {fresh && taskStage && stage !== taskStage && <button type="button" className="xj-turn-link" onClick={() => selectStage(taskStage)}>{t("showCandidate")}</button>}
      </div>{taskLink && <a href={taskLink}>{t("task")} <ArrowRight size={13}/></a>}</section>}
    </div>
    {projectId && <CharacterArtworkLibrary api={api} workspaceId={models.workspaceId} projectId={projectId}
      asset={asset} refreshKey={outputs.join("|")} canEdit={canEdit} disabled={blocked} onAdopt={adopt}
      viewLabel={value => { const match = allViews.find(key => turnaroundViews[key] === value); return match ? t(match) : value; }}/>}
  </div>;
}
