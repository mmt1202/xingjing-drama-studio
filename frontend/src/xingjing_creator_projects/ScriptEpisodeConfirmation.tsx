import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, Copy, SlidersHorizontal } from "lucide-react";
import { ShotRevisionImpact } from "@/xingjing_assets_storyboard/ShotRevisionImpact";
import { createSourcePlanApi } from "@/xingjing_source_planning/api";
import { useOptionalProjectFlow } from "./ProjectFlowShell";
import { CreatorApiError } from "./api";
import { useLibraryRead } from "./script-library-read";
import { bindEpisodeScript, directionFields, seriesDirection } from "./script-production";
import { useStudioText } from "./script-studio-i18n";
import { completeScript, currentVersion, scriptButton, scriptField, scriptPanel, scriptPrimary, useScriptMutation, type ScriptFrameContext, type ScriptPageProps } from "./script-workflow";
import type { DirectorProfile, ScriptDocument } from "./types";

interface Props extends ScriptPageProps {
  frame: ScriptFrameContext; document: ScriptDocument; editing: boolean; workingText: string; showDirection?: boolean;
  onBlocked: (blocked: boolean) => void; onBusy: (busy: boolean) => void;
}

export function ScriptEpisodeConfirmation({ api, projectId, episodeNumber, episodesApi, document, frame, editing, workingText, showDirection, onBlocked, onBusy, onNavigate }: Props) {
  const { t } = useStudioText();
  const flow = useOptionalProjectFlow();
  const episode = flow?.data.episodes.find(item => item.episode === episodeNumber);
  const workspaceId = flow?.data.workspaceId ?? frame.context.workspace.id;
  const recovery = useMemo(() => createSourcePlanApi(workspaceId), [workspaceId]);
  const version = currentVersion(document)!;
  const confirmed = Boolean(document.lockedVersionNumber && document.directorState === "confirmed");
  const frozen = Boolean(document.lockedVersionNumber);
  const currentRef = document.id + "@" + version.number;
  const previousRef = episode?.scriptVersionId;
  const origin = document.recoveryOrigin;
  const oldRef = previousRef && previousRef !== currentRef ? previousRef : origin ? origin.parent_script_id + "@" + origin.base_version : undefined;
  const maySeeImpact = Boolean(episodeNumber && flow?.data.permissions.includes("shot.view") && flow.data.permissions.includes("script.view"));
  const readPrior = useCallback(async (signal: AbortSignal) => {
    const match = maySeeImpact && oldRef?.match(/^(.+)@([1-9]\d*)$/);
    if (!match || !api.getScript) return undefined;
    const earlier = await api.getScript(projectId, match[1], signal);
    const base = earlier.versions.find(v => v.number === Number(match[2]));
    if (!base) throw new Error("VERSION_UNAVAILABLE");
    return base.sourceContent;
  }, [maySeeImpact, oldRef, api, projectId]);
  const prior = useLibraryRead(readPrior);
  const defaults = seriesDirection(flow?.data.project.configuration);
  const existing = document.directorState === "confirmed" || document.directorState === "unconfirmed" ? document.directorProfile : undefined;
  const [choice, setChoice] = useState<"series" | "custom">(() => existing && directionFields.some(key => existing[key] && existing[key] !== defaults[key]) || existing?.productionConstraints.length ? "custom" : "series");
  const [custom, setCustom] = useState<DirectorProfile>(() => ({ ...defaults, ...(existing && Object.fromEntries(directionFields.filter(key => existing[key]).map(key => [key, existing[key]]))), productionConstraints: existing?.productionConstraints ?? [] }));
  const [styleEdited, setStyleEdited] = useState(false);
  const profile = confirmed ? document.directorProfile : choice === "series" ? defaults : custom;
  const [binding, setBinding] = useState<"linked" | "previous">();
  const [copy, setCopy] = useState<string>();
  const [directionOpen, setDirectionOpen] = useState(Boolean(showDirection || (!confirmed && !version.validationErrors.length)));
  const mutation = useScriptMutation();
  const copyKey = useRef<string | undefined>(undefined);
  const busy = Boolean(mutation.pending);
  useEffect(() => { onBlocked(busy || styleEdited); return () => onBlocked(false); }, [busy, onBlocked, styleEdited]);
  useEffect(() => { onBusy(busy); return () => onBusy(false); }, [busy, onBusy]);
  const canLink = (flow?.data.permissions ?? frame.context.permissions).includes("project.manage");
  const historical = Boolean(episode?.scriptId && episode.scriptId !== document.id);
  const oldWorks = binding === "previous" || Boolean(previousRef && previousRef !== currentRef && (episode?.shots || episode?.finalVersionId));
  const linked = !episodeNumber || binding === "linked" || previousRef === currentRef;
  const canConfirm = frame.canManage && !historical && !episode?.sourceChanged && !editing && !busy && !version.validationErrors.length && directionFields.every(key => profile[key]?.trim());
  const confirm = () => {
    if (!canConfirm) return;
    let adopted = document;
    void mutation.run("confirm", async () => {
      if (!adopted.lockedVersionNumber || adopted.directorState !== "confirmed") {
        const result = await api.scriptAction(projectId, "confirmProduction", { profile: { ...profile, productionConstraints: profile.productionConstraints.map(line => line.trim()).filter(Boolean) } }, document.revision, document.id);
        if (!completeScript(result) || result.id !== document.id || result.directorState !== "confirmed" || !result.lockedVersionNumber) throw new Error("INVALID_RESPONSE");
        adopted = result;
        frame.accept(adopted);
        setStyleEdited(false);
      }
      if (episodeNumber && episodesApi && canLink) return bindEpisodeScript(episodesApi, projectId, episodeNumber, adopted);
      return undefined;
    }, result => { setBinding(result); flow?.refresh(); });
  };
  const makeCopy = () => {
    const selection = { revision: document.revision, baseVersion: version.number, sourceVersion: version.number, changes: [], reason: t("newCopy"), episode: episodeNumber };
    const key = copyKey.current ??= crypto.randomUUID();
    let digest: string | undefined;
    void mutation.run("copy", async () => {
      digest ??= (await recovery.previewRecovery(projectId, document.id, selection)).previewDigest;
      return recovery.confirmRecovery(projectId, document.id, { selection, previewDigest: digest }, key);
    }, result => { setCopy(result.scriptId); flow?.refresh(); });
  };
  const go = flow?.go;
  // Navigate after the save guard has released, including when the server replayed an earlier receipt.
  useEffect(() => {
    if (!copy || busy) return;
    const id = window.setTimeout(() => {
      const params = new URLSearchParams({ scriptId: copy });
      if (episodeNumber) params.set("episodeId", String(episodeNumber));
      if (go) go("source?" + params.toString(), episodeNumber);
      else onNavigate?.("source?" + params.toString());
    }, 0);
    return () => clearTimeout(id);
  }, [copy, busy, go, episodeNumber, onNavigate]);
  const next = () => {
    const params = new URLSearchParams({ scriptVersionId: currentRef });
    if (episodeNumber) params.set("episodeId", String(episodeNumber));
    if (go) go("assets?" + params.toString(), episodeNumber); else onNavigate?.("assets?" + params.toString());
  };
  const reason = mutation.error?.reason;
  const message = reason instanceof CreatorApiError && reason.code === "EPISODE_WORKING_SCRIPT_SOURCE_MISMATCH" ? "rangeChanged"
    : reason instanceof CreatorApiError && reason.status === 409 ? "revisionChanged" : "unknown";
  return <section className={scriptPanel + " space-y-4"}>
    <details open={directionOpen} onToggle={event => setDirectionOpen(event.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none items-center gap-2 font-semibold"><SlidersHorizontal size={17}/>{t("style")}<span className="ml-auto text-xs font-normal text-slate-400">{t(choice === "series" ? "series" : "customize")}</span><ChevronDown size={16}/></summary>
      <fieldset disabled={confirmed || !frame.canManage || busy || historical} className="mt-4">
        {!confirmed && <div className="mb-4 flex flex-wrap gap-2">{(["series", "custom"] as const).map(value => <button type="button" key={value} className={scriptButton + (choice === value ? " border-violet-400/60 bg-violet-400/10" : "")} aria-pressed={choice === value} onClick={() => { setChoice(value); setStyleEdited(true); }}>{t(value === "series" ? "series" : "customize")}</button>)}</div>}
        <div className="grid gap-4 md:grid-cols-2">{directionFields.map(key => <div key={key}>{choice === "custom" && !confirmed
          ? <label className="block text-xs text-slate-400">{t(key)}<textarea className={scriptField} rows={2} maxLength={1000} value={custom[key] ?? ""} onChange={event => { setCustom({ ...custom, [key]: event.target.value }); setStyleEdited(true); }}/></label>
          : <><p className="text-xs text-slate-400">{t(key)}</p><p className="mt-1 text-sm">{profile[key]}</p></>}</div>)}</div>
        {choice === "custom" && !confirmed && <label className="mt-4 block text-xs text-slate-400">{t("constraints")}<textarea rows={2} className={scriptField} value={custom.productionConstraints.join("\n")} onChange={event => { setCustom({ ...custom, productionConstraints: event.target.value.split("\n") }); setStyleEdited(true); }}/></label>}
        {confirmed && profile.productionConstraints.length > 0 && <ul className="mt-3 list-inside list-disc text-sm">{profile.productionConstraints.map((line, i) => <li key={i}>{line}</li>)}</ul>}
      </fieldset>
    </details>
    {prior.failed && <p role="alert" className="text-sm text-amber-200">{t("impactReadFailed")} <button className={scriptButton} onClick={prior.retry}>{t("reload")}</button></p>}
    {oldRef && go && <button type="button" className={scriptButton} disabled={busy || styleEdited || editing} onClick={() => {
      const [scriptId, v] = oldRef.split("@");
      go("script-import?" + new URLSearchParams({ library: "document", scriptId, v }).toString(), episodeNumber);
    }}>{t("previousFinal")}</button>}
    {oldRef && prior.data !== undefined && prior.data !== workingText && episodeNumber && go && <ShotRevisionImpact scope={{ workspaceId, projectId, episodeId: String(episodeNumber) }} scriptVersionId={oldRef} before={prior.data} after={workingText} onOpen={go}/>}
    {mutation.error && <div role="alert" className="space-y-2 text-sm text-amber-200"><p>{t(message)}</p><button type="button" className={scriptButton} onClick={() => void mutation.retry()}>{t("retry")}</button> <button type="button" className={scriptButton} onClick={() => { frame.reload(); flow?.refresh(); }}>{t("reload")}</button></div>}
    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-4">
      <div className="max-w-2xl text-sm leading-6 text-slate-400">{confirmed ? t(oldWorks ? "existingShots" : linked ? "copyHelp" : canLink ? "bindingPending" : "cannotBind") : t("confirmHelp")}</div>
      <div className="flex flex-wrap gap-2">
        {frozen && frame.canManage && (!episodeNumber || canLink) && !historical && <button type="button" className={scriptButton} disabled={busy || editing || styleEdited} onClick={makeCopy}><Copy size={15}/>{t("newCopy")}</button>}
        {confirmed && (linked || oldWorks) ? <button type="button" className={scriptPrimary} disabled={busy || editing} onClick={next}>{t("next")}<ArrowRight size={16}/></button>
          : (!confirmed || canLink) && <button type="button" className={scriptPrimary} disabled={!canConfirm} onClick={confirm}><Check size={16}/>{t(confirmed ? "binding" : "confirm")}</button>}
        {styleEdited && <button type="button" className={scriptButton} disabled={busy} onClick={() => { setChoice("series"); setCustom(defaults); setStyleEdited(false); }}>{t("restore")}</button>}
      </div>
    </div>
  </section>;
}
