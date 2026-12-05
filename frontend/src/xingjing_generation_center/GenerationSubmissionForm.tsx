import { generationQuote, type GenerationService } from "./services";
import { AiActionSettings, useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import { inheritedSelection, type AiSelection } from "@/xingjing_ai/overrides";
import { useAiTranslation } from "@/xingjing_ai/i18n";
import { useAiSettings } from "@/xingjing_ai/use-ai-settings";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useOptionalProjectFlow, useProjectNavigationBlocker } from "@/xingjing_creator_projects/ProjectFlowShell";
import { GenerationCenterApiError, type GenerationCenterApi } from "./api";
import type { GenerationMediaType, GenerationSubmission, GenerationTask, GenerationWorkspaceScope } from "./contracts";
import { BudgetScopePicker, type BudgetScope } from "@/xingjing_budget/BudgetScopePicker";
import { GenerationInputPicker, type SelectedGenerationInput } from "./GenerationInputPicker";
import { VideoGenerationFields } from "./VideoGenerationFields";
import { useMiniMaxText } from "./minimax-i18n";
import { useHiggsfieldText } from "./higgsfield-i18n";
import { useQueueText } from "./queue-i18n";
import { useSubmissionTranslation } from "./submission-i18n";
import { readSubmissionRecovery, rememberSubmission, submissionRecoveryKey, type SubmissionOperation } from "./submission-recovery";

interface Props {
  config: { capability: string; media: GenerationMediaType; acceptsInput?: boolean };
  scope: GenerationWorkspaceScope; api: GenerationCenterApi; onSubmitted: (task: GenerationTask) => Promise<void>;
}
const field = "mt-2 block w-full rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-slate-100 focus:border-violet-300";
const button = "rounded-lg border border-white/10 px-4 py-2 text-sm disabled:opacity-40";

