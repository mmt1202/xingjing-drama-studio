import { useState, type ReactNode } from "react";
import { Check, Copy, FileText } from "lucide-react";
import type { ChatModelInput, CreativePreview } from "./api";
import { useCreativeText } from "./i18n";
import { useProductionInputText } from "./production-input-i18n";
import { inputRoles, useShotMediaText } from "@/xingjing_assets_storyboard/shot-media-i18n";
import { ContinuityFacts } from "@/xingjing_assets_storyboard/ShotContinuityPanel";

type Section = { label: string; text: string; displayText?: string; extra?: boolean; summaryOnly?: boolean };

function formatRequest(input: string) {
  try { return JSON.stringify(JSON.parse(input) as unknown, null, 2); }
  catch { return input; }
}

function RequestSections({ sections, children, primary }: { sections: Section[]; children?: ReactNode; primary?: Section }) {
  const { t } = useCreativeText();
  const [copiedText, setCopiedText] = useState("");
  const [copyFailed, setCopyFailed] = useState(false);
  const complete = (primary ? [primary, ...sections] : sections).map(({ label, text }) => `${label}\n${text}`).join("\n\n");
  const copied = !!complete && copiedText === complete;
  async function copy() {
    try {
      await navigator.clipboard.writeText(complete);
      setCopiedText(complete);
      setCopyFailed(false);
    } catch { setCopyFailed(true); }
  }
  return <>
    <div className="xj-request-toolbar">
      <h3><FileText size={17} aria-hidden="true"/>{t("inputDetails")}</h3>
      <button type="button" className="xj-creative-trigger" disabled={!complete} onClick={() => void copy()}>
        {copied ? <Check size={15} aria-hidden="true"/> : <Copy size={15} aria-hidden="true"/>}{t(copied ? "copied" : "copyInput")}
      </button>
    </div>
    {copyFailed && <p role="status" className="xj-creative-muted">{t("copyFailed")}</p>}
    {children}
    {sections.filter(({ summaryOnly }) => !summaryOnly).map(({ label, text, displayText, extra }) => extra
      ? <details key={label} className="xj-request-section"><summary>{label}</summary><pre>{displayText ?? text}</pre></details>
      : <section key={label} className="xj-request-section"><h4>{label}</h4><pre>{displayText ?? text}</pre></section>)}
  </>;
}

export function ConversationInputs({ input }: { input?: ChatModelInput }) {
  const { t } = useCreativeText();
  if (!input || input.kind === "local") return <p className="xj-creative-empty-input">{t(input ? "localInput" : "historicalInput")}</p>;
  const references = input.references.map(item => {
    const times = item.frameTimes?.map(seconds => `${seconds}s`).join(", ");
    return [item.fileName, times].filter(Boolean).join(" · ");
  });
  const sections = [
    { label: t("replyModel"), text: input.model ?? "" },
    { label: t("chatRequest"), text: input.prompt, displayText: formatRequest(input.prompt) },
    { label: t("systemInstruction"), text: input.systemPrompt },
    { label: t("references"), text: references.join("\n") },
    { label: t("settings"), text: typeof input.maxOutputTokens === "number" ? `max_output_tokens: ${input.maxOutputTokens}` : "" },
    { label: t("responseFormat"), text: input.responseSchema ? JSON.stringify(input.responseSchema, null, 2) : "", extra: true },
  ].filter(section => !!section.text);
  return <RequestSections sections={sections}/>;
}

