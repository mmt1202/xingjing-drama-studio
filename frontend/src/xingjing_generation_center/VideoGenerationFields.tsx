import type { GenerationService } from "./services";
import { useSubmissionTranslation } from "./submission-i18n";

interface Props {
  options: NonNullable<GenerationService["videoOptions"]>;
  parameters: string;
  disabled: boolean;
  framed: boolean;
  onChange: (parameters: string) => void;
}

export function VideoGenerationFields({ options, parameters, disabled, framed, onChange }: Props) {
  const { t } = useSubmissionTranslation();
  let values: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(parameters);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) values = parsed as Record<string, unknown>;
  } catch { /* The submission form reports invalid recovered parameters. */ }
  const change = (key: string, value: unknown) => {
    const updated = { ...values, [key]: value };
    if (key === "duration_seconds") delete updated.duration_ms;
    onChange(JSON.stringify(updated));
  };
  const field = "mt-2 block w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-slate-100";
  const duration = typeof values.duration_ms === "number" ? values.duration_ms / 1000 : values.duration_seconds;
  return <fieldset disabled={disabled} className="grid gap-4 sm:grid-cols-3">
    <legend className="mb-3 text-sm text-slate-300">{t("videoSettings")}</legend>
    <label className="text-sm">{t("videoDuration")}<select className={field} value={typeof duration === "number" ? duration : options.defaultDuration} onChange={(event) => change("duration_seconds", Number(event.target.value))}>
      {options.durations.map((seconds) => <option key={seconds} value={seconds}>{t("videoSeconds", { count: seconds })}</option>)}
    </select></label>
    <label className="text-sm">{t("videoResolution")}<select className={field} value={typeof values.resolution === "string" ? values.resolution.toLowerCase() : options.defaultResolution} onChange={(event) => change("resolution", event.target.value)}>
      {options.resolutions.map((resolution) => <option key={resolution} value={resolution}>{resolution.toUpperCase()}</option>)}
    </select></label>
    {framed ? <p className="self-end text-xs leading-6 text-slate-400">{t("videoFrameRatio")}</p> : <label className="text-sm">{t("videoRatio")}<select className={field} value={typeof values.aspect_ratio === "string" ? values.aspect_ratio : options.defaultAspectRatio} onChange={(event) => change("aspect_ratio", event.target.value)}>
      {options.aspectRatios.map((ratio) => <option key={ratio} value={ratio}>{ratio}</option>)}
    </select></label>}
    {options.audioSwitch ? <label className="flex items-center gap-2 text-sm sm:col-span-3"><input type="checkbox" checked={values.generate_audio !== false} onChange={(event) => change("generate_audio", event.target.checked)} />{t("videoAudio")}</label> : null}
  </fieldset>;
}