export function GenerationSubmissionForm({ config, scope, api, onSubmitted }: Props) {
  const { t } = useSubmissionTranslation();
  const { t: miniMaxText } = useMiniMaxText();
  const { t: higgsfieldText } = useHiggsfieldText();
  const { t: modelText } = useAiTranslation();
  const { t: taskText } = useQueueText();
  const canSubmit = useOptionalProjectFlow()?.data.permissions.includes("generation.manage") ?? true;
  const capability = config.capability === "generation" ? "image_generation" : config.capability;
  const choice = useActionAiOptions(scope.workspaceId, scope.projectId, config.media, JSON.stringify(["generation-form", config.capability, scope.episodeId ?? null]));
  const { data: policy } = useAiSettings(scope.workspaceId, scope.projectId);
  const [{ recoveryKey, recovered, legacyKey }] = useState(() => {
    const originalKey = submissionRecoveryKey(scope.workspaceId, scope.projectId, capability, config.media, scope.episodeId);
    const key = capability === "image_generation" ? `${originalKey}:${config.capability}` : originalKey;
    const current = readSubmissionRecovery(key, capability, config.media);
    if (current || key === originalKey) return { recoveryKey: key, recovered: current, legacyKey: undefined };
    const previous = readSubmissionRecovery(originalKey, capability, config.media);
    return { recoveryKey: key, recovered: previous, legacyKey: previous ? originalKey : undefined };
  });
  const [prompt, setPrompt] = useState(recovered?.prompt ?? "");
  const [inputs, setInputs] = useState<readonly SelectedGenerationInput[]>(recovered?.inputs ?? []);
  const [parameters, setParameters] = useState(recovered?.parameters ?? "{}");
  const episodeBudget: BudgetScope | undefined = scope.episodeId ? { kind: "episode", episodeId: scope.episodeId } : undefined;
  const [budgetScope, setBudgetScope] = useState<BudgetScope | undefined>(recovered?.budgetScope ?? episodeBudget);
  const [budgetReady, setBudgetReady] = useState(false);
  const [quote, setQuote] = useState<{ key: string; availability?: GenerationService; errorCode?: string }>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [uncertain, setUncertain] = useState(Boolean(recovered?.operation));
  const [created, setCreated] = useState<string | undefined>(recovered?.created);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [operation, setOperation] = useState<SubmissionOperation | undefined>(recovered?.operation);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const changedBudget = budgetScope && (budgetScope.kind !== "episode" || budgetScope.episodeId !== scope.episodeId);
  const dirty = Boolean(prompt || inputs.length || parameters !== "{}" || (changedBudget && !created));
  const locked = busy || uncertain;
  const selection = locked && operation ? operation.payload.aiOptions ?? inheritedSelection : choice.value;
  const selectedModel = selection.model;
  const defaultModel = policy?.enabled ? policy.tasks[config.media] : undefined;
  const inherited = selectedModel ? undefined : defaultModel;
  const quoteKey = JSON.stringify([selectedModel, inherited?.config.model, inherited?.workspaceVersion, inherited?.projectVersion, refresh]);
  const checking = quote?.key !== quoteKey;
  const availability = !checking ? quote.availability : undefined;
  const quoteError = !checking ? quote.errorCode : undefined;
  useEffect(() => {
    const saved = rememberSubmission(recoveryKey, { prompt, inputs, parameters, budgetScope, operation, created });
    if (saved && legacyKey) {
      try { sessionStorage.removeItem(legacyKey); } catch { /* The original receipt remains available. */ }
    }
  }, [recoveryKey, legacyKey, prompt, inputs, parameters, budgetScope, operation, created]);
  useProjectNavigationBlocker(dirty || locked);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const abort = new AbortController();
    void api.services(scope.projectId, config.media, [capability], abort.signal, selectedModel).then((value) => {
      if (!abort.signal.aborted) {
        const service = value.find(item => item.capability === capability);
        setQuote({ key: quoteKey, availability: service });
        if (service?.videoOptions && !locked) {
          const options = service.videoOptions;
          setParameters(previous => {
            try {
              const parsed: unknown = JSON.parse(previous);
              if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return previous;
              const values = parsed as Record<string, unknown>;
              const duration = typeof values.duration_ms === "number" ? values.duration_ms / 1000 : values.duration_seconds;
              if (typeof duration === "number" && !options.durations.includes(duration)) {
                delete values.duration_ms;
                values.duration_seconds = options.defaultDuration;
              }
              if (typeof values.resolution === "string" && !options.resolutions.includes(values.resolution.toLowerCase())) values.resolution = options.defaultResolution;
              if (typeof values.aspect_ratio === "string" && !options.aspectRatios.includes(values.aspect_ratio)) values.aspect_ratio = options.defaultAspectRatio;
              return JSON.stringify(values);
            } catch { return previous; }
          });
        }
      }
    }).catch((reason: unknown) => {
      if (!abort.signal.aborted) setQuote({ key: quoteKey, errorCode: reason instanceof GenerationCenterApiError ? reason.code : "MODEL_LOOKUP_FAILED" });
    });
    return () => abort.abort();
  }, [api, scope.projectId, config.media, capability, selectedModel, quoteKey, locked]);
  useEffect(() => {
    if (!dirty && !locked) return;
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty, locked]);
  const ready = Boolean(availability?.available);
  const inputReady = !config.acceptsInput || availability?.acceptsReferences === true;
  const insufficient = error instanceof GenerationCenterApiError && error.code === "GENERATION_INSUFFICIENT_CREDITS";
  const roleSupported = capability !== "inpaint";
  const expectedQuote = generationQuote(availability);
  const canStart = canSubmit && ready && !!expectedQuote && roleSupported && inputReady && budgetReady;
  const mediaType = ["video_extend", "video_stabilize", "video_upscale"].includes(capability) ? "video"
    : ["image_to_video", "first_last_video", "image_edit", "image_upscale", "reference_fusion", "inpaint"].includes(capability) || (capability === "video_generation" && availability?.videoOptions) ? "image" : undefined;

  function reset(keepBudget = false) {
    setPrompt(""); setInputs([]); setParameters("{}"); setDiscard(false); setOperation(undefined);
    if (!keepBudget) {
      setBudgetScope(episodeBudget);
      choice.setValue(inheritedSelection);
    }
  }
  function changed() { setOperation(undefined); setError(undefined); setCreated(undefined); setRefreshFailed(false); }
  function changeModel(next: AiSelection) {
    if (config.media === "video" && (next.model ?? defaultModel?.config.model) !== (choice.value.model ?? defaultModel?.config.model)) {
      try {
        const values = JSON.parse(parameters) as Record<string, unknown>;
        for (const key of ["duration_ms", "duration_seconds", "resolution", "aspect_ratio", "generate_audio"]) delete values[key];
        setParameters(JSON.stringify(values));
      } catch { /* Keep invalid draft parameters available for recovery. */ }
    }
    changed();
    choice.setValue(next);
  }
  function failureText() {
    if (uncertain) return t("uncertain");
    if (insufficient) return t(availability?.canManageBilling ? "insufficient" : "askOwner");
    if (!(error instanceof GenerationCenterApiError)) return error instanceof Error ? error.message : t("failed");
    if (error.code === "GENERATION_QUOTE_CHANGED") return t("quoteChanged");
    if (error.code.startsWith("AI_")) return modelText(error.code, { defaultValue: t("taskFailed") });
    if (error.code.startsWith("GENERATION_HIGGSFIELD_")) return higgsfieldText(error.code);
    if (error.code.startsWith("GENERATION_MINIMAX_")) return miniMaxText(error.code);
    if (/^(BUDGET_|PROJECT_BUDGET_|EPISODE_BUDGET_|GENERATION_INPUT_)/.test(error.code) && error.message !== error.code) return error.message;
    return t("taskFailed");
  }
  async function execute(original: SubmissionOperation) {
    if (inFlight.current || !canSubmit) return;
    if (!rememberSubmission(recoveryKey, { prompt, inputs, parameters, budgetScope, operation: original })) {
      setError(new Error(t("recoveryUnavailable"))); return;
    }
    inFlight.current = true; setOperation(original); setBusy(true); setError(undefined);
    try {
      const task = await api.submit(scope.projectId, original.payload, original.key);
      choice.consume(original.payload.aiOptions ?? inheritedSelection);
      if (!mounted.current) return;
      rememberSubmission(recoveryKey, { prompt: "", inputs: [], parameters: "{}", budgetScope, created: task.task_id });
      setCreated(task.task_id); setUncertain(false); reset(true);
      try { await onSubmitted(task); } catch { if (mounted.current) setRefreshFailed(true); }
    } catch (reason) {
      if (mounted.current) {
        setError(reason);
        const unconfirmed = !(reason instanceof GenerationCenterApiError) || (!reason.rejected && (reason.status === null || reason.status >= 500 || reason.status === 408));
        setUncertain(unconfirmed);
        if (!unconfirmed) {
          setOperation(undefined);
          rememberSubmission(recoveryKey, { prompt, inputs, parameters, budgetScope });
          if (reason.rejected) setRefresh((value) => value + 1);
        }
      }
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || !canStart || !expectedQuote) return;
    if (!prompt.trim()) { setError(new Error(t("promptRequired"))); return; }
    if (config.acceptsInput && !inputs.length) { setError(new Error(t("required"))); return; }
    if (capability === "first_last_video" && (inputs.length !== 2 || inputs.some((input) => input.mediaType !== "image"))) { setError(new Error(t("firstLast"))); return; }
    let parsed: Record<string, unknown>;
    try { const value: unknown = JSON.parse(parameters); if (!value || Array.isArray(value) || typeof value !== "object") throw new Error(); parsed = value as Record<string, unknown>; }
    catch { setError(new Error(t("invalidParameters"))); return; }
    const payload: GenerationSubmission = {
      aiOptions: choice.value,
      expectedQuote,
      media_type: config.media, capability, prompt: prompt.trim(), parameters: parsed,
      ...(budgetScope ? { budget_scope: budgetScope.kind === "episode" ? { kind: "episode" as const, episode_id: budgetScope.episodeId } : { kind: "project_shared" as const } } : {}),
      input_asset_ids: inputs.map((item) => item.assetId), input_asset_references: inputs.flatMap((item) => item.reference ? [item.reference] : []),
    };
    void execute({ key: `xj:${scope.projectId}:submit:${crypto.randomUUID()}`, payload });
  }
  return <section className="rounded-xl border border-white/10 bg-[#12141b] p-5" aria-label={t("title")}>
    <h2 className="text-lg font-semibold">{t("title")}</h2><p className="mt-2 text-sm leading-6 text-slate-400">{t("help")}</p>
    {!ready ? <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 p-3">
      <p role="status" className="text-sm text-slate-300">{quoteError?.startsWith("AI_") ? modelText(quoteError, { defaultValue: t("modelError") }) : t(checking ? "checking" : quoteError ? "modelError" : "unavailable")}</p>
      {!checking && <button type="button" className={button} disabled={locked} onClick={() => setRefresh((value) => value + 1)}>{t("recheck")}</button>}
    </div> : null}
    <form onSubmit={submit} className="mt-4 space-y-4">
      <AiActionSettings scopeKey={choice.key} workspaceId={scope.workspaceId} projectId={scope.projectId} kind={config.media}
        label={taskText(capability)} value={selection} onChange={changeModel} disabled={locked || !canSubmit}/>
      {!canSubmit && <p role="status" className="text-sm text-slate-300">{taskText("forbidden")}</p>}
      <label className="block text-sm">{t("prompt")}<textarea rows={4} className={field} maxLength={12000} value={prompt} disabled={locked} onChange={(event) => { setPrompt(event.target.value); changed(); }} /></label>
      {config.media === "video" && availability?.videoOptions ? <VideoGenerationFields options={availability.videoOptions} parameters={parameters} disabled={locked} framed={capability === "image_to_video" || capability === "first_last_video"} onChange={(value) => { setParameters(value); changed(); }} /> : null}
      {config.acceptsInput ? <GenerationInputPicker key={`${scope.workspaceId}:${scope.projectId}:${mediaType ?? "all"}`} api={api} scope={scope} mediaType={mediaType} selected={inputs} disabled={locked} onChange={(value) => { setInputs(value); changed(); }} /> : null}
      {config.acceptsInput && ready && !inputReady ? <p role="status" className="text-xs leading-6 text-amber-200">{t("inputUnavailable")}</p> : null}
      {capability === "first_last_video" ? <p className="text-xs text-slate-400">{t("firstLast")}</p> : null}
      {!roleSupported ? <p role="status" className="text-xs text-amber-200">{t("roleUnsupported")}</p> : null}
      {ready && !expectedQuote && <p role="status" className="text-sm text-amber-200">{t("pricingUnavailable")}</p>}
      {ready && availability?.estimatedMinor != null && availability.currency ? <p className="text-sm text-slate-300">{t("estimate", { currency: availability.currency, amount: (availability.estimatedMinor / 100).toFixed(2) })}</p> : null}
      <BudgetScopePicker projectId={scope.projectId} workspaceId={scope.workspaceId} value={budgetScope} disabled={locked} onReady={setBudgetReady} onChange={(value) => { setBudgetScope(value); changed(); }} />
      {ready && availability?.successfulOutputMinor != null && availability.currency ? <p className="text-xs text-slate-400">{t("fixedCharge", { currency: availability.currency, amount: (availability.successfulOutputMinor / 100).toFixed(2) })}</p> : null}
      {error || uncertain ? <div role="alert" className="rounded-lg border border-amber-400/20 p-3 text-sm text-amber-100">
        <p>{failureText()}</p>
        {insufficient && availability?.canViewBilling ? <a href={`/app/workspaces/${encodeURIComponent(scope.workspaceId)}/billing`} className="mt-2 inline-block underline">{t(availability?.canManageBilling ? "topUpLink" : "balanceLink")}</a> : null}
      </div> : null}
      {uncertain ? <div className="space-y-3"><button type="button" className={button} disabled={busy || !operation || !canSubmit} onClick={() => { if (operation) void execute(operation); }}>{t("retry")}</button><p className="text-xs leading-6 text-slate-400">{t("acknowledgeHelp")}</p><button type="button" className={button} disabled={busy} onClick={() => { setUncertain(false); setError(undefined); setOperation(undefined); }}>{t("acknowledged")}</button></div> : <div className="flex flex-wrap gap-3"><button type="submit" className={button + " bg-violet-500/30"} disabled={busy || !canStart || !prompt.trim() || Boolean(config.acceptsInput && !inputs.length)}>{t(busy ? "submitting" : "submit")}</button>{dirty ? <button type="button" className={button} disabled={busy} onClick={() => setDiscard(true)}>{t("discard")}</button> : null}</div>}
      {discard ? <div className="rounded-lg border border-white/10 p-3"><p className="text-sm">{t("discardConfirm")}</p><div className="mt-3 flex gap-3"><button type="button" className={button} disabled={locked} onClick={() => { reset(); setError(undefined); }}>{t("discardYes")}</button><button type="button" className={button} onClick={() => setDiscard(false)}>{t("keep")}</button></div></div> : null}
      {created ? <p role="status" className="break-all text-sm text-emerald-200">{t("submitted", { id: created })}{refreshFailed ? ` ${t("refreshFailed")}` : ""}</p> : null}
    </form>
  </section>;
}
