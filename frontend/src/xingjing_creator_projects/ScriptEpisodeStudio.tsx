import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, ChevronRight, Clapperboard, FilePenLine, Pencil, Sparkles } from "lucide-react";
import { AiActionSettings } from "@/xingjing_ai/AiActionSettings";
import { AiScriptCandidates } from "@/xingjing_ai/AiSettings";
import { CreativeAssistant, CreativeTalkButton } from "@/xingjing_creative_assistant/CreativeAssistant";
import { prepareCreativePrompt, type CreativeProposal } from "@/xingjing_creative_assistant/api";
import { useCreativeText } from "@/xingjing_creative_assistant/i18n";
import { createSourcePlanApi } from "@/xingjing_source_planning/api";
import { useOptionalProjectFlow } from "./ProjectFlowShell";
import { ManualScriptFormat } from "./ScriptExperience";
import { ScriptEpisodeConfirmation } from "./ScriptEpisodeConfirmation";
import { useScriptExperienceTranslation } from "./script-experience-i18n";
import { useScriptTranslation } from "./script-i18n";
import { passageRange } from "./script-production";
import { useStudioText } from "./script-studio-i18n";
import { aiCharacterLimit, characterCount, completeScript, currentVersion, generationReceipt, MutationFeedback, ScriptPageFrame, scriptAiTarget, scriptButton, scriptField, scriptPanel, scriptPrimary, useScriptAiAction, useScriptMutation, type ScriptFrameContext, type ScriptPageProps } from "./script-workflow";
import type { ScriptActionResult, ScriptSuggestion } from "./types";

interface Props extends ScriptPageProps { showDirection?: boolean }
export function ScriptEpisodeStudio(props: Props) {
  const [blocked, setBlocked] = useState(false);
  return <ScriptPageFrame {...props} studio page="source" blocked={blocked}>{frame => <WritingDesk key={frame.script!.id} {...props} frame={frame} onBlocked={setBlocked}/>}</ScriptPageFrame>;
}

