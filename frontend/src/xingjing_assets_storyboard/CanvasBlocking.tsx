import { useEffect, useState } from "react";
import { Pause, Play, Plus, Trash2 } from "lucide-react";
import type { StageMark } from "./creation-canvas-model";
import { useCanvasText } from "./creation-canvas-i18n";

function StagePositions({ points, selected }: { points: (StageMark & { x: number; y: number })[]; selected?: string }) {
  return points.map(m => <g key={m.id}>
    <line x1={m.startX * 2.4} x2={m.endX * 2.4} y1={m.startY * 1.4} y2={m.endY * 1.4}
      stroke="#a2b0ba" strokeDasharray="3 3" />
    <circle cx={m.x * 2.4} cy={m.y * 1.4} r={m.id === selected ? 6 : 4.5} fill={m.kind === "camera" ? "#65d9c0" : "#c3a5ff"} />
    <text x={m.x * 2.4} y={m.y * 1.4 - 8} textAnchor="middle">{m.name}</text>
  </g>);
}

export function CanvasBlockingPreview({ marks }: { marks: StageMark[] }) {
  const t = useCanvasText();
  return <svg className="xj-canvas-stage-preview" viewBox="0 0 240 140" role="img" aria-label={t("stageView")}>
    {marks.length ? <StagePositions points={marks.map(m => ({ ...m, x: m.startX, y: m.startY }))}/>
      : <text x="120" y="72" textAnchor="middle">{t("emptyStage")}</text>}
  </svg>;
}

export function CanvasBlocking({
  marks,
  onChange,
  editable,
}: {
  marks: StageMark[];
  onChange: (items: StageMark[]) => void;
  editable: boolean;
}) {
  const t = useCanvasText();
  const [selected, setSelected] = useState(marks[0]?.id ?? "");
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [view, setView] = useState<"stageView" | "cameraView">("stageView");
  const id = marks.some((m) => m.id === selected) ? selected : marks[0]?.id;
  const active = marks.find((m) => m.id === id);
  useEffect(() => {
    if (!playing) return;
    const now = performance.now();
    const timer = window.setInterval(() => {
      const progress = Math.min(1, (performance.now() - now) / 4000);
      setTime(progress);
      if (progress === 1) setPlaying(false);
    }, 50);
    return () => window.clearInterval(timer);
  }, [playing]);
  const place = (x: number, y: number) => {
    if (!editable || !active || playing) return;
    const target = time < 0.5 ? "start" : "end";
    setTime(target === "start" ? 0 : 1);
    onChange(
      marks.map((m) =>
        m.id !== id
          ? m
          : {
              ...m,
              [target + "X"]: Math.max(0, Math.min(100, Math.round(x))),
              [target + "Y"]: Math.max(0, Math.min(100, Math.round(y))),
            },
      ),
    );
  };
  const points = marks.map((m) => ({
    ...m,
    x: m.startX + (m.endX - m.startX) * time,
    y: m.startY + (m.endY - m.startY) * time,
  }));
  const camera = points.find((m) => m.kind === "camera");
  const add = (kind: StageMark["kind"]) => {
    const n = marks.filter((m) => m.kind === kind).length + 1;
    const mark: StageMark = {
      id: crypto.randomUUID(),
      name: t(kind) + " " + n,
      kind,
      startX: 45 + n * 3,
      startY: kind === "camera" ? 88 : 42,
      endX: 45 + n * 3,
      endY: kind === "camera" ? 78 : 42,
    };
    onChange([...marks, mark]);
    setSelected(mark.id);
  };
  return (
    <div className="xj-canvas-blocking">
      <div className="xj-canvas-segments">
        {(["stageView", "cameraView"] as const).map((mode) => (
          <button type="button" key={mode} aria-pressed={view === mode} onClick={() => setView(mode)}>
            {t(mode)}
          </button>
        ))}
      </div>
      <svg
        viewBox="0 0 240 140"
        role="img"
        aria-label={t(view)}
        onPointerDown={(e) => {
          if (view !== "stageView") return;
          const box = e.currentTarget.getBoundingClientRect();
          place(((e.clientX - box.left) / box.width) * 100, ((e.clientY - box.top) / box.height) * 100);
        }}
      >
        {view === "stageView" ? (
          <StagePositions points={points} selected={id} />
        ) : (
          <>
            <path d="M0 75 L240 75 L240 140 L0 140Z" fill="#29303a" />
            {points
              .filter((m) => m.kind !== "camera")
              .sort((a, b) => a.y - b.y)
              .map((m) => {
                const depth = Math.max(8, (camera?.y ?? 100) - m.y);
                const scale = Math.min(3, 52 / depth);
                const x = 120 + (m.x - (camera?.x ?? 50)) * 2.2 * scale;
                const y = 80 + 20 * scale;
                return (
                  <g key={m.id} transform={`translate(${x},${y}) scale(${scale})`}>
                    {m.kind === "actor" ? (
                      <>
                        <circle cy="-22" r="4.5" fill="#cfb9ef" />
                        <path d="M-6 -16 Q0 -20 6 -16 L7 0 H-7Z" fill="#9985b4" />
                      </>
                    ) : (
                      <rect x="-8" y="-10" width="16" height="10" fill="#88a3b5" />
                    )}
                    <text y="8" textAnchor="middle">
                      {m.name}
                    </text>
                  </g>
                );
              })}
          </>
        )}
      </svg>
      <div className="xj-canvas-inline">
        <button
          type="button"
          aria-label={t(playing ? "stop" : "play")}
          onClick={() => {
            if (!playing) setTime(0);
            setPlaying(!playing);
          }}
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <input
          type="range"
          aria-label={t("preview")}
          min="0"
          max="1"
          step=".01"
          value={time}
          onChange={(e) => {
            setPlaying(false);
            setTime(Number(e.target.value));
          }}
        />
      </div>
      {editable && (
        <>
          <div className="xj-canvas-inline">
            {(["actor", "prop", "camera"] as const).map((k) => (
              <button
                type="button"
                key={k}
                onClick={() => add(k)}
                disabled={marks.length >= 30 || (k === "camera" && !!camera)}
              >
                <Plus size={12} />
                {t(k)}
              </button>
            ))}
          </div>
          {active && (
            <>
              <label>
                {t("position")}
                <select aria-label={t("position")} value={id} onChange={(e) => setSelected(e.target.value)}>
                  {marks.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="xj-canvas-inline">
                <button
                  type="button"
                  aria-pressed={time === 0}
                  onClick={() => {
                    setPlaying(false);
                    setTime(0);
                  }}
                >
                  {t("start")}
                </button>
                <button
                  type="button"
                  aria-pressed={time === 1}
                  onClick={() => {
                    setPlaying(false);
                    setTime(1);
                  }}
                >
                  {t("end")}
                </button>
                <button
                  type="button"
                  aria-label={t("remove")}
                  onClick={() => onChange(marks.filter((m) => m.id !== id))}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              <div className="xj-canvas-inline">
                {(["X", "Y"] as const).map((axis) => (
                  <label key={axis}>
                    {axis}
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={
                        active[
                          time < 0.5 ? (axis === "X" ? "startX" : "startY") : axis === "X" ? "endX" : "endY"
                        ]
                      }
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        if (Number.isFinite(n))
                          place(
                            axis === "X" ? n : active[time < 0.5 ? "startX" : "endX"],
                            axis === "Y" ? n : active[time < 0.5 ? "startY" : "endY"],
                          );
                      }}
                    />
                  </label>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
