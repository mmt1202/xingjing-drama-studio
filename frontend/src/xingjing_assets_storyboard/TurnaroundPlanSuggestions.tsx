import { useEffect, useEffectEvent, useRef, useState, type ComponentProps } from "react";
import { Check } from "lucide-react";
import { CreativeAssistant } from "@/xingjing_creative_assistant/CreativeAssistant";
import type { CreativeReference } from "@/xingjing_creative_assistant/api";
import { AssetsStoryboardApiError, captureAssetDraftSettings, createAssetRequestKey } from "./api";
import { AssetDraftReply, receiveDraftEvent, type DraftActivity } from "./AssetDraftReply";
import { AiActionSettings, useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import type { AssetDraftSettings, AssetItem, AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";
import { clearProductionDraft, productionDraftSlot, readProductionDraft, writeProductionDraft, type ProductionDraftScope } from "./draft-state";
import { useTurnaroundTranslation } from "./turnaround-i18n";

type Notes = { customViews: string; direction: string };
type PlanRequest = { key: string; episodeId?: string | null; fields: Notes; views: string[]; referenceIds?: string[]; settings: AssetDraftSettings };
function isPlanRequest(value: unknown): value is PlanRequest {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<PlanRequest>;
  return typeof item.key === "string" && (item.episodeId == null || typeof item.episodeId === "string")
    && typeof item.fields?.customViews === "string" && typeof item.fields.direction === "string"
    && (item.referenceIds === undefined || Array.isArray(item.referenceIds) && item.referenceIds.every(id => typeof id === "string"))
    && Array.isArray(item.views) && item.views.every(view => typeof view === "string") && typeof item.settings?.locale === "string"
    && !!item.settings.aiOptions && typeof item.settings.aiOptions === "object";
}
const fields = ["customViews", "direction"] as const;
const limits: Record<keyof Notes, number> = { customViews: 500, direction: 8000 };

type BoardAssistantProps = ComponentProps<typeof CreativeAssistant>;

function appendNotes(current: string, extra: string) {
  const lines = current.split("\n").map((line) => line.trim()).filter(Boolean);
  const additions = extra.split("\n").map((line) => line.trim()).filter((line) => line && !lines.includes(line));
  return [current.trimEnd(), ...new Set(additions)].filter(Boolean).join("\n");
}

export function TurnaroundPlanSuggestions({ api, scope, draftScope, asset, viewIds, views, notes, disabled, onApply, onReload, assistant }: {
  api: AssetsStoryboardPort; scope: WorkspaceProjectScope; asset: AssetItem; views: string[];
  draftScope: ProductionDraftScope; viewIds: string[];
  notes: Notes; disabled: boolean; onApply: (next: Notes) => void; onReload: () => void;
  assistant: BoardAssistantProps & { briefEditor: NonNullable<BoardAssistantProps["briefEditor"]> };
}) {
  const { t } = useTurnaroundTranslation();
  const projectId = asset.projectId ?? scope.projectId;
  const choice = useActionAiOptions(scope.workspaceId, projectId, "asset_description",
    JSON.stringify([scope.episodeId, asset.id, "draftTurnaroundPlan"]));
  const controller = useRef<AbortController | null>(null);
  const slot = productionDraftSlot(draftScope, "profile-reply", JSON.stringify(["turnaround", asset.id, viewIds]));
  const version = String(asset.version);
  const [saved, setSaved] = useState<PlanRequest | undefined>(() => {
    const pending = readProductionDraft(slot, isPlanRequest);
    return pending?.sourceVersion === version ? pending.value : undefined;
  });
  const recoveredChoice = useActionAiOptions(scope.workspaceId, projectId, "asset_description",
    JSON.stringify([saved?.episodeId, asset.id, "draftTurnaroundPlan"]));
  const [working, setWorking] = useState(false);
  const [activity, setActivity] = useState<DraftActivity>();
  const [proposal, setProposal] = useState<Notes>();
  const [selected, setSelected] = useState<Array<keyof Notes>>([]);
  const [notice, setNotice] = useState<"planFailed" | "planStale" | "planDenied" | "planInProgress" | "planApplied" | "planVisionRequired" | "planReferenceUnavailable" | "AI_DRAFT_OUTPUT_LIMIT" | "AI_DRAFT_TIMEOUT">();
  useEffect(() => () => controller.current?.abort(), []);
  async function suggest(recover = false, direction = notes.direction, files: CreativeReference[] = []) {
    if (disabled || controller.current) return;
    const submitted = recover ? saved : { key: createAssetRequestKey(), episodeId: scope.episodeId ?? null,
      fields: { customViews: notes.customViews, direction }, views: [...views], referenceIds: files.map(file => file.id),
      settings: captureAssetDraftSettings(choice.value) };
    if (!submitted) return;
    if (!recover) { writeProductionDraft(slot, version, submitted); setSaved(submitted); }
    const request = new AbortController();
    controller.current = request;
    const options = submitted.settings.aiOptions;
    setNotice(undefined);
    setProposal(undefined);
    setActivity(current => recover ? { ...current, phase: "recovering", fields: current?.fields ?? {} } : { phase: "requesting", startedAt: Date.now(), fields: {} });
    setWorking(true);
    try {
      const result = await api.assetAction(scope, { action: recover ? "recoverTurnaroundPlan" : "draftTurnaroundPlan", targetId: asset.id, version: asset.version,
        idempotencyKey: submitted.key, draftSettings: submitted.settings, payload: { ownerProjectId: asset.projectId, fields: submitted.fields, views: submitted.views,
          ...(submitted.referenceIds?.length ? { referenceIds: submitted.referenceIds } : {}) },
      }, request.signal, event => {
        if (!request.signal.aborted) {
          if (event.type === "sources" && (!recover || submitted.episodeId !== undefined)) (recover ? recoveredChoice : choice).consume(options);
          setActivity(current => current && receiveDraftEvent(current, event));
        }
      });
      if (request.signal.aborted) return;
      const plan = result.turnaroundPlan;
      if (plan?.assetVersion !== asset.version || !plan.fields.customViews?.trim() || !plan.fields.direction?.trim()) throw new Error("Incomplete turnaround plan");
      if (!recover || submitted.episodeId !== undefined) (recover ? recoveredChoice : choice).consume(options);
      setActivity(current => ({ ...current, phase: "ready", fields: { ...plan.fields }, reply: plan.reply ?? current?.reply,
        source: { usedScript: plan.usedScript, excerpt: plan.excerpt ?? current?.source?.excerpt } }));
      setProposal({ customViews: plan.fields.customViews, direction: plan.fields.direction });
      setSelected([...fields]);
    } catch (error) {
      if (!request.signal.aborted) setActivity(current => current && { ...current, phase: "interrupted" });
      if (!request.signal.aborted) setNotice(error instanceof AssetsStoryboardApiError && (error.code === "AI_DRAFT_OUTPUT_LIMIT" || error.code === "AI_DRAFT_TIMEOUT") ? error.code :
        error instanceof AssetsStoryboardApiError && error.code === "ASSET_PROFILE_VISION_REQUIRED" ? "planVisionRequired" :
        error instanceof AssetsStoryboardApiError && error.code === "ASSET_PROFILE_REFERENCE_UNAVAILABLE" ? "planReferenceUnavailable" :
        error instanceof AssetsStoryboardApiError && ["ASSET_PROFILE_IN_PROGRESS", "NETWORK_ERROR"].includes(error.code) ? "planInProgress" :
        error instanceof AssetsStoryboardApiError && error.status === 409 ? "planStale" :
        error instanceof AssetsStoryboardApiError && error.status === 403 ? "planDenied" : "planFailed");
    } finally {
      if (!request.signal.aborted) { controller.current = null; setWorking(false); }
    }
  }
  const reconnect = useEffectEvent(() => { void suggest(true); });
  useEffect(() => {
    if (!saved || disabled || working || proposal || (notice && notice !== "planInProgress")) return;
    const timer = window.setTimeout(reconnect, notice ? 2000 : 0);
    return () => window.clearTimeout(timer);
  }, [saved, disabled, working, proposal, notice]);
  function dismiss() { setProposal(undefined); setSaved(undefined); setActivity(undefined); clearProductionDraft(slot); }
  const next = { ...notes };
  if (proposal) for (const field of selected) next[field] = appendNotes(notes[field], proposal[field]);
  const overLimit = fields.some((field) => next[field].length > limits[field]);
  return <>
    <CreativeAssistant {...assistant} briefEditor={{ ...assistant.briefEditor,
      primary: <AiActionSettings workspaceId={scope.workspaceId} projectId={projectId} scopeKey={choice.key} kind="asset_description" label={asset.name + " · " + t("planSuggest")}
        value={choice.value} onChange={choice.setValue} disabled={disabled || working}/>,
      primaryLabel: t(working ? "planWorking" : proposal ? "planAgain" : "planSuggest"),
      primaryDisabled: disabled || working,
      onPrimary: (direction, files) => suggest(false, direction, files),
    }}/>
    {(activity || notice || proposal) && <div className="xj-turn-assist">
    {activity && <AssetDraftReply activity={activity} assetName={asset.name} direction={saved?.fields.direction ?? ""} fieldKeys={fields}
      fieldLabel={key => t(key === "customViews" ? "custom" : "planDirection")}/>}
    {notice && <p role="status">{t(notice.startsWith("AI_") ? "xingjingAi:" + notice : notice)} {notice === "planStale" && <button type="button" className="xj-turn-link" onClick={onReload}>{t("load")}</button>}</p>}
    {proposal && <section className="xj-turn-proposal" aria-label={t("planChoose")}>
      <strong>{t("planChoose")}</strong>
      {fields.map((field) => <label key={field}><input type="checkbox" checked={selected.includes(field)} disabled={working}
        onChange={() => setSelected((previous) => previous.includes(field) ? previous.filter((v) => v !== field) : [...previous, field])} />
        <span><b>{t(field === "customViews" ? "custom" : "planDirection")}</b>{proposal[field]}</span></label>)}
      {overLimit && <p role="status">{t("planLength")}</p>}
      <div><button type="button" className="xj-turn-secondary" disabled={working || disabled || !selected.length || overLimit}
        onClick={() => { onApply(next); dismiss(); setNotice("planApplied"); }}><Check size={15} />{t("planAdd")}</button>
        <button type="button" className="xj-turn-link" disabled={working} onClick={() => { dismiss(); setNotice(undefined); }}>{t("planDismiss")}</button></div>
    </section>}
  </div>}</>;
}
