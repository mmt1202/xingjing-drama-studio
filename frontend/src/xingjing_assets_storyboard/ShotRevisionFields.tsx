import { useRef, useState } from "react";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import type { ShotMediaOperation } from "@/xingjing_creative_assistant/api";
import type { WorkspaceProjectScope } from "./contracts";
import { useShotMediaText } from "./shot-media-i18n";

export function ShotRevisionFields({ scope, source, operation, durationMs, durations, timeline, initialAtMs, canMask, disabled, onChange }: {
  scope: WorkspaceProjectScope; source: string; operation: ShotMediaOperation; durationMs: number; canMask: boolean;
  durations?: readonly number[]; timeline?: string; initialAtMs?: number;
  disabled: boolean; onChange: (operation: ShotMediaOperation) => void;
}) {
  const { t } = useShotMediaText();
  const media = useAuthenticatedMedia({ ...scope, projectId: scope.projectId ?? "", source });
  const start = useRef<[number, number] | null>(null);
  const [clipDuration, setClipDuration] = useState<number>();
  const video = useRef<HTMLVideoElement>(null);
  const clipMs = clipDuration ? clipDuration * 1000 : durationMs;
  const from = Math.min(clipMs, operation.startMs ?? 0), to = Math.min(clipMs, operation.endMs ?? clipMs);
  const rect = operation.rectangle;
  const isImage = operation.kind === "variant" || operation.kind === "region";
  const point = (event: React.PointerEvent<HTMLElement>): [number, number] => {
    const frame = event.currentTarget.getBoundingClientRect();
    return [Math.max(0, Math.min(10000, Math.round((event.clientX - frame.left) / frame.width * 10000))),
      Math.max(0, Math.min(10000, Math.round((event.clientY - frame.top) / frame.height * 10000)))];
  };
  return <div className="xj-shot-revision">
    {isImage && <div className="xj-board-options">
      <button type="button" aria-pressed={!rect} disabled={disabled} onClick={() => onChange({ ...operation, kind: "variant", rectangle: undefined })}>{t("variant")}</button>
      <button type="button" aria-pressed={!!rect} disabled={disabled || !canMask}
        onClick={() => onChange({ ...operation, kind: "region", rectangle: rect ?? [3000, 3000, 7000, 7000] })}>{t("region")}</button>
    </div>}
    {isImage && <p>{t(rect ? "regionHint" : "fullHint")}</p>}
    {media.url && rect && <div className="xj-shot-mask-image" onPointerDown={event => {
      if (disabled || event.button !== 0) return;
      start.current = point(event); event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event => {
      if (!start.current || disabled) return;
      const [x, y] = point(event), [sx, sy] = start.current;
      if (x !== sx && y !== sy) onChange({ ...operation, rectangle: [Math.min(x, sx), Math.min(y, sy), Math.max(x, sx), Math.max(y, sy)] });
    }} onLostPointerCapture={() => { start.current = null; }}>
      <img alt={t("source")} src={media.url} draggable={false} onError={media.decodeFailed}/>
      <span style={{ left: rect[0] / 100 + "%", top: rect[1] / 100 + "%", width: (rect[2] - rect[0]) / 100 + "%", height: (rect[3] - rect[1]) / 100 + "%" }}/>
    </div>}
    {rect && <div className="xj-shot-mask-bounds">{(["left", "top", "right", "bottom"] as const).map((name, index) =>
      <label key={name}>{t(name)} % <input type="number" min={0} max={100} step="0.01" disabled={disabled} value={rect[index] / 100}
        onChange={event => { const value = event.currentTarget.valueAsNumber; if (!Number.isFinite(value)) return;
          const next: typeof rect = [...rect]; next[index] = Math.round(Math.max(0, Math.min(value, 100)) * 100); onChange({ ...operation, rectangle: next }); }}/></label>
    )}</div>}
    {operation.kind === "replacement" && <>
      {media.url && <video ref={video} src={media.url} aria-label={t("source")} controls preload="metadata" onLoadedMetadata={event => {
        if (Number.isFinite(event.currentTarget.duration)) {
          setClipDuration(event.currentTarget.duration);
          if (initialAtMs !== undefined) event.currentTarget.currentTime = Math.min(initialAtMs / 1000, event.currentTarget.duration);
        }
      }} onError={media.decodeFailed}><track kind="captions"/></video>}
      <p>{t("interval")}</p>
      {clipMs > 0 && <div className="xj-shot-edit-track" aria-hidden="true"><span style={{ left: from / clipMs * 100 + "%", width: Math.max(0, to - from) / clipMs * 100 + "%" }}/></div>}
      <div className="xj-shot-mask-bounds">{(["startMs", "endMs"] as const).map(key => <label key={key}>{t(key === "startMs" ? "from" : "to")}
        <input type="number" min={0} max={clipDuration ?? durationMs / 1000} step="0.001" value={(operation[key] ?? 0) / 1000} disabled={disabled}
          onChange={e => { const value = e.currentTarget.valueAsNumber; if (Number.isFinite(value))
            onChange({ ...operation, [key]: Math.round(Math.min(clipDuration ?? durationMs / 1000, Math.max(0, value)) * 1000) }); }}/>
        <button type="button" disabled={!clipDuration} onClick={() => { if (video.current) { video.current.pause(); video.current.currentTime = (operation[key] ?? 0) / 1000; } }}>{t("viewCut")}</button></label>)}</div>
      {!!durations?.length && <label>{t("replacementLength")} <select value={operation.renderDurationMs ?? ""} disabled={disabled}
        onChange={event => onChange({ ...operation, renderDurationMs: event.target.value ? Number(event.target.value) : undefined })}>
        <option value="">{t("rangeLength")}</option>{durations.map(seconds => <option key={seconds} value={seconds * 1000}>{seconds} s</option>)}
      </select></label>}
      {timeline && <a className="xj-board-link" href={timeline}>{t("timeline")}</a>}
    </>}
    {(isImage || operation.kind === "replacement") && <label>{t("preserve")} <input value={operation.preserve ?? ""} maxLength={2000}
      disabled={disabled} onChange={event => onChange({ ...operation, preserve: event.target.value })}/></label>}
    {media.url && <a className="xj-board-link" href={media.url} download>{t("download")}</a>}
  </div>;
}
