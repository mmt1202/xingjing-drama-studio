import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Flag, Film, Play, RotateCcw } from "lucide-react";
import { candidateReviewApi, timecode, type CandidateReviewScope, type ReviewMark, type SavedReviewMark } from "./candidate-review";
import { useCandidateReviewText } from "./candidate-review-i18n";
import "./candidate-video-review.css";

type Frame = { at: number; src: string };

function CandidateFrames({ url, at, onSeek }: { url: string; at: number; onSeek: (ms: number) => void }) {
  const t = useCandidateReviewText();
  const [frames, setFrames] = useState<Frame[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const decoder = document.createElement("video");
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    let live = true, index = 0;
    let positions: number[] = [];
    decoder.muted = true; decoder.playsInline = true; decoder.preload = "auto";
    function release() {
      live = false; window.clearTimeout(timer);
      decoder.onerror = decoder.onloadeddata = decoder.onseeked = null;
      decoder.removeAttribute("src"); decoder.load();
    }
    function fail() { if (live) { setFailed(true); release(); } }
    function capture() {
      if (!live || !ctx) return fail();
      try {
        const ratio = decoder.videoWidth / decoder.videoHeight;
        canvas.width = Math.max(1, Math.round(Math.min(192, 128 * ratio)));
        canvas.height = Math.max(1, Math.round(canvas.width / ratio));
        ctx.drawImage(decoder, 0, 0, canvas.width, canvas.height);
        const frame = { at: Math.round(decoder.currentTime * 1000), src: canvas.toDataURL("image/jpeg", .8) };
        setFrames(values => [...values, frame]);
        index += 1;
        if (index < positions.length) decoder.currentTime = positions[index];
        else release();
      } catch { fail(); }
    }
    const timer = window.setTimeout(fail, 20000);
    decoder.onerror = fail;
    decoder.onloadeddata = () => {
      if (!Number.isFinite(decoder.duration) || !decoder.videoWidth || !decoder.videoHeight) return fail();
      const last = Math.max(0, Math.floor(decoder.duration * 1000) - 50);
      positions = Array.from(new Set([0, .25, .5, .75, 1].map(fraction => Math.round(last * fraction) / 1000)));
      decoder.onloadeddata = null; decoder.onseeked = capture; capture();
    };
    decoder.src = url;
    return release;
  }, [url]);
  if (!frames.length) return <small role="status">{t(failed ? "noFrames" : "reading")}</small>;
  const nearest = frames.reduce((best, item) => Math.abs(item.at - at) < Math.abs(best.at - at) ? item : best);
  return <div className="xj-review-filmstrip" role="group" aria-label={t("strip")}>{frames.map(frame =>
    <button type="button" key={frame.at} aria-label={t("at", { time: timecode(frame.at) })} aria-pressed={nearest === frame}
      onClick={() => onSeek(frame.at)}><img alt="" src={frame.src}/><span>{timecode(frame.at)}</span></button>)}</div>;
}

type Props = CandidateReviewScope & {
  url: string; label: string; candidateId: string; onDecodeError: () => void; canEdit: boolean;
  open: boolean; onOpen: (next: boolean, ms: number) => void; initialAt: number; onPosition: (ms: number) => void;
  comparisonPosition?: { at: number }; otherCandidates: { id: string; label: string }[]; otherId?: string;
  onOther: (id: string) => void; onCompare: (ms: number, noteId: string) => void; highlightedNoteId?: string;
  origin?: { at: number; onCompare: () => void };
  onRevise?: (note: SavedReviewMark, durationMs: number) => void;
};