export function ProductionInputs({ preview, prompt, editable, onChange, onOutputAspectRatioChange, promptFirst, compact, referencePreview }: {
  preview: CreativePreview; prompt: string; editable: boolean; onChange: (value: string) => void;
  onOutputAspectRatioChange?: (value: string) => void;
  promptFirst?: boolean; compact?: boolean; referencePreview?: ReactNode;
}) {
  const { t } = useCreativeText();
  const { t: input } = useProductionInputText();
  const { t: mediaInput } = useShotMediaText();
  const trace = preview.trace;
  const references = trace?.references ?? preview.references ?? [];
  const sources = trace?.sources ?? preview.sources ?? [];
  const continuity = trace?.continuity ?? preview.continuity ?? [];
  const effective = trace?.effectivePrompt;
  const effectivePrompt = !preview.outputAspectRatio && effective && trace?.prompt && prompt !== trace.prompt && effective.startsWith(trace.prompt)
    ? prompt + effective.slice(trace.prompt.length)
    : effective && prompt === trace?.prompt ? effective : undefined;
  const media = trace?.kind === "image" || trace?.kind === "video";
  const settings = trace?.settings ?? {};
  const technicalSettings = Object.entries(settings).map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(", ") : String(value)}`).join("\n");
  const ratio = preview.outputAspectRatio ?? (typeof settings.aspect_ratio === "string" ? settings.aspect_ratio : undefined);
  const sizes = [...new Set([preview.outputAspectRatio, ...(preview.supportedOutputAspectRatios ?? [])].filter((value): value is string => !!value))];
  const duration = settings.duration_seconds ?? (typeof settings.duration_ms === "number" ? settings.duration_ms / 1000 : undefined);
  const outputFacts = [
    { label: input("size"), value: settings.size ?? settings.image_size ?? settings.resolution },
    { label: input("count"), value: settings.candidate_count },
    { label: input("duration"), value: typeof duration === "number" ? input("seconds", { value: duration }) : duration },
  ].filter(({ value }) => typeof value === "string" || typeof value === "number");
  const conflict = preview.aspectRatioConflict;
  const conflictNotice = conflict && <p role="alert" className="xj-output-conflict">{input("conflict", { ratios: conflict.promptRatios.join(" / "), output: conflict.outputRatio })}</p>;
  const formatReference = (reference: (typeof references)[number]) => {
    const role = reference.role;
    const usage = role && ["character", "scene", "prop", "attachment", "candidate"].includes(role) ? input(role)
      : role && inputRoles.some(value => value === role) ? mediaInput(role) : role;
    const category = reference.artworkKind && ["image_generation", "character_turnaround", "character_expressions"].includes(reference.artworkKind) ? input(reference.artworkKind) : undefined;
    return [reference.name || reference.mediaType, category, usage, reference.sourceName && input("reuseSource", { name: reference.sourceName }),
      reference.version == null ? undefined : input("version", { version: reference.version })].filter(Boolean).join(" · ");
  };
  const extras = [
    { label: t("effectivePrompt"), text: effectivePrompt && effectivePrompt !== prompt ? effectivePrompt : "" },
    { label: t("systemInstruction"), text: trace?.systemPrompt ?? preview.systemPrompt ?? "" },
    { label: t("negative"), text: trace?.negativePrompt ?? preview.negativePrompt ?? "" },
    { label: t("sources"), text: sources.join("\n") },
    { label: media ? input("sent") : t("references"), text: references.map(formatReference).join("\n"), ...(media ? { summaryOnly: true } : {}) },
    { label: input("continuity"), text: continuity.map(fact => [fact.subject, fact.attribute, fact.value, fact.shotNumber, fact.evidence].filter(Boolean).join(" · ")).join("\n"), summaryOnly: true },
    { label: t("settings"), text: technicalSettings, extra: media },
    { label: t("responseFormat"), text: trace?.responseSchema ? JSON.stringify(trace.responseSchema, null, 2) : "", extra: true },
  ].filter(section => !!section.text);
  const detailSummary = compact ? [references.length > 0 && input("referenceCount", { count: references.length }), ratio].filter(Boolean).join(" · ") : undefined;
  return <ProductionEditor prompt={prompt} editable={editable} onChange={onChange} extras={extras} platform={trace?.stage === "platform"}
    promptFirst={promptFirst} detailSummary={detailSummary} conflictNotice={compact ? conflictNotice : undefined}>
    {referencePreview}
    {media && <>
      {!!continuity.length && <section className="xj-request-section"><h4>{input("continuity")}</h4><ContinuityFacts facts={continuity}/></section>}
      <section className="xj-request-section xj-output-settings">
        <h4>{input("summary")}</h4>
        <div className="xj-output-facts">
          {ratio && <label><span>{input("ratio")}</span>
            {onOutputAspectRatioChange && sizes.length > 1
              ? <select value={ratio} disabled={!editable} onChange={event => onOutputAspectRatioChange(event.target.value)}>
                {sizes.map(value => <option key={value} value={value}>{value}</option>)}
              </select> : <strong>{ratio}</strong>}
          </label>}
          {outputFacts.map(({ label, value }) => <div key={label}><span>{label}</span><strong>{String(value)}</strong></div>)}
        </div>
        {!compact && conflictNotice}
      </section>
      <section className="xj-request-section xj-output-references">
        <h4>{input("sent")}</h4>
        {references.length ? <ul>{references.map((reference, index) => <li key={reference.id ?? index}>{formatReference(reference)}</li>)}</ul>
          : <p>{input("noReferences")}</p>}
      </section>
      {trace?.edit && <section className="xj-request-section"><h4>{mediaInput("source")}</h4>
        <p>{mediaInput(({ variant: "variant", region: "region", first_frame: "firstFrame", first_last: "lastFrame", extend: "extend", replacement: "replace" })[trace.edit.kind])}
          {trace.edit.rectangle && " · " + trace.edit.rectangle.map(value => value / 100 + "%").join(" / ")}
          {trace.edit.startMs != null && trace.edit.endMs != null && ` · ${trace.edit.startMs / 1000}–${trace.edit.endMs / 1000} s`}</p>
        {trace.edit.preserve && <p>{mediaInput("preserve")} · {trace.edit.preserve}</p>}</section>}
    </>}
  </ProductionEditor>;
}

function ProductionEditor({ prompt, editable, onChange, extras, platform, promptFirst, detailSummary, conflictNotice, children }: {
  prompt: string; editable: boolean; onChange: (value: string) => void; extras: Section[]; platform: boolean; children?: ReactNode;
  promptFirst?: boolean; detailSummary?: string; conflictNotice?: ReactNode;
}) {
  const { t } = useCreativeText();
  const { t: input } = useProductionInputText();
  const compact = detailSummary !== undefined;
  const editor = <div className="xj-request-section xj-request-editor">
    <label>{compact ? input("generationPrompt") : t("prompt")}<textarea rows={promptFirst ? 5 : 11} value={prompt} readOnly={!editable} onChange={event => onChange(event.target.value)}/></label>
    {platform && <p className="xj-creative-muted">{t("platformInput")}</p>}
  </div>;
  const sections = <RequestSections sections={extras} primary={{ label: t("prompt"), text: prompt }}>
    {!compact && promptFirst && editor}
    {children}
    {!compact && !promptFirst && editor}
  </RequestSections>;
  if (!compact) return sections;
  return <>
    {editor}
    {conflictNotice}
    <details className="xj-shot-input-details" open={!!conflictNotice}>
      <summary>{input("reviewDetails")}<span>{detailSummary}</span></summary>
      <div>{sections}</div>
    </details>
  </>;
}
