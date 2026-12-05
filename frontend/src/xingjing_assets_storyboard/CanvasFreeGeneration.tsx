import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronRight, Paperclip, Sparkles, WandSparkles } from "lucide-react";
import { CreativeAssistant } from "@/xingjing_creative_assistant/CreativeAssistant";
import { useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import { modelsFor, selectionForModel } from "@/xingjing_ai/AiModelFields";
import { useAiTranslation } from "@/xingjing_ai/i18n";
import { choiceTarget, inheritedSelection } from "@/xingjing_ai/overrides";
import { useAiSettings } from "@/xingjing_ai/use-ai-settings";
import { canvasGenerationRequest, CreativeError, type CreativePreview } from "@/xingjing_creative_assistant/api";
import type { GenerationTask } from "@/xingjing_generation_center/contracts";
import { useHiggsfieldText } from "@/xingjing_generation_center/higgsfield-i18n";
import type { GenerationQuote, GenerationService } from "@/xingjing_generation_center/services";
import type { AssetItem, AssetsStoryboardPort } from "./contracts";
import type { CanvasNode, CanvasProductionDraft } from "./creation-canvas-model";
import { canvasInputChoice, useFreeRunReceipt, type FreeRunCommand, type FreeRunDraft, type FreeRunObserver } from "./canvas-run-receipt";
import { writeProductionDraft } from "./draft-state";
import { useBoardOffer } from "./ShotVisuals";
import { useShotMediaText } from "./shot-media-i18n";
import { useBoardText } from "./board-studio-i18n";
import { useShotReviewTranslation } from "./shot-review-i18n";
import { CanvasLibrary, CanvasMedia } from "./CanvasLibrary";
import { ReferenceCutEditor, ReferenceCutTool } from "./ReferenceCutEditor";
import { JimengCardExport } from "./JimengCardExport";
import { CanvasCardBrief, cardWritingBrief, chatSources, type CardInput } from "./CanvasCardBrief";
import { useCanvasText } from "./creation-canvas-i18n";
import type { CanvasChatRun } from "@/xingjing_creative_assistant/api";
import { generatorChatTarget } from "./CanvasChatOutput";
import { canvasSkills, skillReference, type CanvasSkill } from "./canvas-creation-skills";
import "./shot-media.css";

type Review = CreativePreview & { previewToken: string; quote: GenerationQuote; videoOptions?: GenerationService["videoOptions"] };
type Result = { id: string; url: string; kind: "image" | "video" };
const aspectRatios = ["9:16", "16:9", "1:1"] as const;
function issue(cause: unknown) {
  const code = cause instanceof CreativeError ? cause.code : "";
  if (cause instanceof CreativeError && cause.status === 403) return "noPermission";
  if (code.includes("CREDIT") || code.includes("BALANCE")) return "noCredit";
  if (code.includes("INPUT_COUNT")) return "modelInputLimit";
  if (code === "GENERATION_INPUT_ROLES_UNSUPPORTED") return "frameConflict";
  if (code.includes("ASSET") || code.includes("MEDIA_TYPE")) return "authFiles";
  if (code.includes("MODEL") || code.includes("PROVIDER") || code.includes("ROUTE") || code.includes("QUOTE")) return "unconfigured";
  return "reviewFailed";
}

export function CanvasFreeGeneration({ api, scope, node, title, draft, inputs, results, blocked, editable, command, onEdit, onAddReference, onOpenInput, confirmSaved, onUpdate, onOutputs, onReset, referenceTarget, draftForBrief, renderChatRun }: FreeRunObserver & {
  api: AssetsStoryboardPort; node: CanvasNode; title: string; draft: CanvasProductionDraft; inputs: CardInput[]; results: Result[]; blocked?: string;
  editable: boolean; onEdit: (patch: Partial<CanvasNode>) => void; confirmSaved: () => Promise<boolean>; onReset: () => void;
  onAddReference: (asset: AssetItem) => void;
  onOpenInput: (id: string) => void;
  draftForBrief: (text: string) => CanvasProductionDraft;
  renderChatRun?: (run: CanvasChatRun, latest: boolean) => React.ReactNode;
  referenceTarget?: { episodeId?: string; boardId: string };
}) {
  const { t, i18n } = useShotMediaText();
  const canvas = useCanvasText();
  const { t: ai } = useAiTranslation();
  const { t: board } = useBoardText();
  const { t: status } = useShotReviewTranslation();
  const { workspaceId } = scope;
  const projectId = scope.projectId ?? "";
  const media = command?.draft.media ?? draft.media;
  const choice = useActionAiOptions(workspaceId, projectId, media, JSON.stringify(["canvas", node.id, media]));
  const profile = useAiSettings(workspaceId, projectId);
  const resolved = profile.data?.tasks[media];
  const models = modelsFor(media, profile.models);
  const target = choiceTarget(choice.key)!;
  const savingModel = !!profile.savingChoices?.has(JSON.stringify([media, target]));
  const [modelAttempt, setModelAttempt] = useState<string>();
  const [modelError, setModelError] = useState(false);
  const [verified, setVerified] = useState<{ key: string; data?: Review; error?: string }>();
  const [signed, setSigned] = useState<{ context: string; draft: FreeRunDraft; review: Review }>();
  const [notice, setNotice] = useState<string>();
  const [revision, setRevision] = useState(0);
  const busy = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const lock = !!command || submitting || !editable;
  const promptId = useId();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [referenceCutsOpen, setReferenceCutsOpen] = useState(false);
  const [referencesOpen, setReferencesOpen] = useState(false);
  const referenceButton = useRef<HTMLButtonElement>(null);
  const referenceList = useRef<HTMLDivElement>(null);
  const [skill, setSkill] = useState<CanvasSkill>();
  const toolsButton = useRef<HTMLButtonElement>(null);
  const toolsList = useRef<HTMLDivElement>(null);
  const closeTools = () => { setToolsOpen(false); toolsButton.current?.focus({ preventScroll: true }); };
  useEffect(() => {
    const list = referenceList.current;
    if (!referencesOpen || !list) return;
    list.querySelector("input")?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setReferencesOpen(false);
      referenceButton.current?.focus({ preventScroll: true });
    };
    list.addEventListener("keydown", escape);
    return () => list.removeEventListener("keydown", escape);
  }, [referencesOpen]);
  useEffect(() => {
    if (!toolsOpen) return;
    toolsList.current?.querySelector("button")?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!toolsList.current?.contains(target) && !toolsButton.current?.contains(target)) setToolsOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [toolsOpen]);
  const { slot: inputSlot, version: inputVersion, excluded: savedExclusions } = canvasInputChoice(scope, node.id, draft);
  const [inputChoice, setInputChoice] = useState<{ sourceVersion: string; value: string[] }>();
  const excluded = inputChoice?.sourceVersion === inputVersion ? inputChoice.value : savedExclusions;
  const references = draft.references.filter(ref => !excluded.includes(ref.assetId));
  const source = draft.sourceCandidate && !excluded.includes(draft.sourceCandidate.id) ? draft.sourceCandidate : undefined;
  const ratio = command?.draft.aspectRatio ?? node.aspectRatio ?? "9:16";
  const duration = command ? command.draft.duration : node.duration;
  const prompt = command?.draft.prompt ?? draft.prompt;
  const body: FreeRunDraft = command?.draft ?? { media, prompt, references, sourceCandidate: source, aspectRatio: ratio, duration, aiOptions: choice.value };
  const bodyJson = JSON.stringify(body);
  const linkedPrompt = draftForBrief("").prompt;
  const productionKey = JSON.stringify([node.id, media, linkedPrompt, references, source, ratio, duration, choice.value, revision]);
  const key = JSON.stringify([workspaceId, projectId, bodyJson, revision]);
  const ready = editable && !blocked && !savingModel && !modelError && choice.readiness === "ready";
  const active = ready && verified?.key === key ? verified : undefined;
  const preview = active?.data;
  const quote = command?.expectedQuote ?? (signed?.context === productionKey ? signed.review.quote : undefined) ?? preview?.quote;
  const formatMoney = (minor: number) => new Intl.NumberFormat(i18n.resolvedLanguage, { style: "currency", currency: quote!.currency }).format(minor / 100);
  const capability = source?.mediaType === "video" ? "video_extend" : references.some(r => r.role === "lastFrame") ? "first_last_video"
    : source || references.some(r => r.role === "firstFrame") ? "image_to_video" : "video_generation";
  const offer = useBoardOffer(api, scope, media, choice.value.model, revision, media === "video" && !command && ready, capability);
  const videoOptions = preview?.videoOptions ?? (offer && offer !== "error" ? offer.videoOptions : undefined);
  const ratios = aspectRatios.filter(r => !videoOptions?.aspectRatios.length || videoOptions.aspectRatios.includes(r));
  const receipt = useFreeRunReceipt({ scope, command, onUpdate, onOutputs }, revision);
  const detail = receipt?.detail;
  const { t: higgsfieldText } = useHiggsfieldText();

  useEffect(() => {
    if (!projectId || !prompt.trim() || command || !ready) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void canvasGenerationRequest<Review>({ workspaceId, projectId }, "review", { draft: JSON.parse(bodyJson) as FreeRunDraft }, undefined, controller.signal)
        .then(data => { if (!controller.signal.aborted) setVerified({ key, data }); })
        .catch(error => { if (!controller.signal.aborted) setVerified({ key, error: issue(error) }); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [workspaceId, projectId, key, bodyJson, prompt, command, ready]);

  async function changeModel(id: string) {
    if (lock || !resolved || savingModel) return;
    setModelAttempt(id);
    setModelError(false);
    try {
      await profile.saveActionChoice(media, target, selectionForModel(id, resolved, choice.value, models));
      choice.setValue(inheritedSelection);
    } catch { setModelError(true); }
    finally { setModelAttempt(undefined); }
  }
  function toggleInput(id: string) {
    const next = excluded.includes(id) ? excluded.filter(item => item !== id) : [...excluded, id];
    setInputChoice({ sourceVersion: inputVersion, value: next });
    writeProductionDraft(inputSlot, inputVersion, next);
  }

  async function send(confirmed?: { draft: FreeRunDraft; review: Review }) {
    if (busy.current || !editable || !projectId || (!command && (!ready || !confirmed || confirmed.review.aspectRatioConflict))) return false;
    busy.current = true;
    setSubmitting(true);
    setNotice(undefined);
    try {
      if (!command && !await confirmSaved()) { setNotice("saveBeforeRun"); return false; }
      if (!mounted.current) return false;
      const actualModel = confirmed?.review.trace?.settings.model;
      const operation: FreeRunCommand = command ?? {
        key: "canvas-" + crypto.randomUUID(), draft: confirmed!.draft, previewToken: confirmed!.review.previewToken, expectedQuote: confirmed!.review.quote,
        modelLabel: models.find(m => m.id === actualModel || m.model === actualModel)?.label
          ?? (typeof actualModel === "string" ? actualModel : models.find(m => m.id === choice.value.model)?.label ?? resolved?.model?.label),
      };
      onUpdate(operation);
      let task = command ? (await canvasGenerationRequest<{task: GenerationTask | null}>({ workspaceId, projectId }, "receipt", {}, operation.key)).task : null;
      if (!task) task = (await canvasGenerationRequest<{task: GenerationTask}>({ workspaceId, projectId }, "submit", {
        draft: operation.draft, previewToken: operation.previewToken, expectedQuote: operation.expectedQuote,
      }, operation.key)).task;
      onUpdate({ ...operation, taskId: task.task_id });
      choice.consume(operation.draft.aiOptions);
      return { href: `/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/tasks?taskId=${encodeURIComponent(task.task_id)}` };
    } catch (error) {
      if (error instanceof CreativeError && error.status > 0 && error.status < 500) {
        onReset();
        setRevision(v => v + 1);
        setNotice(issue(error));
      } else setNotice("receiptUnknown");
      return false;
    } finally { busy.current = false; setSubmitting(false); }
  }

  const taskId = command?.taskId;
  const terminal = command?.collected || command?.ended || detail?.task.status === "succeeded" && receipt?.notice === "noFile";
  const problem = receipt?.notice ?? (!detail ? notice : undefined) ?? active?.error;
  const modelId = modelAttempt ?? choice.value.model ?? "";
  const defaultLabel = profile.data && !profile.data.enabled ? ai("selectionPaused")
    : canvas("inheritedModel", { model: resolved?.model?.label ?? ai(profile.data ? "unavailable" : "loading") });
  const liveInputs = inputs.filter(input => !input.selector || !excluded.includes(input.selector));
  const generateLabel = results.length ? (media === "image" ? "anotherImage" : "anotherVideo") : (media === "image" ? "makeImage" : "makeVideo");
  if (referenceCutsOpen && !lock && media === "video") {
    return <ReferenceCutEditor key={node.id + ":" + (referenceTarget?.episodeId ?? scope.episodeId ?? "")} api={api}
      scope={{ workspaceId, projectId, episodeId: referenceTarget?.episodeId ?? scope.episodeId }} cardId={node.id}
      preferredBoard={referenceTarget?.boardId} sources={chatSources(liveInputs, canvas).filter(source => source.kind === "video" && source.projectId === projectId)}
      close={() => { setReferenceCutsOpen(false); requestAnimationFrame(() => toolsButton.current?.focus({ preventScroll: true })); }}/>;
  }
  if (skill && !lock) {
    const required = skillReference(skill);
    const seconds = duration ?? videoOptions?.defaultDuration;
    return <CreativeAssistant scope={{ workspaceId, projectId }} topic="shot" scopeKey={JSON.stringify(["canvas", node.id, skill.title])}
      versionKey={JSON.stringify([node.id, media, ratio, seconds])}
      context={{ title: [title, ratio, media === "video" && seconds ? canvas("seconds", { n: seconds }) : undefined].filter(Boolean).join(" · "),
        medium: media, prompt, workingPrompt: node.text, cardBrief: cardWritingBrief(node, liveInputs) }}
      linkedMedia={chatSources(liveInputs, canvas)}
      cardSkill={{ title: canvas(skill.title), starter: canvas(skill.ask), reference: required,
        referenceHint: required ? canvas(required === "image" ? "attachSkillImage" : "attachSkillVideo") : undefined }}
      canApply={proposal => !!(proposal.replacementText || proposal.prompt)}
      onApply={async proposal => {
        const text = proposal.replacementText || proposal.prompt;
        if (!text || text.length > 24000) return false;
        onEdit({ text });
        if (!await confirmSaved()) return false;
        setSkill(undefined);
        requestAnimationFrame(() => toolsButton.current?.focus({ preventScroll: true }));
        return true;
      }}
      onClose={() => { setSkill(undefined); requestAnimationFrame(() => toolsButton.current?.focus({ preventScroll: true })); }}/>;
  }
  return <section className="xj-card-composer" aria-label={canvas(media === "image" ? "imageNode" : "videoNode")}>
    <div className="xj-card-composer-scroll">
      {results.length > 0 && <section className="xj-card-results" aria-label={canvas("cardResults", { n: results.length })}>
        <h4>{canvas("cardResults", { n: results.length })}</h4>
        <div>{results.map((item, index) => <figure key={item.id}>
          <CanvasMedia scope={scope} kind={item.kind} url={item.url} title={canvas("resultNumber", { n: index + 1 })} controls={item.kind === "video"}/>
        </figure>)}</div>
      </section>}
      <div className="xj-card-prompt">
        {!lock && <div className="xj-card-prompt-tools"><div className="xj-card-prompt-actions">
            <button type="button" ref={referenceButton} className="xj-dropdown-trigger" aria-expanded={referencesOpen} aria-controls={promptId + "-references"}
              onClick={() => { setToolsOpen(false); setReferencesOpen(open => !open); }}><Paperclip size={13}/>{canvas("addCardReference")}</button>
            <button type="button" ref={toolsButton} className="xj-dropdown-trigger" aria-expanded={toolsOpen} aria-controls={promptId + "-tools"}
              onClick={() => { setReferencesOpen(false); setToolsOpen(value => !value); }}><WandSparkles size={13}/>{canvas("skills")}</button>
          </div>
        </div>}
        {referencesOpen && <div ref={referenceList} id={promptId + "-references"} role="group" aria-label={canvas("addCardReference")} className="xj-card-reference-picker xj-dropdown-panel">
          <CanvasLibrary scope={scope} api={api} onSelect={asset => {
            onAddReference(asset);
            setReferencesOpen(false);
            referenceButton.current?.focus({ preventScroll: true });
          }}/>
        </div>}
        {toolsOpen && <div ref={toolsList} id={promptId + "-tools"} role="group" aria-label={canvas("skills")} className="xj-card-skills xj-dropdown-panel">
          {media === "video" && <ReferenceCutTool open={() => { setToolsOpen(false); setReferenceCutsOpen(true); }}/>}
          {canvasSkills[media].map(item => <button type="button" className="xj-dropdown-option" key={item.title} onClick={() => { setToolsOpen(false); setSkill(item); }}
            onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeTools(); } }}>
            <item.icon size={16}/><span><strong>{canvas(item.title)}</strong><small>{canvas(item.hint)}</small></span><ChevronRight size={14}/>
          </button>)}
          <JimengCardExport scope={scope} cardId={node.id} title={title} draft={body} inputs={inputs} blocked={blocked} close={closeTools}/>
        </div>}
        {command ? <label>{canvas(media === "image" ? "imageBrief" : "videoBrief")}<textarea value={prompt} readOnly rows={4}/></label> :
          <CreativeAssistant scope={{ workspaceId, projectId }} topic="shot" scopeKey={"canvas:free:" + node.id}
            versionKey={productionKey} onClose={() => undefined}
            context={{ title, medium: media, prompt: draft.prompt, workingPrompt: node.text, cardBrief: cardWritingBrief(node, liveInputs),
              canvasTarget: editable ? generatorChatTarget(node, { ...draft, references, sourceCandidate: source }, !!blocked || savingModel || modelError) : undefined }}
            linkedMedia={chatSources(liveInputs, canvas)} cardHost={{ label: title, placeholder: canvas(media === "video" ? "chatEditVideo" : source ? "chatEditImage" : "chatMakeImage"), renderRun: renderChatRun,
              skills: canvasSkills[media].map(item => ({ id: item.title, title: canvas(item.title), hint: canvas(item.hint),
                instruction: canvas(item.ask), reference: skillReference(item) })) }}
            briefEditor={{ value: node.text, onChange: text => { setNotice(undefined); setSigned(undefined); onEdit({ text }); },
              action: media === "image" ? "shotImage" : "shotVideo", label: canvas(media === "image" ? "imageBrief" : "videoBrief"),
              placeholder: linkedPrompt || canvas(media === "image" ? "imageHint" : "videoHint"), maxLength: 24000,
              disabled: lock, prepareDisabled: !ready, prepareLabel: canvas("prepare") }}
            confirmLabel={canvas(generateLabel)} canGenerate={ready} productionNote={quote ? [
              quote.successfulOutputMinor != null && board("charge", { amount: formatMoney(quote.successfulOutputMinor) }),
              board("hold", { amount: formatMoney(quote.estimatedMinor) }),
            ].filter(Boolean).join(" · ") : undefined}
            onPrepare={async (proposal, _uploads, revised) => {
              const current = draftForBrief(proposal?.prompt ?? "");
              const next: FreeRunDraft = { ...body, prompt: revised?.approvedPrompt ?? current.prompt, aspectRatio: revised?.outputAspectRatio ?? ratio };
              if (!next.prompt.trim()) throw new CreativeError("CREATIVE_INPUT_INVALID", 422);
              const review = preview && JSON.stringify(next) === bodyJson ? preview : await canvasGenerationRequest<Review>(
                { workspaceId, projectId }, "review", { draft: next });
              setSigned({ context: productionKey, draft: next, review });
              return review;
            }}
            onGenerate={approval => signed?.context === productionKey && signed.review.previewToken === approval.previewToken &&
              signed.review.prompt === approval.approvedPrompt ? send(signed) : Promise.resolve(false)}/>}
      </div>
      {!command && <CanvasCardBrief scope={scope} node={node} inputs={inputs} editable={!lock}
        onChange={preserve => onEdit({ preserve })} onOpen={onOpenInput} excluded={excluded} onToggle={toggleInput}/>}
      <div className="xj-card-model-row">
        <label className="xj-card-field"><span>{canvas("cardModel")}{!command && !!choice.value.model && !savingModel &&
          profile.actionChoices?.some(item => item.target === target && item.action === media && item.options.model === choice.value.model) &&
          <small><Check size={11}/>{canvas("savedModel")}</small>}</span>
          {command ? <output>{command.modelLabel || command.draft.aiOptions.model || canvas("submittedModel")}</output>
            : <select value={modelId} aria-label={canvas("cardModel")} disabled={lock || savingModel || choice.readiness !== "ready" || !profile.data?.enabled || !models.length}
              onChange={e => void changeModel(e.target.value)}>
              <option value="">{defaultLabel}</option>
              {modelId && !models.some(m => m.id === modelId) && <option value={modelId} disabled>{ai("unavailable")}</option>}
              {models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>}
        </label>
        <label className="xj-card-field"><span>{t("aspect")}</span>
          <select value={ratio} disabled={lock} onChange={e => onEdit({ aspectRatio: e.target.value as CanvasNode["aspectRatio"] })}>
            {!ratios.some(r => r === ratio) && <option value={ratio} disabled>{ratio}</option>}
            {ratios.map(r => <option key={r}>{r}</option>)}
          </select>
        </label>
      </div>
      {media === "video" && <label className="xj-card-duration"><span>{canvas("cardDuration")}</span>
        <select value={duration ?? ""} disabled={lock || !videoOptions?.durations.length} onChange={e => onEdit({ duration: e.target.value ? Number(e.target.value) : undefined })}>
          <option value="">{canvas("modelDefault")}{videoOptions && " · " + canvas("seconds", { n: videoOptions.defaultDuration })}</option>
          {duration != null && !videoOptions?.durations.includes(duration) && <option disabled value={duration}>{canvas("seconds", { n: duration })}</option>}
          {videoOptions?.durations.map(n => <option key={n} value={n}>{canvas("seconds", { n })}</option>)}
        </select></label>}
      {(!command && (choice.readiness === "error" || profile.error)) && <p role="alert">{t("modelReadFailed")} <button type="button" onClick={() => void choice.reload()}>{board("refresh")}</button></p>}
      {modelError && <p role="alert">{canvas("setModelFailed")} <button type="button" onClick={() => { setModelError(false); void choice.reload(); }}>{board("refresh")}</button></p>}
      {!command && blocked && <p role="alert">{blocked}</p>}
      {problem && <p role="status">{t(problem)} <button type="button" disabled={submitting} onClick={() => { setNotice(undefined); setRevision(v => v + 1); }}>{board("refresh")}</button></p>}
      {taskId && <div role="status"><a className="xj-board-link" href={`/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/tasks?taskId=${encodeURIComponent(taskId)}`}>{t("accepted")}</a>
        {detail?.task.task_id === taskId && <strong> · {status(detail.task.status === "failed" ? "generationFailed" : detail.task.status)}</strong>}</div>}
      {detail?.task.failure?.code.startsWith("GENERATION_HIGGSFIELD_") && <p role="status">{higgsfieldText(detail.task.failure.code)}</p>}
      {detail?.task.status === "succeeded" && detail.generatedAssets.filter(file => detail.task.output_asset_ids.includes(file.asset_id) && !results.some(r => r.id === file.asset_id)).map(file =>
        <CanvasMedia key={file.asset_id} scope={scope} kind={file.media_type} controls={file.media_type === "video"} title={t("canvasGenerate")}
          url={`/api/v1/generation-assets/${encodeURIComponent(file.asset_id)}/content?projectId=${encodeURIComponent(projectId)}`}/>)}
    </div>
    <footer className="xj-card-run-foot">
      <div className="xj-card-price" aria-live="polite">{quote ? <>
        {quote.successfulOutputMinor != null && <strong>{board("charge", { amount: formatMoney(quote.successfulOutputMinor) })}</strong>}
        <span>{board("hold", { amount: formatMoney(quote.estimatedMinor) })}</span>
      </> : !!prompt.trim() && !command && !active && !blocked && !modelError && choice.readiness !== "error" ? t("reviewPending") : null}</div>
      {terminal ? <button type="button" className="xj-card-run" disabled={!editable} onClick={onReset}>{t("newRun")}</button>
        : command && !taskId && <button type="button" className="xj-card-run" disabled={!editable || submitting} onClick={() => void send()}>
          <Sparkles size={15}/>{submitting ? canvas("submitting") : t("originalRequest")}
        </button>}
    </footer>
  </section>;
}

export function CanvasRunStatus({ command, onOpen, ...observer }: FreeRunObserver & {
  command: FreeRunCommand; onOpen: () => void;
}) {
  const { t } = useShotReviewTranslation();
  const { t: media } = useShotMediaText();
  const { t: board } = useBoardText();
  const receipt = useFreeRunReceipt({ ...observer, command: command.ended ? undefined : command });
  const status = receipt?.detail?.task.status ?? command.ended;
  const label = receipt?.notice ? media(receipt.notice) : status ? t(status === "failed" ? "generationFailed" : status)
    : command.taskId ? media("accepted") : media("receiptUnknown");
  return <button type="button" className="xj-canvas-receipt-link" onClick={onOpen}>{board(command.draft.media)} · {label}</button>;
}