export function CandidateVideoReview({ url, label, candidateId, onDecodeError, canEdit, open, onOpen, initialAt, onPosition,
  comparisonPosition, otherCandidates, otherId, onOther, onCompare, highlightedNoteId, origin, onRevise, scope, boardId, shotId }: Props) {
  const t = useCandidateReviewText();
  const api = useMemo(() => candidateReviewApi({ scope: { workspaceId: scope.workspaceId, projectId: scope.projectId }, boardId, shotId }, candidateId),
    [scope.workspaceId, scope.projectId, boardId, shotId, candidateId]);
  const player = useRef<HTMLVideoElement>(null);
  const start = useRef(initialAt);
  const [at, setAt] = useState(initialAt);
  const [duration, setDuration] = useState(0);
  const [seeking, setSeeking] = useState(false);
  const secondsField = useRef<HTMLInputElement>(null);
  const timeButton = useRef<HTMLButtonElement>(null);
  const [reload, setReload] = useState(0);
  const [notes, setNotes] = useState<SavedReviewMark[]>();
  const [draft, setDraft] = useState<ReviewMark>();
  const [loadError, setLoadError] = useState(false);
  const [writeError, setWriteError] = useState(false);
  const [writing, setWriting] = useState(false);
  const pending = useRef(false);
  const writes = useRef(0);
  const [invalidEnd, setInvalidEnd] = useState(false);
  const entry = useRef<HTMLTextAreaElement>(null);
  const activeDraft = draft?.id;
  useEffect(() => { if (activeDraft) entry.current?.focus(); }, [activeDraft]);
  useEffect(() => { if (seeking) { secondsField.current?.focus(); secondsField.current?.select(); } }, [seeking]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const revision = writes.current;
    void api.list(controller.signal).then(items => {
      if (!controller.signal.aborted && revision === writes.current) { setNotes(items); setLoadError(false); }
    }).catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [api, open, reload]);
  useEffect(() => {
    const video = player.current;
    if (comparisonPosition && video && Number.isFinite(video.duration)) {
      video.pause(); video.currentTime = Math.min(video.duration, comparisonPosition.at / 1000);
    }
  }, [comparisonPosition]);

  function playbackMs() { return Math.round((player.current?.currentTime ?? 0) * 1000); }
  function seek(ms: number) {
    if (!player.current || !duration) return;
    player.current.pause(); player.current.currentTime = Math.min(duration, Math.max(0, ms)) / 1000;
    setAt(playbackMs()); onPosition(playbackMs());
  }
  function closeSeek() {
    setSeeking(false);
    requestAnimationFrame(() => timeButton.current?.focus());
  }
  function annotate() {
    player.current?.pause();
    const atMs = playbackMs(); onPosition(atMs); setAt(atMs);
    setDraft({ id: crypto.randomUUID(), atMs, endMs: null, change: "", preserve: "" });
    setInvalidEnd(false); setWriteError(false);
  }
  async function write(action: () => Promise<SavedReviewMark>, creating = false) {
    if (pending.current) return;
    pending.current = true; setWriting(true); setWriteError(false);
    try {
      const saved = await action();
      writes.current += 1;
      setNotes(items => [...(items ?? []).filter(item => item.id !== saved.id), saved].sort((a, b) => a.atMs - b.atMs));
      if (creating) setDraft(undefined);
    } catch { setWriteError(true); }
    finally { pending.current = false; setWriting(false); }
  }
  return <div className="xj-candidate-video">
    <video className="xj-board-media" ref={player} controls playsInline preload="metadata" aria-label={label} src={url}
      onError={onDecodeError} onLoadedMetadata={e => {
        const clip = e.currentTarget; if (!Number.isFinite(clip.duration)) return;
        setDuration(Math.floor(clip.duration * 1000)); clip.currentTime = Math.min(clip.duration, start.current / 1000);
      }} onTimeUpdate={() => setAt(playbackMs())} onSeeked={() => { if (open) onPosition(playbackMs()); }}
      onPause={() => { if (open) onPosition(playbackMs()); }}><track kind="captions"/></video>
    <div className="xj-review-toolbar">
      <button type="button" aria-expanded={open} onClick={() => onOpen(!open, playbackMs())}><Film size={15}/>{t("review")}<ChevronDown size={14}/></button>
      {open && <>{seeking ? <form className="xj-review-seek" onSubmit={e => {
        e.preventDefault(); const seconds = secondsField.current?.valueAsNumber;
        if (seconds !== undefined && Number.isFinite(seconds)) { seek(Math.round(seconds * 1000)); closeSeek(); }
      }}>
        <input ref={secondsField} type="number" min={0} max={duration / 1000} step=".001" defaultValue={(at / 1000).toFixed(3)}
          aria-label={t("seconds")} required onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeSeek(); } }}/><button type="submit">{t("go")}</button>
        <button type="button" onClick={closeSeek}>{t("cancel")}</button>
      </form> : <button className="xj-review-time" ref={timeButton} type="button" disabled={!duration} aria-label={t("seekExact")}
        title={t("seekExact")} onClick={() => { player.current?.pause(); setSeeking(true); }}>{timecode(at)}</button>}
        {canEdit && <button type="button" disabled={!duration || !!draft || writing || !notes}
        onClick={annotate}><Flag size={14}/>{t("mark")}</button>}</>}
    </div>
    {open && <section className="xj-candidate-review" aria-label={t("review")}>
      <CandidateFrames key={url} url={url} at={at} onSeek={seek}/>
      {origin && <div><button type="button" onClick={origin.onCompare}>{t("origin", { time: timecode(origin.at) })}</button></div>}
      {loadError && <p role="alert">{t("loadFailed")} <button type="button" onClick={() => setReload(value => value + 1)}><RotateCcw size={13}/>{t("retry")}</button></p>}
      {!notes && !loadError && <small role="status">{t("loadingNotes")}</small>}
      {draft && <form className="xj-review-note-form" onSubmit={event => { event.preventDefault(); if (draft.change.trim()) void write(() => api.save(draft), true); }}>
        <div className="xj-review-note-heading"><Flag size={14}/><strong>{timecode(draft.atMs)}{draft.endMs !== null && " – " + timecode(draft.endMs)}</strong>
          <button type="button" disabled={writing} onClick={() => {
            if (draft.endMs !== null) { setDraft({ ...draft, endMs: null }); setInvalidEnd(false); }
            else if (playbackMs() > draft.atMs) { setDraft({ ...draft, endMs: playbackMs() }); setInvalidEnd(false); }
            else setInvalidEnd(true);
          }}>{t(draft.endMs === null ? "end" : "point")}</button></div>
        {invalidEnd && <small role="status">{t("invalidEnd")}</small>}
        <label>{t("issue")}<textarea ref={entry} rows={2} required maxLength={2000} disabled={writing} placeholder={t("placeholder")}
          value={draft.change} onChange={e => setDraft({ ...draft, change: e.target.value })}/></label>
        <label>{t("keep")}<input maxLength={2000} disabled={writing} placeholder={t("keepExample")} value={draft.preserve}
          onChange={e => setDraft({ ...draft, preserve: e.target.value })}/></label>
        <div className="xj-review-note-actions"><button type="submit" disabled={writing || !draft.change.trim()}>{t("save")}</button>
          <button type="button" disabled={writing} onClick={() => { setDraft(undefined); setWriteError(false); }}>{t("cancel")}</button></div>
      </form>}
      {writeError && <p role="alert">{t("saveFailed")}</p>}
      {!!otherCandidates.length && <label className="xj-review-other">{t("other")}<select value={otherId ?? otherCandidates[0].id}
        onChange={e => onOther(e.target.value)}>{otherCandidates.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}
      {!!notes?.length && <ul className="xj-review-notes" aria-label={t("records")}>{notes.map(note =>
        <li key={note.id} data-resolved={note.resolved} aria-current={note.id === highlightedNoteId ? "true" : undefined}><div className="xj-review-note-heading">
          <button type="button" title={t("at", { time: timecode(note.atMs) })} onClick={() => seek(note.atMs)}><Play size={12}/>
            {timecode(note.atMs)}{note.endMs !== null && " – " + timecode(note.endMs)}</button>
          {note.resolved && <small><Check size={13}/>{t("resolved")}</small>}</div>
          <p>{note.change}</p>{note.preserve && <small>{t("keep")} · {note.preserve}</small>}
          <div className="xj-review-note-actions">{onRevise && <button type="button" disabled={!duration} onClick={() => { seek(note.atMs); onRevise(note, duration); }}>{t("revise")}</button>}
            {!!otherCandidates.length && <button type="button" onClick={() => { seek(note.atMs); onCompare(note.atMs, note.id); }}>{t("compare")}</button>}
            {canEdit && <button type="button" disabled={writing} onClick={() => void write(() => api.resolve(note.id, !note.resolved))}>{t(note.resolved ? "reopen" : "fixed")}</button>}</div>
        </li>)}</ul>}
    </section>}
  </div>;
}