function WritingDesk({ frame, onBlocked, ...props }: Props & { frame: ScriptFrameContext; onBlocked: (busy: boolean) => void }) {
  const { api, projectId, episodeNumber } = props;
  const { t } = useStudioText(), { t: experience } = useScriptExperienceTranslation(), { t: scriptText } = useScriptTranslation();
  const { t: creative } = useCreativeText();
  const flow = useOptionalProjectFlow();
  const episode = flow?.data.episodes.find(item => item.episode === episodeNumber);
  const script = frame.script!, version = currentVersion(script)!;
  const [draft, setDraft] = useState<{ value: string; revision: number }>();
  const [confirmationBlocked, setConfirmationBlocked] = useState(false);
  const [confirmationBusy, setConfirmationBusy] = useState(false);
  const [paragraphId, setParagraphId] = useState("");
  const [candidate, setCandidate] = useState<ScriptSuggestion>();
  const [candidates, revealCandidates] = useState(0);
  const [openAdvice, setAdvice] = useState(false);
  const [creativeMode, setCreativeMode] = useState<"talk" | "review">();
  const [focusRange, setFocusRange] = useState<{ start: number; end: number }>();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const frozenCopy = useRef<{ signature: string; key: string } | undefined>(undefined);
  const mutation = useScriptMutation();
  const frozen = Boolean(script.lockedVersionNumber);
  const haveScenes = version.scenes.length > 0;
  const busy = Boolean(mutation.pending);
  const editable = frame.canManage && !frozen && !busy && !mutation.uncertain && !confirmationBusy;
  const tooLong = characterCount(version.sourceContent) > aiCharacterLimit(script);
  const dirty = draft !== undefined && draft.value !== version.sourceContent;
  const conflict = draft !== undefined && draft.revision !== script.revision;
  const creativeScope = flow ? { workspaceId: flow.data.workspaceId, projectId } : undefined;
  useEffect(() => { onBlocked(dirty || busy || mutation.uncertain || confirmationBlocked); return () => onBlocked(false); }, [dirty, busy, mutation.uncertain, confirmationBlocked, onBlocked]);
  useEffect(() => {
    if (!focusRange || !textarea.current) return;
    textarea.current.focus();
    textarea.current.setSelectionRange(focusRange.start, focusRange.end);
  }, [focusRange]);
  const lines = version.scenes.flatMap((scene, index) => scene.paragraphs.map(paragraph => ({ scene: index + 1, paragraph })));
  const selected = lines.find(item => item.paragraph.paragraphId === paragraphId) ?? lines[0];
  const workspaceId = frame.context.workspace.id;
  const production = useScriptAiAction(api, workspaceId, projectId, haveScenes ? "rewrite" : "script", scriptAiTarget(script.id, episodeNumber), !frozen);
  const passage = useScriptAiAction(api, workspaceId, projectId, "passage",
    scriptAiTarget(script.id, episodeNumber, JSON.stringify([version.number, selected?.paragraph.paragraphId])), !!selected && openAdvice && !frozen);
  const productionLabel = haveScenes ? scriptText("rewriteAction") : t("adapt");
  const productionSettings = <AiActionSettings {...production.settings} label={productionLabel} disabled={!editable || dirty}/>;
  const edit = (location?: { start: number; end: number }) => {
    if (!editable) return;
    setDraft(value => value ?? { value: version.sourceContent, revision: script.revision });
    if (location) setFocusRange(location);
    mutation.clear();
  };
  const accept = (result: unknown) => {
    if (!completeScript(result) || result.projectId !== projectId || result.id !== script.id) throw new Error(scriptText("invalidResponse"));
    frame.accept(result);
    setDraft(undefined); setCandidate(undefined); setFocusRange(undefined);
  };
  const acceptGeneration = (result: ScriptActionResult, options: typeof production.value) => {
    const receipt = generationReceipt(result, script);
    if (!receipt) throw new Error(scriptText("invalidResponse"));
    production.consume(options);
    accept(receipt.document);
    if (receipt.candidate) {
      revealCandidates(count => count + 1);
      setCreativeMode(undefined);
    }
  };
  const analyze = () => {
    if (!editable || !production.aiReady || dirty || tooLong) return;
    if (creativeScope) { setCreativeMode("review"); return; }
    const options = production.value;
    void mutation.run("analyze", () => api.scriptAction(projectId, "analyze", {}, script.revision, script.id, options), result => acceptGeneration(result, options));
  };
  function scriptInput(proposal: CreativeProposal | null) {
    return { instruction: proposal?.prompt || proposal?.brief || undefined,
      ...(!haveScenes && proposal?.replacementText ? { exactDialogues: [proposal.replacementText] } : {}) };
  }
  function exactPassage(proposal: CreativeProposal) {
    return haveScenes && proposal.action === "replaceDialogue" && !!proposal.originalText && !!proposal.replacementText;
  }
  async function replacePassage(proposal: CreativeProposal) {
    const { originalText, replacementText } = proposal;
    if (!exactPassage(proposal) || !originalText || !replacementText || !creativeScope) return false;
    const exactPassageInput = { originalText, replacementText };
    if (!frozen) {
      accept(await api.scriptAction(projectId, "replacePassage", exactPassageInput, script.revision, script.id));
      return true;
    }
    const selection = { revision: script.revision, baseVersion: version.number, sourceVersion: version.number, changes: [], reason: creative("forkReason"), episode: episodeNumber, exactPassage: exactPassageInput };
    const signature = JSON.stringify(selection);
    if (frozenCopy.current?.signature !== signature) frozenCopy.current = { signature, key: crypto.randomUUID() };
    const recovery = createSourcePlanApi(creativeScope.workspaceId);
    const preview = await recovery.previewRecovery(projectId, script.id, selection);
    const updated = await recovery.confirmRecovery(projectId, script.id, { selection, previewDigest: preview.previewDigest }, frozenCopy.current.key);
    const params = new URLSearchParams({ scriptId: updated.scriptId });
    if (episodeNumber) params.set("episodeId", String(episodeNumber));
    flow?.refresh();
    if (flow) flow.go("source?" + params.toString(), episodeNumber);
    else props.onNavigate?.("source?" + params.toString());
    return true;
  }
  const save = () => {
    if (!draft || !editable || conflict || !dirty || !draft.value.trim()) return;
    void mutation.run("revise", () => api.scriptAction(projectId, "revise", { content: draft.value, changeSummary: scriptText("defaultSummary") }, draft.revision, script.id), accept);
  };
  const suggest = () => {
    if (!selected || !editable || !passage.aiReady || dirty || tooLong || !api.suggestScriptPassage) return;
    const { paragraph } = selected;
    const options = passage.value;
    setCandidate(undefined);
    void mutation.run("suggest", () => api.suggestScriptPassage!(projectId, script.id, script.revision, paragraph.paragraphId, options), result => {
      if (result.revision !== script.revision || result.paragraphId !== paragraph.paragraphId || result.original !== paragraph.text || !result.replacement.trim()) throw new Error(scriptText("invalidResponse"));
      passage.consume(options);
      setCandidate(result);
    });
  };
  const applySuggestion = () => {
    if (!candidate || !selected || candidate.revision !== script.revision || !editable || dirty || !candidate.replacement.trim() || candidate.paragraphId !== selected.paragraph.paragraphId) return;
    const range = passageRange(version, selected.paragraph);
    if (!range) return;
    setDraft({ value: version.sourceContent.slice(0, range.start) + candidate.replacement + version.sourceContent.slice(range.end), revision: script.revision });
    setFocusRange({ start: range.start, end: range.start + candidate.replacement.length });
    setCandidate(undefined); mutation.clear();
  };
  const fix = (issue: typeof version.validationErrors[number]) => {
    const path = issue.path ?? issue.field ?? "";
    const id = version.scriptMappings?.find(item => path.includes(item.targetId));
    const scene = path.match(/^scenes\.(\d+)\./);
    const offset = id?.sourceStart ?? (scene ? version.scenes[Number(scene[1])]?.headingStart : 0);
    const start = Array.from(version.sourceContent).slice(0, offset ?? 0).join("").length;
    edit({ start, end: start });
  };
  const issueText = (issue: typeof version.validationErrors[number]) => {
    const scene = (issue.path ?? issue.field ?? "").match(/^scenes\.(\d+)\./);
    if (issue.code === "SCENE_CONTENT_REQUIRED" && scene) return t("emptyScene", { number: Number(scene[1]) + 1 });
    if (issue.code === "SCENE_HEADING_REQUIRED") return experience("missingScene");
    if (issue.code === "SCRIPT_PREFIX_CONTENT_UNPARSED") return experience("unstructuredText");
    if (issue.code === "PARAGRAPH_TEXT_REQUIRED") return experience("emptyParagraph");
    return issue.message || t("revisionChanged");
  };
  const aiMessage = (action: typeof production) => !action.readinessChecking && !action.aiReady && <p className="mt-3 text-xs leading-6 text-amber-200" role="status">{t("aiUnavailable")} <button type="button" className="underline" onClick={action.recheckReadiness}>{t("reload")}</button></p>;
  return <div className="space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">{episodeNumber && <p className="mb-1 text-xs font-medium text-violet-300">{t("episode", { number: episodeNumber })}</p>}<h2 className="break-words text-xl font-semibold">{episode?.title || script.title}</h2></div>
      <div className="flex flex-wrap items-center gap-3"><span className="rounded-full border border-white/15 px-3 py-1 text-xs text-slate-300">{t(frozen ? "frozen" : "draft", { v: version.number })}</span>
        {creativeScope && frame.canManage && <CreativeTalkButton disabled={busy || dirty} onClick={() => setCreativeMode("talk")}/>}</div>
    </header>
    {episode?.sourceChanged && <div role="alert" className="rounded-xl border border-amber-300/30 p-3 text-sm text-amber-200">{t("rangeChanged")} <button type="button" className="underline" onClick={() => flow?.go("script-import?library=episodes", episodeNumber)}>{t("directory")}</button></div>}
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,0.83fr)_minmax(0,1.17fr)]">
      <section className={scriptPanel + " min-w-0"}><h3 className="flex items-center gap-2 font-semibold"><BookOpen size={18} className="text-violet-300"/>{t("source")}</h3>
        <div role="region" aria-label={t("source")} className="mt-4 max-h-[38rem] overflow-auto whitespace-pre-wrap break-words border-t border-white/10 pt-4 text-sm leading-8 text-slate-300">{script.sourceDocument.content}</div>
      </section>
      <section className={scriptPanel + " min-w-0"} aria-busy={busy}>
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold"><Clapperboard size={18} className="text-violet-300"/>{t("scenes")}</h3>
          {haveScenes && !draft && editable && <button type="button" className={scriptButton} onClick={() => edit()}><Pencil size={14}/>{t("edit")}</button>}</div>
        {draft ? <div className="mt-3"><label className="text-xs text-slate-400">{t("workingTitle")}<textarea ref={textarea} className={scriptField + " min-h-80 leading-7"} disabled={busy || frozen || !frame.canManage} value={draft.value} onChange={e => { setDraft({ ...draft, value: e.target.value }); mutation.clear(); }}/></label>
          <ManualScriptFormat/>{conflict && <p role="alert" className="mt-3 text-sm text-amber-200">{t("revisionChanged")}</p>}
          <div className="mt-4 flex flex-wrap items-center gap-2"><button type="button" className={scriptPrimary} disabled={!editable || !dirty || !draft.value.trim() || conflict} onClick={save}>{t("save")}</button><button type="button" className={scriptButton} disabled={busy} onClick={() => { setDraft(undefined); mutation.clear(); }}>{t("restore")}</button>{dirty && <small>{t("unsaved")}</small>}</div></div>
          : !haveScenes ? <div className="mt-4 rounded-xl border border-dashed border-violet-300/30 bg-violet-300/[.045] p-5">
            <h4 className="font-medium">{t("noScenes")}</h4><p className="my-3 text-sm leading-6 text-slate-400">{t("noScenesHelp")}</p>
            {frame.canManage && !frozen && <><div className="flex flex-wrap items-center gap-2">
              <button type="button" className={scriptPrimary} disabled={!editable || !production.aiReady || tooLong} onClick={analyze}><Sparkles size={16}/>{t(mutation.pending === "analyze" ? "adapting" : "adapt")}</button>
              {productionSettings}
              <button type="button" className="inline-flex min-h-10 items-center text-sm text-violet-200 underline" disabled={!editable} onClick={() => edit({ start: 0, end: 0 })}>{t("manual")}</button></div>
              {production.aiReady && !tooLong && <p className="mt-2 text-xs text-slate-400">{t("draftEstimate")}</p>}
              {tooLong && <p className="mt-3 text-sm text-amber-200">{t("tooLong")}</p>}{aiMessage(production)}</>}</div>
          : <div className="mt-3 max-h-[38rem] space-y-4 overflow-auto border-t border-white/10 pt-3">
            {version.scenes.map((scene, index) => <section key={scene.sceneId}><h4 className="flex flex-wrap gap-x-2 rounded-lg bg-white/[.04] px-3 py-2 text-sm font-semibold"><span className="text-violet-300">{t("scene", { number: index + 1 })}</span>{[scene.heading.location, scene.heading.setting, scene.heading.timeOfDay].filter(Boolean).join(" · ")}</h4>
              <ul className="mt-2 space-y-1">{scene.paragraphs.map(line => <li key={line.paragraphId} className="flex items-start gap-2 rounded-lg px-2 py-1.5">
                <span className="shrink-0 rounded bg-white/5 px-2 py-1 text-xs text-slate-400">{line.speaker || t(line.kind === "dialogue" ? "dialogue" : line.kind === "narration" ? "narration" : "action")}</span>
                <p className="min-w-0 flex-1 whitespace-pre-line break-words text-sm leading-6">{line.text}</p>
              </li>)}</ul></section>)}</div>}
        {mutation.error && <div className="mt-3"><MutationFeedback mutation={mutation} reload={frame.reload}/></div>}
        {mutation.saved === "revise" && <p role="status" className="mt-3 text-xs text-emerald-300">{t("saved")}</p>}
      </section>
    </div>
    <AiScriptCandidates workspaceId={workspaceId} projectId={projectId} scriptId={script.id} canAdopt={editable && !dirty && !confirmationBlocked} reveal={candidates} onAdopt={frame.reload}/>
    {(haveScenes || draft) && <section className={scriptPanel}><h3 className="flex items-center gap-2 font-semibold"><Check size={17} className={version.validationErrors.length ? "text-amber-300" : "text-emerald-300"}/>{t("checks")}</h3>
      {version.validationErrors.length ? <ul className="mt-3 space-y-2">{version.validationErrors.map((issue, i) => <li key={i} className="flex flex-wrap items-center justify-between gap-2 text-sm text-amber-200"><span>{issueText(issue)}</span>{editable && <button type="button" className={scriptButton} onClick={() => fix(issue)}>{t("fix")}</button>}</li>)}</ul> : <p className="mt-2 text-sm text-slate-400">{t("valid")}</p>}
    </section>}
    {haveScenes && !frozen && frame.canManage && lines.length > 0 && <details className={scriptPanel} open={openAdvice} onToggle={e => setAdvice(e.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-semibold">{t("suggestions")}</summary>
      <p className="mt-3 text-sm text-slate-400">{t("adviceHelp")}</p>
      <label className="mt-4 block text-xs text-slate-400">{t("paragraph")}<select className={scriptField} disabled={busy || dirty || mutation.uncertain} value={selected?.paragraph.paragraphId} onChange={e => { setParagraphId(e.target.value); setCandidate(undefined); mutation.clear(); }}>
        {lines.map(({ paragraph, scene }) => <option key={paragraph.paragraphId} value={paragraph.paragraphId}>{t("scene", { number: scene })} · {paragraph.speaker || t(paragraph.kind === "narration" ? "narration" : paragraph.kind === "dialogue" ? "dialogue" : "action")} · {Array.from(paragraph.text).slice(0, 80).join("")}</option>)}
      </select></label><div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={scriptButton} disabled={!editable || dirty || !passage.aiReady || tooLong || !api.suggestScriptPassage} onClick={suggest}><Sparkles size={15}/>{t("suggest")}</button>
        <AiActionSettings {...passage.settings} label={t("suggest")} disabled={!editable || dirty || !api.suggestScriptPassage}/>
      </div>{aiMessage(passage)}{tooLong && <p className="mt-2 text-sm text-amber-200">{t("tooLong")}</p>}
      {passage.aiReady && !tooLong && <p className="mt-2 text-xs text-slate-400">{t("adviceEstimate")}</p>}
      {candidate && selected && <div className="mt-4 border-l-2 border-violet-300 pl-4"><p className="text-xs text-slate-400">{t("reason")}</p><p className="my-2 text-sm">{candidate.reason}</p>
        <label className="text-xs text-slate-400">{t("alternative")}<textarea className={scriptField} rows={2} value={candidate.replacement} onChange={e => setCandidate({ ...candidate, replacement: e.target.value })}/></label>
        <button type="button" className={scriptButton + " mt-3"} disabled={!editable || dirty || !candidate.replacement.trim() || candidate.revision !== script.revision || !passageRange(version, selected.paragraph)} onClick={applySuggestion}>{t("adopt")}</button>
        {(candidate.revision !== script.revision || !passageRange(version, selected.paragraph)) && <p role="status">{t("stale")}</p>}</div>}
    </details>}
    {(haveScenes || frozen) && <ScriptEpisodeConfirmation {...props} frame={frame} document={script} editing={dirty || busy} workingText={draft?.value ?? version.sourceContent} onBlocked={setConfirmationBlocked} onBusy={setConfirmationBusy}/>}
    <details className="text-sm text-slate-400"><summary className="cursor-pointer">{t("more")}</summary><div className="mt-3 flex flex-wrap gap-2">
      <button className={scriptButton} disabled={frame.blocked} onClick={() => frame.navigate("script-import")}><BookOpen size={15}/>{t("historical")}</button>
      <button className={scriptButton} disabled={frame.blocked} onClick={() => frame.navigate("versions")}><FilePenLine size={15}/>{t("compare")}</button>
      {frozen && <button className={scriptButton} disabled={frame.blocked} onClick={() => props.onNavigate?.("ai-director?" + new URLSearchParams({ scriptId: script.id, directorTools: "1" }).toString())}>{t("directorTools")}</button>}
      <button className={scriptButton} disabled={frame.blocked} onClick={() => frame.navigate("source-mapping")}><ChevronRight size={15}/>{t("map")}</button>
    </div></details>
    {creativeScope && creativeMode && <CreativeAssistant scope={creativeScope} scopeKey={script.id} topic="script" initialMode={creativeMode}
      context={{ title: episode?.title || script.title, sourceText: version.sourceContent }} versionKey={JSON.stringify([script.revision, production.value])} onClose={() => setCreativeMode(undefined)}
      productionSettings={!frozen ? productionSettings : undefined}
      canGenerate={editable && !dirty && !tooLong && production.aiReady} confirmLabel={haveScenes ? creative("generate") : creative("adapt")}
      canPrepareProposal={proposal => proposal.action === "adaptScript" || (!haveScenes && proposal.action === "replaceDialogue")}
      onPrepare={editable ? (proposal) => prepareCreativePrompt(creativeScope, "scripts", script.id, script.revision, haveScenes ? "rewrite" : "analyze", {
        ...scriptInput(proposal), ...(haveScenes && !proposal ? { instruction: creative("rewriteInstruction") } : {}),
      }, production.value) : undefined}
      onGenerate={async (approval, proposal) => {
        const request = { ...scriptInput(proposal), ...approval, ...(haveScenes && !proposal ? { instruction: creative("rewriteInstruction") } : {}) };
        const options = production.value;
        const result = await api.scriptAction(projectId, haveScenes ? "rewrite" : "analyze", request, script.revision, script.id, options);
        acceptGeneration(result, options);
        return true;
      }}
      exactNote={frozen ? creative("forkNotice") : undefined}
      canApply={proposal => frame.canManage && !dirty && !busy && !confirmationBusy && exactPassage(proposal)} onApply={replacePassage}/>}
  </div>;
}
