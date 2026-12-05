import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { BookOpen, Check, FilePenLine, Pencil, Save, Sparkles } from "lucide-react";
import { CreativeAssistant, type AssetConversationThread } from "@/xingjing_creative_assistant/CreativeAssistant";
import { useCreativeBrief } from "@/xingjing_creative_assistant/useCreativeBrief";
import type { CreativeContext, CreativeReference } from "@/xingjing_creative_assistant/api";
import { AiActionSettings, useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import { captureAssetDraftSettings, createAssetRequestKey } from "./api";
import { FullTextField, ProfileCardFrame, SuggestedProfileCard, type ProfileCardKind } from "./AssetConversationCards";
import { AssetDraftReply, receiveDraftEvent, type DraftActivity } from "./AssetDraftReply";
import { AssetReferenceGeneration, type AssetReferenceWorkflow } from "./AssetReferenceGeneration";
import { initialAssetBrief, profileDetails, profileLabel, useAssetProfileTranslation } from "./asset-profile-i18n";
import { clearProductionDraft, productionDraftSlot, readProductionDraft, writeProductionDraft, type ProductionDraftScope } from "./draft-state";
import { useAssetEditorTranslation } from "./editor-i18n";
import type { AssetDraftSettings, AssetItem, AssetProfileDraft, AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";
import { button } from "./ui";

export const profileInput = "mt-2 w-full rounded-[10px] border border-[#3A3F4E] bg-[#171922] px-3 py-2 text-[#F5F6FA] focus-visible:outline-2 focus-visible:outline-violet-400";

type Props = {
  asset: AssetItem; scope: WorkspaceProjectScope; api: AssetsStoryboardPort; disabled: boolean;
  draftScope: ProductionDraftScope;
  values: Record<string, string>; onApply: (fields: Record<string, string>) => void;
  picture?: AssetReferenceWorkflow;
  workspace?: {
    active: ProfileCardKind | null; editingPrompt: boolean; openReference: boolean; openRequest: number; edit: (kind: ProfileCardKind, editText?: boolean) => void; close: () => void;
    profileCard: ReactNode; savedBrief: string; saveCard: (changes: Record<string, string>) => Promise<boolean>;
  };
};

interface DraftRequest {
  key: string;
  episodeId?: string | null;
  direction: string;
  referenceIds?: string[];
  fields: Record<string, string>;
  settings: AssetDraftSettings;
}

function validDraftRequest(value: unknown): value is DraftRequest {
  if (!value || typeof value !== "object") return false;
  const request = value as Partial<DraftRequest>;
  return typeof request.key === "string" && request.key.length > 0 && request.key.length <= 128
    && (request.episodeId == null || typeof request.episodeId === "string" && request.episodeId.length <= 128)
    && typeof request.direction === "string" && request.direction.length <= 8000
    && (request.referenceIds === undefined || Array.isArray(request.referenceIds) && request.referenceIds.length <= 6
      && request.referenceIds.every(id => typeof id === "string" && id.length > 0 && id.length <= 128))
    && Boolean(request.fields && typeof request.fields === "object" && !Array.isArray(request.fields)
      && Object.values(request.fields).every((field) => typeof field === "string" && field.length <= 4000))
    && typeof request.settings?.locale === "string" && Boolean(request.settings.aiOptions
      && typeof request.settings.aiOptions === "object" && !Array.isArray(request.settings.aiOptions)
      && Object.values(request.settings.aiOptions).every((option) => typeof option === "string"));
}

export function AssetProfileSuggestions({ asset, scope, draftScope, api, disabled, values, onApply, picture, workspace }: Props) {
  const { t } = useAssetProfileTranslation();
  const { t: editor } = useAssetEditorTranslation();
  const projectId = asset.projectId ?? scope.projectId;
  const choice = useActionAiOptions(scope.workspaceId, projectId, "asset_description",
    JSON.stringify([scope.episodeId, asset.id, "draftAssetProfile"]));
  const slot = productionDraftSlot(draftScope, "profile-reply", asset.id);
  const sourceVersion = JSON.stringify([asset.version, asset.currentVersionId]);
  const [saved, setSaved] = useState<DraftRequest | undefined>(() => {
    const previous = readProductionDraft(slot, validDraftRequest);
    return previous?.sourceVersion === sourceVersion ? previous.value : undefined;
  });
  const recoveredChoice = useActionAiOptions(scope.workspaceId, projectId, "asset_description",
    JSON.stringify([saved?.episodeId, asset.id, "draftAssetProfile"]));
  const creativeScope = projectId ? { workspaceId: scope.workspaceId, projectId } : undefined;
  const briefSlot = `asset:${asset.id}:${picture ? "reference" : "profile"}`;
  const published = workspace?.savedBrief;
  const [direction, setDirection, resetDirection] = useCreativeBrief(creativeScope,
    published ? JSON.stringify([briefSlot, published]) : briefSlot, published || initialAssetBrief(asset, values));
  const [result, setResult] = useState<AssetProfileDraft>();
  const [activity, setActivity] = useState<DraftActivity>();
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<"fail" | "progress" | "stale" | "invalid" | "denied" | "unavailable" | "lostConnection" | "visionRequired" | "attachmentUnavailable" | "AI_DRAFT_OUTPUT_LIMIT" | "AI_DRAFT_TIMEOUT">();
  const [applied, setApplied] = useState(0);
  const [working, setWorking] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const fields = ["name", "description", ...profileDetails[asset.type]];
  const label = (key: string) => key === "name" ? editor(asset.type + "Name")
    : key === "description" ? editor(asset.type + "Brief") : t(profileLabel(asset.type, key));
  const proposed = result && result.assetVersion === asset.version
    ? fields.filter((key) => result.fields[key]?.trim() && result.fields[key] !== values[key]?.trim()) : [];
  const chosen = proposed.filter((key) => selected[key] === values[key]);
  const canRetrieve = Boolean(saved && !result && (!notice || notice === "progress" || notice === "lostConnection"));
  const modelFailure = notice === "AI_DRAFT_OUTPUT_LIMIT" || notice === "AI_DRAFT_TIMEOUT" ? t("xingjingAi:" + notice) : undefined;

  function forget() {
    clearProductionDraft(slot);
    setSaved(undefined);
    setActivity(undefined);
    setResult(undefined);
  }

  async function generate(recoverOnly = false, effectiveDirection = direction, files: CreativeReference[] = []) {
    if (controller.current || disabled) return;
    const submitted = recoverOnly ? saved : {
      key: createAssetRequestKey(), episodeId: scope.episodeId ?? null, direction: effectiveDirection.trim(), fields: { ...values },
      settings: captureAssetDraftSettings(choice.value), referenceIds: files.map(item => item.id),
    };
    if (!submitted) return;
    const request = new AbortController();
    controller.current = request;
    if (!recoverOnly) {
      setDirection(submitted.direction);
      writeProductionDraft(slot, sourceVersion, submitted);
    }
    setSaved(submitted);
    setResult(undefined);
    setActivity(current => recoverOnly ? { ...current, phase: "recovering", fields: current?.fields ?? {} }
      : { phase: "requesting", startedAt: Date.now(), fields: {} });
    setWorking(true);
    setNotice(undefined);
    setApplied(0);
    try {
      const response = await api.assetAction(scope, {
        action: recoverOnly ? "recoverAssetProfile" : "draftAssetProfile", targetId: asset.id, version: asset.version, idempotencyKey: submitted.key,
        draftSettings: submitted.settings,
        payload: { ownerProjectId: asset.projectId, fields: submitted.fields, direction: submitted.direction,
          ...(submitted.referenceIds?.length ? { referenceIds: submitted.referenceIds } : {}) },
      }, request.signal, (event) => {
        if (!request.signal.aborted) {
          if (event.type === (submitted.referenceIds?.length ? "writing" : "sources")) {
            (recoverOnly ? recoveredChoice : choice).consume(submitted.settings.aiOptions);
          }
          setActivity((current) => current && receiveDraftEvent(current, event));
        }
      });
      if (request.signal.aborted) return;
      const draft = response.profileDraft;
      if (!draft?.fields || draft.assetVersion !== asset.version) throw new Error("Missing asset draft");
      if (submitted.episodeId !== undefined) (recoverOnly ? recoveredChoice : choice).consume(submitted.settings.aiOptions);
      setActivity((current) => ({
        ...current, phase: "ready", fields: { ...draft.fields }, reply: draft.reply ?? current?.reply,
        source: { usedScript: draft.usedScript, excerpt: draft.excerpt ?? current?.source?.excerpt },
      }));
      setResult(draft);
      setSelected(Object.fromEntries(fields.filter((key) => !submitted.fields[key]?.trim()).map((key) => [key, submitted.fields[key]])));
    } catch (error) {
      if (request.signal.aborted) return;
      const failure = error && typeof error === "object" ? error : undefined;
      const code = failure && "code" in failure ? failure.code : undefined;
      const status = failure && "status" in failure && typeof failure.status === "number" ? failure.status : undefined;
      const reason = code === "AI_DRAFT_OUTPUT_LIMIT" || code === "AI_DRAFT_TIMEOUT" ? code
        : code === "ASSET_PROFILE_IN_PROGRESS" ? "progress" : code === "ASSET_PROFILE_NOT_RECOVERABLE" || (recoverOnly && code === "UNSUPPORTED_ASSET_ACTION") ? "unavailable"
        : code === "ASSET_PROFILE_VISION_REQUIRED" ? "visionRequired" : code === "ASSET_PROFILE_REFERENCE_UNAVAILABLE" ? "attachmentUnavailable"
        : code === "ASSET_PROFILE_INPUT_INVALID" ? "invalid" : status === 409 ? "stale" : status === 403 || status === 404 ? "denied"
        : code === "NETWORK_ERROR" || !status || (error instanceof Error && error.name === "AbortError") ? "lostConnection" : "fail";
      setNotice(reason);
      if (reason === "progress" || reason === "fail" || reason === "unavailable" || reason === "lostConnection" || reason === "AI_DRAFT_OUTPUT_LIMIT" || reason === "AI_DRAFT_TIMEOUT") {
        setActivity((current) => current && { ...current, phase: reason === "progress" ? "stillRunning" : "interrupted" });
      } else {
        forget();
      }
    } finally {
      if (!request.signal.aborted) { controller.current = null; setWorking(false); }
    }
  }

  const readOriginal = useEffectEvent(() => { void generate(true); });
  useEffect(() => {
    if (disabled || working || !saved || result || (notice && notice !== "progress" && notice !== "lostConnection")) return;
    const timer = window.setTimeout(readOriginal, notice === "lostConnection" ? 4000 : notice === "progress" ? 900 : 0);
    return () => window.clearTimeout(timer);
  }, [disabled, working, saved, result, notice]);

  function apply() {
    if (!result || disabled || !chosen.length) return;
    onApply(Object.fromEntries(chosen.map((key) => [key, result.fields[key]])));
    setApplied(chosen.length);
    forget();
  }

  const sources = fields.filter(key => values[key]?.trim()).map(key => ({ name: label(key), value: values[key].trim() }));
  const scriptSourceIndex = sources.length;
  if (asset.creativeSource?.scriptExcerpt) sources.push({ name: t("scriptSource"), value: asset.creativeSource.scriptExcerpt });
  if (asset.creativeSource?.projectStyle) sources.push({ name: t("projectStyle"), value: asset.creativeSource.projectStyle });
  const scriptSources = sources.slice(scriptSourceIndex);
  const sourceText = (workspace ? scriptSources : sources).map(item => `${item.name}\n${item.value}`).join("\n\n");
  const title = t(picture ? "visualWorkflow" : "profileWorkflow", { name: values.name.trim() || asset.name });
  const context: CreativeContext = {
    targetId: asset.id, title: `${workspace ? asset.name : title} · ${editor(asset.type + "Title")}`, sourceText,
    medium: asset.type === "voice" ? "audio" : "image",
    cardBrief: { kind: asset.type, preserve: [], linkedInputs: [] },
    ...(workspace && { assetProfile: { revision: asset.version, fields: values, editing: workspace.active ?? undefined } }),
  };
  const primaryLabel = t(working ? (activity?.phase === "recovering" ? "recovering" : "working")
    : canRetrieve ? "retrieve" : result || applied || saved ? "again" : "draftWithBrief");
  const briefEditor = {
    action: "characterReference" as const, value: direction, onChange: (value: string) => {
      setDirection(value);
      workspace?.edit("prompt", false);
    }, onReset: resetDirection, disabled: disabled || working,
    placeholder: editor(asset.type + "Example"), onPrimary: (next: string, files: CreativeReference[]) => generate(canRetrieve, next, files), primaryLabel,
    primary: !workspace && !canRetrieve && <AiActionSettings workspaceId={scope.workspaceId} projectId={projectId} scopeKey={choice.key} kind="asset_description"
      label={asset.name + " · " + t("draftWithBrief")} value={choice.value} onChange={choice.setValue} disabled={disabled || working}/>,
  };
  const assistant = { scopeKey: asset.id, context, versionKey: sourceVersion, briefEditor };

  const draftResult = <>
    {canRetrieve && !working && !activity && <p className="mt-3 text-xs leading-5 text-slate-300">{t("previousReply")}</p>}
    {activity && <AssetDraftReply activity={activity} assetName={saved?.fields.name?.trim() || asset.name}
      direction={saved?.direction ?? ""} sourceDescription={saved?.fields.description} fieldKeys={fields} fieldLabel={label} />}
    {!!result?.referenceNames?.length && <p className="mt-2 text-xs leading-5 text-slate-300">
      {t("draftAttachments", { files: result.referenceNames.join(t("fieldSeparator")) })}
    </p>}
    {saved && notice && <details className="mt-2 text-xs text-slate-400"><summary>{t("replyRecord")}</summary><code>{saved.key}</code></details>}
    {((notice && !(workspace && modelFailure)) || applied > 0) && <div role="status" aria-live="polite">
      {notice && !(workspace && modelFailure) ? <p className="mt-3 text-sm text-amber-200">{modelFailure ?? t(notice)}</p> : null}
      {applied > 0 ? <p className="mt-3 flex items-center gap-2 text-sm text-emerald-200"><Check size={16} aria-hidden="true" />{t("applied", { count: applied })}</p> : null}
    </div>}
    {canRetrieve && !working && (notice === "progress" || notice === "lostConnection") && <button type="button" disabled={disabled}
      className="mt-2 rounded text-sm text-violet-200 underline underline-offset-4 focus-visible:outline-2"
      onClick={() => { forget(); setNotice(undefined); }}>{t("newDraft")}</button>}
    {result ? <fieldset disabled={disabled || working} className="mt-4 min-w-0 border-t border-white/10 pt-3">
      <legend className="sr-only">{t("review")}</legend>
      <h4 className="font-semibold">{t("review")}</h4>
      <p className="mt-1 text-sm leading-6 text-slate-300">{t(proposed.length ? "reviewHint" : "same")}</p>
      {proposed.map((key) => <label key={key} className="mt-2 flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 bg-[#12141b] p-3 text-sm has-checked:border-violet-400/60">
        <input type="checkbox" checked={chosen.includes(key)} className="mt-1 size-4 shrink-0 accent-violet-500"
          onChange={(event) => {
            const next = { ...selected };
            if (event.target.checked) next[key] = values[key]; else delete next[key];
            setSelected(next);
          }} />
        <span className="min-w-0 break-words"><strong className="block text-violet-200">{label(key)}</strong>
          <span className="mt-1 block leading-6 text-slate-100">{result.fields[key]}</span>
          {values[key]?.trim() ? <span className="mt-1 block text-xs leading-5 text-slate-400">{t("current")} · {values[key]}</span> : null}
        </span>
      </label>)}
      <div className="mt-3 flex flex-wrap gap-2">
        {proposed.length ? <button type="button" className={button + " bg-violet-600"} disabled={!chosen.length} onClick={apply}>{t("apply", { count: chosen.length })}</button> : null}
        <button type="button" className={button} onClick={forget}>{t("dismiss")}</button>
      </div>
    </fieldset> : null}
  </>;
  if (workspace && creativeScope) {
    const thread: AssetConversationThread = {
      placeholder: editor(workspace.openReference ? "referenceChat" : picture ? "profileChat" : "textChat", { name: asset.name }),
      settingsLabel: editor("settingsShort"),
      openRequest: workspace.openRequest,
      draftRequest: editor("draftRequest", { name: asset.name }),
      onSend: workspace.close,
      profileChange: card => <SuggestedProfileCard card={card} asset={asset} current={values} disabled={disabled || working} onSave={workspace.saveCard}/>,
      media: <>
        {scriptSources.length > 0 && <details className="xj-asset-media-record"><summary>{editor("seeSources")}</summary>
          <dl>{scriptSources.map(source => <div key={source.name}><dt>{source.name}</dt><dd>{source.value}</dd></div>)}</dl>
        </details>}
        {result && proposed.length > 0 ? <SuggestedProfileCard
          card={{ revision: result.assetVersion, changes: proposed.map(field => ({
            field, before: saved?.fields[field] ?? "", value: result.fields[field],
          })) }} asset={asset} current={values} disabled={disabled || working} onSave={workspace.saveCard}/>
          : activity?.phase === "interrupted" ? <details className="xj-asset-media-record">
            <summary>{editor("previousDraft")}{modelFailure && <span role="status" className="text-amber-200"> · {modelFailure}</span>}</summary>
            {draftResult}
          </details>
          : draftResult}
      </>,
      cards: ({ draft, review, undo }) => <>
        {workspace.active && <div data-active-card tabIndex={-1}>
          {workspace.active === "profile" ? workspace.profileCard :
            <ProfileCardFrame title={editor("productionBrief")} kind="prompt"
              status={editor(direction.trim() && direction.trim() === published ? "savedCards" : "draftCard")}
              edit={!workspace.editingPrompt && <button type="button" className="xj-prompt-edit" onClick={() => workspace.edit("prompt")}><Pencil size={13}/>{editor("editBriefCard")}</button>}
              actions={<>
                <button type="button" className={workspace.openReference ? "xj-lib-btn" : "xj-lib-primary"} disabled={disabled || !direction.trim() || direction.trim() === published}
                  onClick={() => void workspace.saveCard({ productionBrief: direction.trim() })}><Save size={14}/>{editor("saveBriefCard")}</button>
                {picture && <button type="button" className={workspace.openReference ? "xj-lib-primary" : "xj-lib-btn"} disabled={!review || !direction.trim()} onClick={review}>{editor("reviewPicture")}</button>}
                {undo && <button type="button" className="xj-lib-textbtn" onClick={undo.run}>{undo.label}</button>}
                <button type="button" className="xj-lib-textbtn" onClick={workspace.close}>{editor("doneEditing")}</button>
              </>}>
              {workspace.editingPrompt ? <FullTextField label={editor("promptContents")} value={direction} onChange={setDirection} maxLength={8000}
                disabled={disabled} placeholder={briefEditor.placeholder}/>
                : <p className="xj-asset-prompt-text">{direction || briefEditor.placeholder}</p>}
            </ProfileCardFrame>}
        </div>}
        <div className="xj-asset-card-tools">
          {workspace.active !== "profile" && <button type="button" onClick={() => workspace.edit("profile")}><BookOpen size={14}/>{editor("editProfileCard")}</button>}
          {workspace.active !== "prompt" && <button type="button" onClick={() => workspace.edit("prompt")}><FilePenLine size={14}/>{editor("writeBrief")}</button>}
          <button type="button" disabled={!draft} onClick={draft}><Sparkles size={14}/>{editor("writeProfile")}</button>
        </div>
      </>,
    };
    return picture ? <AssetReferenceGeneration {...picture} asset={asset} assistant={{ ...assistant, scope: creativeScope, assetThread: thread }}/>
      : <CreativeAssistant {...assistant} scope={creativeScope} assetThread={thread} topic="character" onClose={() => undefined}/>;
  }

  return <section aria-label={title} className="mt-5 min-w-0 rounded-2xl border border-violet-400/30 bg-violet-400/[0.06] p-4 sm:p-5">
    <h3 className="flex items-center gap-2 font-semibold"><Sparkles aria-hidden="true" size={18} className="text-violet-300" />{title}</h3>
    <details className="my-3 text-sm text-slate-300">
      <summary className="w-fit cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-violet-400">
        {t("briefSources", { sources: sources.map(item => item.name).join(t("fieldSeparator")) })}
      </summary>
      <dl className="mt-2 space-y-2 border-l border-white/15 pl-3">{sources.map(item => <div key={item.name}>
        <dt className="text-xs font-semibold text-violet-200">{item.name}</dt><dd className="mt-0.5 whitespace-pre-wrap break-words leading-6">{item.value}</dd>
      </div>)}</dl>
    </details>
    {creativeScope ? picture ? <AssetReferenceGeneration asset={asset} {...picture} assistant={{ ...assistant, scope: creativeScope }}/>
      : <CreativeAssistant {...assistant} scope={creativeScope} topic="character" onClose={() => undefined}/> : <>
      <label className="block text-sm">{t("direction")}<textarea rows={3} maxLength={8000} value={direction}
        placeholder={briefEditor.placeholder} onChange={event => setDirection(event.target.value)} disabled={working || disabled} className={profileInput}/></label>
      <button type="button" className={button + " mt-2"} disabled={disabled || working} onClick={() => void generate(canRetrieve)}>{primaryLabel}</button>
    </>}
    {draftResult}
  </section>;
}
