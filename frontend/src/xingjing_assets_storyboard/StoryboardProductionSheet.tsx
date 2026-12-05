import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CheckCheck, Clapperboard, Image as ImageIcon, Layers, X } from "lucide-react";
import { ModalShell } from "@/components/ui/ModalShell";
import { Pagination } from "@/components/ui/Pagination";
import { AiActionSettings, useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import { getSessionEpoch } from "@/utils/auth";
import { consumeActionChoice, actionChoiceKey, readActionChoice, type AiSelection } from "@/xingjing_ai/overrides";
import { bindShotGenerationReceipt, CreativeError, getShotGenerationReceipt, getShotVisualChoices, prepareCreativePrompt, type ShotVisualInput } from "@/xingjing_creative_assistant/api";
import { shotModelTarget, useBatchMediaPlan } from "./batch-media-plan";
import { useShotMediaText } from "./shot-media-i18n";
import { clearProductionDraft, readProductionDraft, writeProductionDraft } from "./draft-state";
import type { GenerationService } from "@/xingjing_generation_center/services";
import { AssetsStoryboardApiError } from "./api";
import { useBoardText } from "./board-studio-i18n";
import type { AssetItem, AssetsStoryboardPort, ShotItem, WorkspaceProjectScope } from "./contracts";
import { useShotAssetChoices } from "./ShotDetailsEditor";
import { VisualPreview, type BoardMedium, type ReferenceMode, useBoardOffers } from "./ShotVisuals";
import { readScopeShots, shotInProduction, shotScene, shotWorkStatus } from "./shot-reading";
import { useShotProductionText } from "./shot-production-i18n";
import { useShotReviewTranslation } from "./shot-review-i18n";
import { useDraftProtection } from "./useDraftProtection";
import { StoryboardEpisodePreview, visualForShot } from "./StoryboardEpisodePreview";

type ItemState = "ready" | "existing" | "checkMedia" | "active" | "missing" | "missingRef" | "accepted" | "changed" | "blocked" |
  "failed" | "unknown" | "unsubmitted" | "credits" | "queueFull" | "permission";
const retryable = new Set<ItemState>(["failed", "changed", "credits", "queueFull"]);

function readiness(shot: ShotItem, kind: BoardMedium, mode: ReferenceMode, assets?: ReadonlyMap<string, AssetItem>): ItemState {
  if (shotInProduction(shot)) return "active";
  const work = shotWorkStatus(shot);
  if (work === "unknown") return work;
  if (shot.generatedCandidates?.some(c => c.mediaType === kind) || shot.candidates.some(c => c.mediaType === kind) ||
    (shot.generationStatus === "succeeded" && shot.generationMediaType === kind && !!shot.generationOutputCount)) return "existing";
  if (work === "unsubmitted") return work;
  if (shot.generationHistoryUnavailable || shot.candidates.some(c => !c.mediaType) || (shot.generationTaskId && !shot.generationMediaType &&
    shot.generationStatus !== "failed" && shot.generationStatus !== "cancelled")) return "checkMedia";
  if (!shot.prompt?.trim()) return "missing";
  if (mode === "visual") {
    const refs = shot.assetReferences.filter(ref => ref.type !== "voice");
    if (!refs.length || refs.some(ref => !assets?.get(ref.id)?.versions.some(v => v.id === ref.versionId && v.generatedAssetId))) return "missingRef";
  }
  return "ready";
}

function failure(cause: unknown, hasCommand: boolean): ItemState {
  if (!(cause instanceof AssetsStoryboardApiError || cause instanceof CreativeError) || cause.status == null || !cause.status)
    return hasCommand ? "unknown" : "failed";
  if (["SHOT_GENERATION_SUBMISSION_PENDING", "GENERATION_SUBMISSION_VERIFICATION_REQUIRED"].includes(cause.code)) return "unknown";
  if (cause.status === 403) return "permission";
  if (["VERSION_CONFLICT", "SHOT_VISUAL_INPUTS_CHANGED", "GENERATION_QUOTE_CHANGED"].includes(cause.code)) return "changed";
  if (cause.code === "GENERATION_WORKSPACE_CONCURRENCY_LIMIT") return "queueFull";
  if (cause.code.startsWith("GENERATION_INPUT_")) return "missingRef";
  if (["GENERATION_INSUFFICIENT_CREDITS", "GENERATION_BILLING_ACCOUNT_MISSING"].includes(cause.code)) return "credits";
  return cause.status >= 500 && hasCommand ? "unknown" : "failed";
}

function quoteKey(offer?: GenerationService) {
  return offer?.available && offer.currency && Number.isSafeInteger(offer.estimatedMinor) ?
    JSON.stringify([offer.capability, offer.modelId ?? offer.model, offer.currency, offer.estimatedMinor, offer.successfulOutputMinor, offer.acceptsReferences]) : undefined;
}

function ItemSettings({ shot, scope, kind, disabled }: { shot: ShotItem; scope: WorkspaceProjectScope; kind: BoardMedium; disabled: boolean }) {
  const choice = useActionAiOptions(scope.workspaceId, scope.projectId, kind, shotModelTarget(shot, scope));
  return <AiActionSettings workspaceId={scope.workspaceId} projectId={scope.projectId} kind={kind} scopeKey={choice.key}
    label={shot.shotNo} value={choice.value} onChange={choice.setValue} disabled={disabled}/>;
}

type BatchSubmission = { key: string; version: number; options: AiSelection; payload: Record<string, unknown> };
function savedSubmission(value: unknown): value is BatchSubmission {
  return !!value && typeof value === "object" && "key" in value && typeof value.key === "string"
    && "version" in value && typeof value.version === "number" && "payload" in value && !!value.payload && "options" in value;
}

export function StoryboardProductionSheet({ api, scope, boardId, focusId, initialBatch, initialPreviewShotId, canGenerate,
  onClose, onOpen, onOpenFromPreview }: {
  api: AssetsStoryboardPort; scope: WorkspaceProjectScope; boardId: string; focusId: string; initialBatch: boolean;
  canGenerate: boolean; onClose: (submissions: boolean) => void; onOpen: (id: string) => void;
  initialPreviewShotId?: string; onOpenFromPreview?: (id: string) => void;
}) {
  const { t, i18n } = useShotProductionText();
  const { t: board } = useBoardText();
  const { t: review } = useShotReviewTranslation();
  const { t: media } = useShotMediaText();
  const titleId = useId();
  const { workspaceId, projectId, episodeId } = scope;
  const scopeKey = JSON.stringify([workspaceId, projectId, episodeId, boardId]);
  const [batch, setBatch] = useState(initialBatch);
  const [preview, setPreview] = useState<{ initialShotId?: string } | null>(() =>
    !initialBatch && initialPreviewShotId ? { initialShotId: initialPreviewShotId } : null);
  const [kind, setKind] = useState<BoardMedium>("image");
  const offers = useBoardOffers(api, scope, JSON.stringify([episodeId, boardId, "batchShotMedia"]), batch);
  const mediaChoice = offers.choices[kind];
  const [reference, setReference] = useState<ReferenceMode>("description");
  const [selected, setSelected] = useState(() => new Set(initialBatch ? [focusId] : []));
  const [offset, setOffset] = useState(0);
  const [size, setSize] = useState(12);
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{ scopeKey: string; revision: number; shots?: ShotItem[] }>();
  const [results, setResults] = useState<Record<string, ItemState>>({});
  const [submitted, setSubmitted] = useState<Record<string, string>>({});
  const [alert, setAlert] = useState("");
  const [itemSettings, setItemSettings] = useState<string>();
  const [progress, setProgress] = useState<{ completed: number; total: number }>();
  const operation = useRef<AbortController | null>(null);
  const touched = useRef(false);
  const busy = !!progress;
  useDraftProtection(busy);
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    readScopeShots(api, { workspaceId, projectId, episodeId }, boardId, controller.signal)
      .then(shots => { if (!controller.signal.aborted) setLoaded({ scopeKey, revision, shots }); })
      .catch(() => { if (!controller.signal.aborted) setLoaded({ scopeKey, revision }); });
    return () => controller.abort();
  }, [api, boardId, workspaceId, projectId, episodeId, scopeKey, revision]);
  const current = loaded?.scopeKey === scopeKey && loaded.revision === revision ? loaded : undefined;
  const shots = current?.shots;
  const service = offers.forKind(kind);
  const offer = service && service !== "error" ? service : undefined;
  const mode = reference;
  const choices = useShotAssetChoices(api, scope, batch && mode === "visual");
  const assets = useMemo(() => new Map(choices?.assets?.map(a => [a.id, a])), [choices]);
  const chosen = shots?.filter(shot => selected.has(shot.id)) ?? [];
  const plan = useBatchMediaPlan(api, scope, batch ? chosen : [], kind, mediaChoice.value, offer, revision);
  const states = new Map(shots?.map(shot => {
    const state = readiness(shot, kind, mode, assets);
    const local = plan.offer(shot.id);
    return [shot.id, state === "ready" && selected.has(shot.id) && (!quoteKey(local) || mode === "visual" && !local?.acceptsReferences) ? "blocked" : state];
  }));
  const slot = (id: string) => ({ epoch: getSessionEpoch(), key: JSON.stringify(["shot-batch-receipt", getSessionEpoch(), scopeKey, kind, id]) });
  function previousResult(shot: ShotItem) {
    if (readProductionDraft(slot(shot.id), savedSubmission)) return "unknown";
    if (shot.generationMediaType === kind && ["failed", "cancelled", "timeout", "timed_out"].includes(shot.generationStatus ?? "") &&
      (!results[shot.id] || (submitted[shot.id] && submitted[shot.id] === shot.generationTaskId))) return "failed";
    return results[shot.id];
  }
  const candidates = chosen.filter(shot => states.get(shot.id) === "ready" && !previousResult(shot));
  const failed = chosen.filter(shot => states.get(shot.id) === "ready" && retryable.has(previousResult(shot)));
  const targets = [...candidates, ...failed];
  const reuse = chosen.filter(shot => states.get(shot.id) === "existing").length;
  const missing = chosen.filter(shot => ["missing", "missingRef"].includes(stateFor(shot))).length;
  const inProgress = chosen.filter(shot => ["active", "accepted"].includes(stateFor(shot))).length;
  const money = (amount: number, currency: string) => new Intl.NumberFormat(i18n.resolvedLanguage, { style: "currency", currency }).format(amount / 100);
  const totals = new Map<string, { hold: number; charge: number | null }>();
  for (const shot of targets) {
    const item = plan.offer(shot.id);
    if (item?.currency && item.estimatedMinor != null) {
      const prior = totals.get(item.currency) ?? { hold: 0, charge: 0 };
      totals.set(item.currency, { hold: prior.hold + item.estimatedMinor, charge: prior.charge != null && item.successfulOutputMinor != null ? prior.charge + item.successfulOutputMinor : null });
    }
  }
  function refresh() {
    if (operation.current) return;
    setRevision(v => v + 1); setAlert(""); offers.refresh();
  }
  function changeOptions(nextKind: BoardMedium, nextMode: ReferenceMode) {
    setKind(nextKind); setReference(nextMode); setResults({}); setSubmitted({}); setAlert("");
  }
  async function submit(batchTargets = targets) {
    if (operation.current || !canGenerate || !batchTargets.length || !api.getGenerationServices || !projectId) return;
    const commonOptions = mediaChoice.value;
    let accepted = 0;
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    setProgress({ completed: 0, total: batchTargets.length }); setAlert("");
    try {
      const capability = kind === "image" ? "image_generation" : "video_generation";
      for (const [index, planned] of batchTargets.entries()) {
        if (signal.aborted) return;
        let outcome: ItemState = "failed";
        try {
          const options = plan.options(planned.id);
          const expected = plan.offer(planned.id);
          const pending = readProductionDraft(slot(planned.id), savedSubmission)?.value;
          const replay = async (command: BatchSubmission) => api.shotAction(scope, { action: "generateShotMedia",
            idempotencyKey: command.key, targetId: planned.id, version: command.version, aiOptions: command.options, payload: command.payload }, signal);
          if (pending) {
            const prior = await getShotGenerationReceipt({ workspaceId, projectId }, boardId, planned.id, pending.key, signal);
            const taskId = prior.taskId ?? (await replay(pending)).task?.taskId;
            if (prior.taskId && prior.pendingBinding) await bindShotGenerationReceipt({ workspaceId, projectId }, boardId, planned.id, prior.taskId);
            outcome = taskId ? "accepted" : "unknown";
            if (taskId) {
              touched.current = true;
              clearProductionDraft(slot(planned.id));
              setSubmitted(items => ({ ...items, [planned.id]: taskId }));
            }
          } else {
          if (!expected?.currency || expected.estimatedMinor == null) throw new AssetsStoryboardApiError(409, "GENERATION_QUOTE_CHANGED", "");
          const fresh = await api.getGenerationServices(scope, [capability], signal, kind, options.model);
          if (quoteKey(fresh.find(item => item.capability === capability)) !== quoteKey(expected)) {
            throw new AssetsStoryboardApiError(409, "GENERATION_QUOTE_CHANGED", "");
          }
          const current = await api.listShots(scope, { storyboardId: boardId, search: planned.id, pageSize: 100 }, signal);
          const shot = current.items.find(s => s.id === planned.id && s.storyboardId === boardId);
          if (!shot || shot.prompt !== planned.prompt || shot.negativePrompt !== planned.negativePrompt ||
            shot.durationMs !== planned.durationMs || shot.promptTemplateId !== planned.promptTemplateId || JSON.stringify(shot.productionDirections) !== JSON.stringify(planned.productionDirections) ||
            JSON.stringify(shot.assetReferences) !== JSON.stringify(planned.assetReferences)) outcome = "changed";
          else {
            outcome = readiness(shot, kind, mode, assets);
            if (outcome === "ready") {
              signal.throwIfAborted();
              let visualInputs: ShotVisualInput[] | undefined;
              if (mode === "visual") {
                const rows = await getShotVisualChoices({ workspaceId, projectId }, boardId, shot.id, shot.version, undefined, signal);
                visualInputs = rows.flatMap(row => row.selection ?? []);
                if (!visualInputs.length || rows.some(row => row.reason !== "voice" && !row.selection)) throw new AssetsStoryboardApiError(422, "GENERATION_INPUT_REQUIRED", "");
              }
              const settings = { mediaType: kind, referenceMode: mode, storyboardId: boardId, visualInputs };
              const preview = await prepareCreativePrompt({ workspaceId, projectId }, "shots", shot.id, shot.version, "generateShotMedia", settings, options, signal);
              if (!preview.previewToken || preview.aspectRatioConflict) throw new AssetsStoryboardApiError(409, "VERSION_CONFLICT", "");
              const command: BatchSubmission = { key: crypto.randomUUID(), version: shot.version, options, payload: {
                ...settings, approvedPrompt: preview.prompt, previewToken: preview.previewToken, outputAspectRatio: preview.outputAspectRatio,
                expectedQuote: { currency: expected.currency, estimatedMinor: expected.estimatedMinor, successfulOutputMinor: expected.successfulOutputMinor ?? null },
              } };
              writeProductionDraft(slot(shot.id), String(shot.version), command);
              touched.current = true;
              const optionKey = actionChoiceKey(getSessionEpoch(), workspaceId, projectId, kind, shotModelTarget(shot, scope));
              const once = readActionChoice(optionKey);
              const receipt = await replay(command);
              outcome = receipt.task?.taskId ? "accepted" : "unknown";
              if (!signal.aborted && receipt.task?.taskId) {
                clearProductionDraft(slot(shot.id)); consumeActionChoice(optionKey, once);
                accepted++;
                const taskId = receipt.task.taskId;
                setSubmitted(prior => ({ ...prior, [planned.id]: taskId }));
              }
            }
          }
          }
        } catch (cause) {
          if (cause instanceof AssetsStoryboardApiError && cause.code === "GENERATION_QUOTE_CHANGED") {
            if (!signal.aborted) { setAlert("quoteChange"); offers.refresh(); setRevision(v => v + 1); }
          }
          outcome = failure(cause, !!readProductionDraft(slot(planned.id), savedSubmission));
          if (outcome !== "unknown") clearProductionDraft(slot(planned.id));
        }
        if (signal.aborted) return;
        setResults(prior => ({ ...prior, [planned.id]: outcome }));
        setProgress({ completed: index + 1, total: batchTargets.length });
      }
      if (accepted === batchTargets.length) mediaChoice.consume(commonOptions);
    } catch { if (!signal.aborted) setAlert("loadError"); }
    finally { operation.current = null; if (!signal.aborted) setProgress(undefined); }
  }
  function toggle(id: string, checked: boolean) {
    setSelected(prior => { const next = new Set(prior); if (checked) next.add(id); else next.delete(id); return next; });
  }
  function stateFor(shot: ShotItem) {
    const observed = states.get(shot.id) ?? "ready";
    return observed === "existing" || observed === "active" ? observed : previousResult(shot) ?? observed;
  }
  const pageOffset = shots?.length ? Math.min(offset, Math.floor((shots.length - 1) / size) * size) : 0;
  const scenes = new Map<string, { label: string; rows: ShotItem[] }>();
  for (const shot of shots?.slice(pageOffset, pageOffset + size) ?? []) {
    const scene = shotScene(shot);
    const group = scenes.get(scene.key) ?? { label: scene.label ?? t("scene"), rows: [] };
    group.rows.push(shot); scenes.set(scene.key, group);
  }
  return <ModalShell open labelledBy={titleId} closeOnBackdrop={!busy} closeOnEscape={!busy} onClose={() => { if (!operation.current) onClose(touched.current); }}
    className="xj-shot-sheet" style={{ colorScheme: "dark" }}>
    <header><div><h2 id={titleId}>{t(batch ? "batch" : "overview")}</h2><p>{t(batch ? "batchHint" : "overviewHint")}</p></div>
      <button type="button" className="xj-board-action" disabled={busy} aria-label={t("close")} onClick={() => onClose(touched.current)}><X size={18}/></button></header>
    <div className="xj-shot-sheet-options">
      {!batch && !!shots?.length && <button type="button" className="xj-board-action" aria-expanded={!!preview}
        onClick={() => setPreview(preview ? null : {})}>{t(preview ? "closePreview" : "playEpisode")}</button>}
      {!batch && canGenerate && <button type="button" className="xj-board-primary" onClick={() => { setBatch(true); setPreview(null); }}><Layers size={15}/>{t("batch")}</button>}
      {batch && <><label>{board("outputKind")} <select disabled={busy} value={kind} onChange={e => changeOptions(e.target.value as BoardMedium, "description")}>
        <option value="image">{board("image")}</option><option value="video">{board("video")}</option></select></label>
        <AiActionSettings workspaceId={workspaceId} projectId={projectId} kind={kind} scopeKey={mediaChoice.key}
          label={[/^\d+$/.test(episodeId ?? "") && review("episode", { n: episodeId }), t("batch"), board(kind)].filter(Boolean).join(" · ")}
          value={mediaChoice.value} onChange={mediaChoice.setValue} disabled={busy || !canGenerate}/>
        {(offer?.acceptsReferences || mode === "visual") && <label>{board("input")} <select disabled={busy} value={mode} onChange={e => changeOptions(kind, e.target.value as ReferenceMode)}>
          <option value="description">{board("textOnly")}</option><option value="visual">{board("withRefs")}</option></select></label>}
        {!!shots?.some(shot => shot.assetReferences.some(ref => ref.type === "character")) && <label>{media("filterCharacter")} <select value="" disabled={busy} onChange={event => {
          const id = event.target.value; if (id) setSelected(prior => new Set([...prior, ...shots.filter(shot => shot.assetReferences.some(ref => ref.type === "character" && ref.id === id)).map(shot => shot.id)]));
        }}><option value="">—</option>{[...new Map(shots.flatMap(shot => shot.assetReferences.filter(ref => ref.type === "character").map(ref => [ref.id, ref.name] as const)))].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>}
        <button className="xj-board-link" disabled={!shots?.length || busy} type="button" onClick={() => setSelected(new Set(shots?.map(s => s.id)))}>{t("all")}</button>
        <button className="xj-board-link" disabled={!selected.size || busy} type="button" onClick={() => setSelected(new Set())}>{t("clear")}</button></>}
      <button type="button" className="xj-board-link" disabled={busy} onClick={refresh}>{t("refresh")}</button>
    </div>
    <div className="xj-shot-sheet-body">
      {preview && !!shots?.length && <StoryboardEpisodePreview scope={scope} shots={shots} initialShotId={preview.initialShotId}
        canGenerate={canGenerate} onOpenShot={onOpenFromPreview ?? onOpen}/>}
      {!shots && <p role="status">{t(current ? "loadError" : "loading")}</p>}
      {[...scenes].map(([key, scene]) => <section key={key}><div className="xj-shot-scene-title"><h3>{scene.label}</h3>
        {batch && !!key && <button type="button" className="xj-board-link" disabled={busy} onClick={() =>
          setSelected(prior => new Set([...prior, ...(shots ?? []).filter(s => shotScene(s).key === key).map(s => s.id)]))}>{t("selectScene")}</button>}</div>
        <div className="xj-shot-contact">{scene.rows.map(shot => {
          const src = visualForShot(shot);
          return <article key={shot.id}><div className="xj-shot-thumbnail">{src ? <VisualPreview scope={scope} source={src} label={shot.shotNo} compact/> :
            <span><ImageIcon size={18}/>{board("first")}</span>}</div><div className="xj-shot-card-heading">
            {batch && <input type="checkbox" aria-label={t("select", { no: shot.shotNo })} disabled={busy} checked={selected.has(shot.id)} onChange={e => toggle(shot.id, e.target.checked)}/>}
            <button type="button" className="xj-board-link" disabled={busy} onClick={() => onOpen(shot.id)}><Clapperboard size={14}/>{shot.shotNo}</button>
            <span>{new Intl.NumberFormat(i18n.resolvedLanguage, { style: "unit", unit: "second" }).format(shot.durationMs / 1000)}</span></div>
            <p>{shot.prompt || t("missing")}</p><small>{t(stateFor(shot))}</small>
            {batch && selected.has(shot.id) && (() => {
              const offer = plan.offer(shot.id);
              return <div className="xj-shot-item-offer">{offer?.available && offer.currency && offer.estimatedMinor != null && <small>
                {[offer.model, t("hold", { amount: money(offer.estimatedMinor, offer.currency) }), offer.successfulOutputMinor != null && t("charge", { amount: money(offer.successfulOutputMinor, offer.currency) })].filter(Boolean).join(" · ")}</small>}
                <button type="button" disabled={busy || !canGenerate} className="xj-board-link" aria-expanded={itemSettings === shot.id}
                  onClick={() => setItemSettings(itemSettings === shot.id ? undefined : shot.id)}>{media("actualModel")}</button>
                {itemSettings === shot.id && <ItemSettings scope={scope} shot={shot} kind={kind} disabled={busy || !canGenerate}/>}
                {readProductionDraft(slot(shot.id), savedSubmission) && <button type="button" disabled={busy || !canGenerate}
                  className="xj-board-link" onClick={() => void submit([shot])}>{media("originalRequest")}</button>}
              </div>;
            })()}</article>;
        })}</div></section>)}
      {!!shots?.length && <div className="xj-shot-sheet-options"><label>{t("perPage")} <select value={size} disabled={busy} onChange={e => {
        const next = Number(e.target.value); setSize(next); setOffset(Math.floor(pageOffset / next) * next);
      }}>{[12, 24, 48].map(n => <option key={n}>{n}</option>)}</select></label>
        <Pagination unit="shots" offset={pageOffset} total={shots.length} pageSize={size} onOffsetChange={setOffset} disabled={busy}/></div>}
    </div>
    {batch && <footer><div aria-live="polite"><strong>{t("totals", { selected: chosen.length, new: targets.length, reuse, missing, inProgress,
      review: chosen.length - targets.length - reuse - missing - inProgress })}</strong>
      {!!targets.length && <small>{media("count", { count: targets.length })}</small>}
      {totals.size ? [...totals].map(([currency, total]) => <p key={currency}>{t("hold", { amount: money(total.hold, currency) })}{total.charge != null &&
        " · " + t("charge", { amount: money(total.charge, currency) })}</p>) : chosen.length > 0 && !reuse && !inProgress && <p>{t("blocked")}</p>}
      {alert && <p role="alert">{t(alert)}</p>}{busy && progress && <p role="status">{t("progress", { done: progress.completed, total: progress.total })}</p>}
    </div>{!!failed.length && !!candidates.length && <button type="button" disabled={busy || !canGenerate} onClick={() => void submit(failed)}>{media("retryFailed", { count: failed.length })}</button>}
      <button type="button" className="xj-board-primary" disabled={busy || !canGenerate || !totals.size || !targets.length || !shots || (mode === "visual" && !choices?.assets)}
      onClick={() => void submit()}><CheckCheck size={15}/>{t(candidates.length || !failed.length ? "submit" : "retry", { n: targets.length })}</button></footer>}
  </ModalShell>;
}
