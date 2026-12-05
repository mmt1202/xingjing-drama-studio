import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Film, Play, Scissors, Upload } from "lucide-react";
import { fetchProjectMedia } from "@/hooks/useAuthenticatedMedia";
import { createAuthenticatedFetcher, getSessionEpoch, getTokenForSession } from "@/utils/auth";
import { commitReferenceShots, CreativeError, inspectReferenceVideo, uploadReference, type CreativeReference,
  type LinkedChatMedia, type ReferenceBreakdown, type ReferenceDestination, type ReferenceSegment, type ReferenceShotResult } from "@/xingjing_creative_assistant/api";
import type { AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";
import { freeRunSlot } from "./canvas-run-receipt";
import { readProductionDraft, writeProductionDraft } from "./draft-state";
import { ReferenceCutDestination } from "./ReferenceCutDestination";
import { ReferenceCutPlayer, referenceTime } from "./ReferenceCutPlayer";
import { useReferenceCutText } from "./reference-cut-i18n";
import "./reference-cuts.css";

type Segment = ReferenceSegment & { selected: boolean };
type Draft = {
  reference: CreativeReference; breakdown?: ReferenceBreakdown; segments: Segment[];
  destination?: ReferenceDestination;
  pending?: { key: string; target: ReferenceDestination }; saved?: ReferenceShotResult & { episode: string };
};
const notes = ["picture", "camera", "dialogue", "sound"] as const;
const maxChars = { picture: 6000, camera: 300, dialogue: 2000, sound: 2000 };
const emptyNotes = { picture: "", camera: "", dialogue: "", sound: "" };
function subtitleLines(breakdown: ReferenceBreakdown | undefined, startMs: number, endMs: number) {
  const lines = breakdown?.captions?.filter(cue => cue.startMs >= startMs && cue.startMs < endMs);
  return lines?.map(cue => cue.text).join("\n").slice(0, maxChars.dialogue) ?? "";
}
function retime(segment: Segment, startMs: number, endMs: number, breakdown?: ReferenceBreakdown): Segment {
  const dialogue = segment.dialogue === subtitleLines(breakdown, segment.startMs, segment.endMs)
    ? subtitleLines(breakdown, startMs, endMs) : segment.dialogue;
  return { ...segment, startMs, endMs, dialogue };
}
function isDraft(value: unknown): value is Draft {
  if (!value || typeof value !== "object") return false;
  const d = value as Partial<Draft>;
  return d.reference?.kind === "video" && typeof d.reference.id === "string" && Array.isArray(d.segments)
    && d.segments.length <= 80 && d.segments.every(s => Number.isInteger(s.startMs) && s.endMs > s.startMs
      && notes.every(key => typeof s[key] === "string") && typeof s.selected === "boolean");
}
function referenceIssue(error: unknown) {
  if (!(error instanceof CreativeError)) return "unavailable";
  if (error.status === 403 || error.status === 401) return "denied";
  if (error.status === 404) return "missing";
  if (error.code.includes("FORMAT") || error.status === 413 || error.status === 422) return "invalidFile";
  return "unavailable";
}

export function ReferenceCutTool({ open }: { open: () => void }) {
  const t = useReferenceCutText();
  return <button type="button" onClick={open}><Scissors size={16}/><span><strong>{t("tool")}</strong><small>{t("toolHint")}</small></span><ChevronRight size={14}/></button>;
}

export function ReferenceCutEditor({ api, scope, cardId, preferredBoard, sources, close }: { api: AssetsStoryboardPort;
  scope: WorkspaceProjectScope & { projectId: string }; cardId: string; preferredBoard?: string; sources: LinkedChatMedia[]; close: () => void }) {
  const t = useReferenceCutText();
  const base = freeRunSlot(scope, cardId);
  const slot = { ...base, key: base.key + ":reference-cuts:" + (scope.episodeId ?? "") };
  const [draft, setDraft] = useState<Draft | undefined>(() => readProductionDraft(slot, isDraft)?.value);
  const [active, setActive] = useState(0);
  const [readyId, setReadyId] = useState<string>();
  const [target, setTarget] = useState<ReferenceDestination | undefined>(() => draft?.destination);
  const [revision, setRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const busy = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const stopAt = useRef<number | undefined>(undefined);
  const uploadingRequest = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => uploadingRequest.current?.abort(), []);
  const reference = draft?.reference;
  const destination = draft?.destination;
  const hasBreakdown = !!draft?.breakdown;
  const { workspaceId, projectId } = scope;
  const { epoch, key } = slot;
  function keep(next: Draft) { writeProductionDraft(slot, next.reference.id, next); setDraft(next); }
  function changeDestination(next?: ReferenceDestination) {
    setTarget(next);
    if (draft) keep({ ...draft, destination: next });
  }
  useEffect(() => {
    if (!reference || hasBreakdown) return;
    const controller = new AbortController();
    void inspectReferenceVideo({ workspaceId, projectId }, reference.id, controller.signal).then(breakdown => {
      if (controller.signal.aborted) return;
      const boundaries = [0, ...breakdown.cutsMs, breakdown.durationMs];
      const segments = boundaries.slice(1).map((endMs, i) => {
        const startMs = boundaries[i];
        return { ...emptyNotes, startMs, endMs, selected: true, dialogue: subtitleLines(breakdown, startMs, endMs) };
      });
      const next = { reference, breakdown, segments, destination };
      writeProductionDraft({ epoch, key }, reference.id, next); setDraft(next); setActive(0); setNotice("");
    }).catch((e: unknown) => { if (!controller.signal.aborted) setNotice(referenceIssue(e)); });
    return () => controller.abort();
  }, [reference, destination, hasBreakdown, workspaceId, projectId, epoch, key, retry]);
  const segments = draft?.segments ?? [];
  const selected = segments.filter(segment => segment.selected);
  const index = Math.min(active, Math.max(0, segments.length - 1));
  const part = segments[index];
  const locked = !!draft?.pending || !!draft?.saved || saving;
  async function choose(input?: File | LinkedChatMedia) {
    if (!input || busy.current || draft?.pending) return;
    if (draft && !draft.saved && draft.segments.length && !window.confirm(t("clearConfirm"))) return;
    const controller = new AbortController();
    uploadingRequest.current = controller;
    busy.current = true; setUploading(true); setNotice("");
    try {
      let file: File;
      if (input instanceof File) file = input;
      else {
        const blob = await fetchProjectMedia(input.url, workspaceId, input.projectId, getTokenForSession(epoch),
          createAuthenticatedFetcher({ workspaceId }), controller.signal);
        const suffix = blob.type.includes("webm") ? ".webm" : blob.type.includes("quicktime") ? ".mov" : ".mp4";
        const name = input.name.replace(/[/\\]/g, " ").slice(0, 180);
        file = new File([blob], /\.(mp4|mov|webm)$/i.test(name) ? name : name + suffix, { type: blob.type });
      }
      if (!file.size || file.size > 32 * 1024 * 1024 || !/\.(mp4|mov|webm)$/i.test(file.name)) { setNotice("invalidFile"); return; }
      const uploaded = await uploadReference(scope, "shot", file, controller.signal);
      if (controller.signal.aborted || getSessionEpoch() !== epoch) return;
      if (uploaded.kind !== "video") { setNotice("invalidFile"); return; }
      keep({ reference: uploaded, segments: [], destination: target }); setActive(0); stopAt.current = undefined;
    } catch (e) { if (!controller.signal.aborted) setNotice(referenceIssue(e)); }
    finally { uploadingRequest.current = undefined; busy.current = false; if (!controller.signal.aborted) setUploading(false); }
  }
  function edit(next: Segment[], nextIndex = index) {
    if (!draft || locked) return;
    keep({ ...draft, segments: next }); setActive(nextIndex); setNotice(""); stopAt.current = undefined;
  }
  function seek(i: number, play = false) {
    setActive(i); setNotice("");
    const video = player.current;
    if (!video || !segments[i]) return;
    video.pause(); video.currentTime = segments[i].startMs / 1000;
    stopAt.current = play ? segments[i].endMs : undefined;
    if (play) void video.play().catch(() => setNotice("videoError"));
  }
  function split() {
    if (!part) return;
    if (segments.length >= 80) { setNotice("reachedLimit"); return; }
    const position = Math.round((player.current?.currentTime ?? 0) * 1000);
    if (position <= part.startMs || position >= part.endMs) { setNotice("outOfRange"); return; }
    const next = [...segments];
    next.splice(index, 1, retime(part, part.startMs, position, draft?.breakdown), { ...emptyNotes, selected: part.selected,
      startMs: position, endMs: part.endMs, dialogue: subtitleLines(draft?.breakdown, position, part.endMs) });
    edit(next, index + 1);
  }
  function merge() {
    const other = segments[index + 1];
    if (!part || !other) return;
    const joined = { ...part, endMs: other.endMs, selected: part.selected || other.selected };
    for (const key of notes) {
      joined[key] = [part[key], other[key]].filter(Boolean).join("\n");
      if (joined[key].length > maxChars[key]) { setNotice("longNotes"); return; }
    }
    const next = [...segments]; next.splice(index, 2, joined); edit(next);
  }
  function changeBoundary(input: HTMLInputElement, cutIndex: number) {
    const before = segments[cutIndex - 1], after = segments[cutIndex];
    if (!before || !after) return;
    const ms = Math.round(input.valueAsNumber * 1000);
    if (!Number.isFinite(ms) || ms <= before.startMs || ms >= after.endMs) {
      input.value = String(before.endMs / 1000); setNotice("invalid"); return;
    }
    edit(segments.map((item, i) => i === cutIndex - 1 ? retime(item, item.startMs, ms, draft?.breakdown)
      : i === cutIndex ? retime(item, ms, item.endMs, draft?.breakdown) : item));
  }
  async function save() {
    if (busy.current || !draft || draft.saved || !selected.length || (!target && !draft.pending)) return;
    const pending = draft.pending ?? { key: crypto.randomUUID(), target: target! };
    keep({ ...draft, pending }); busy.current = true; setSaving(true); setNotice("");
    try {
      const payload = selected.map(({ startMs, endMs, picture, camera, dialogue, sound }) => ({ startMs, endMs, picture, camera, dialogue, sound }));
      const result = await commitReferenceShots(scope, draft.reference.id, pending.target, payload, pending.key);
      keep({ ...draft, pending: undefined, saved: { ...result, episode: pending.target.episodeId } });
    } catch (e) {
      if (e instanceof CreativeError && e.status >= 400 && e.status < 500) {
        keep({ ...draft, pending: undefined });
        const issue = e.code === "SHOT_GENERATION_SUBMISSION_PENDING" ? "boardBusy" : e.code === "REFERENCE_EPISODE_MISMATCH" ? "episodeChanged"
          : e.status === 409 || e.code === "STORYBOARD_NOT_FOUND" ? "conflict" : e.status === 422 ? "invalid" : referenceIssue(e);
        setNotice(issue); setRevision(n => n + 1);
      } else setNotice("uncertain");
    } finally { busy.current = false; setSaving(false); }
  }
  const saved = draft?.saved;
  const analysisFailed = !!reference && !hasBreakdown && !!notice && !uploading;
  return <section className="xj-reference-cuts" aria-label={t("tool")}>
    <header><button type="button" aria-label={t("back")} onClick={close} disabled={uploading || saving}><ArrowLeft size={16}/></button><Scissors size={16}/><h4>{t("tool")}</h4></header>
    <div className="xj-cut-scroll">
      <input type="file" ref={fileInput} hidden accept=".mp4,.mov,.webm" onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; void choose(file); }}/>
      {reference && <div className="xj-cut-file"><Film size={14}/><strong title={reference.fileName}>{reference.fileName}</strong></div>}
      <button type="button" className={reference ? "xj-cut-change" : "xj-cut-upload"} disabled={uploading || saving || !!draft?.pending} onClick={() => fileInput.current?.click()}><Upload size={16}/>{t(reference ? "replace" : "choose")}</button>
      {!reference && <p>{t("limits")}</p>}
      {!locked && sources.length > 0 && <details className="xj-cut-notes"><summary>{t("linkedVideos")}</summary>
        {sources.map(source => <button type="button" key={source.key} disabled={uploading} onClick={() => void choose(source)}><Film size={14}/>{source.name}</button>)}</details>}
      {(uploading || (reference && !hasBreakdown && !analysisFailed)) && <p role="status">{t(uploading ? "uploading" : "analysing")}</p>}
      {reference && <ReferenceCutPlayer key={reference.id} scope={scope} player={player} stopAtRef={stopAt} title={reference.fileName} captions={draft?.breakdown?.captions}
        startMs={part?.startMs} onReady={ready => setReadyId(ready ? reference.id : undefined)}
        source={`/api/v1/projects/${encodeURIComponent(projectId)}/creative-assistant/references/${encodeURIComponent(reference.id)}?topic=shot`}/>}
      {draft?.breakdown && <p>{t(draft.breakdown.detection === "manual" ? "manual" : draft.breakdown.detection === "limited" ? "limited"
        : draft.breakdown.cutsMs.length ? "detected" : "single", { n: draft.breakdown.cutsMs.length })}</p>}
      {part && <>
        <div className="xj-cut-list">{segments.map((item, i) => <div key={i} className={i === index ? "current" : ""}>
          <input aria-label={t("pick", { n: i + 1 })} type="checkbox" checked={item.selected} disabled={locked}
            onChange={e => edit(segments.map((s, j) => i === j ? { ...s, selected: e.target.checked } : s))}/>
          <button type="button" aria-pressed={i === index} onClick={() => seek(i)}><span>{t("segment", { n: i + 1 })}</span><small>{referenceTime(item.startMs)} – {referenceTime(item.endMs)}</small></button>
        </div>)}</div>
        <fieldset disabled={locked}><legend>{t("segment", { n: index + 1 })}</legend>
          <div className="xj-cut-pair">{(["start", "end"] as const).map(which => {
            const ms = which === "start" ? part.startMs : part.endMs, cutIndex = which === "start" ? index : index + 1;
            return <label key={which + index + ":" + ms}>{t(which)}<input type="number" step="0.001" min="0" defaultValue={ms / 1000}
              disabled={cutIndex === 0 || cutIndex === segments.length} onBlur={e => changeBoundary(e.currentTarget, cutIndex)}/></label>;
          })}</div>
          <div className="xj-cut-tools"><button type="button" disabled={readyId !== reference?.id} onClick={() => seek(index, true)}><Play size={12}/>{t("preview")}</button>
            <button type="button" disabled={readyId !== reference?.id} onClick={split}>{t("split")}</button><button type="button" disabled={index + 1 >= segments.length} onClick={merge}>{t("merge")}</button></div>
          <details className="xj-cut-notes"><summary>{t("notes")}</summary><p>{t(draft?.breakdown?.captions?.length ? "captionsHint" : "noteHint")}</p>
            {notes.map(key => <label key={key}>{t(key)}<textarea aria-label={t(key)} rows={key === "picture" ? 2 : 1} value={part[key]} maxLength={maxChars[key]}
              onChange={e => edit(segments.map((item, i) => i === index ? { ...item, [key]: e.target.value } : item))}/></label>)}</details>
        </fieldset>
        {!saved && <ReferenceCutDestination api={api} scope={scope} preferredBoard={preferredBoard} revision={revision} locked={locked} value={draft?.pending?.target ?? target} onChange={changeDestination}/>}
      </>}
      {notice && <p role="alert">{t(notice)} {analysisFailed && <button type="button" onClick={() => { setNotice(""); setRetry(v => v + 1); }}>{t("retry")}</button>}</p>}
    </div>
    {saved ? <footer><strong role="status"><Check size={14}/>{t("done", { n: saved.count, episode: saved.episode })}</strong>
      <a href={`/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/storyboard?${new URLSearchParams({ episodeId: saved.episode, boardId: saved.boardId, shotId: saved.firstShotId, view: "table" })}`}>{t("open")}</a></footer>
      : part && <footer><small>{t("privacy")}</small><button type="button" className="xj-cut-submit" disabled={saving || uploading || !selected.length || (!target && !draft?.pending)} onClick={() => void save()}>
        {t(saving ? "saving" : draft?.pending ? "retry" : "save", { n: selected.length })}</button></footer>}
  </section>;
}
