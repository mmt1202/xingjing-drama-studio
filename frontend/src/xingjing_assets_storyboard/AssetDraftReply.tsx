import { BookOpenText, Check, FileText, MessageCircle } from "lucide-react";
import { CreationProgress } from "@/xingjing_ai/CreationProgress";
import { appendCreationStep, type CreationStep } from "@/xingjing_ai/creation-progress";
import { useAssetProfileTranslation } from "./asset-profile-i18n";
import type { AssetDraftEvent } from "./contracts";

export interface DraftActivity {
  phase: "requesting" | "recovering" | "reading" | "writing" | "replying" | "ready" | "interrupted" | "stillRunning";
  source?: { usedScript: boolean; excerpt?: string };
  reply?: string;
  startedAt?: number;
  steps?: CreationStep[];
  lastField?: string;
  fields: Record<string, string>;
}

export function receiveDraftEvent(current: DraftActivity, event: AssetDraftEvent): DraftActivity {
  switch (event.type) {
    case "activity":
      return { ...current, steps: appendCreationStep(current.steps, event.step) };
    case "sources":
      return { ...current, phase: "reading", source: { usedScript: event.usedScript, excerpt: event.excerpt } };
    case "writing":
      return { ...current, phase: "writing" };
    case "reply":
      return { ...current, reply: event.text };
    case "field":
      return { ...current, phase: "replying", lastField: event.key, fields: { ...current.fields, [event.key]: event.text } };
  }
}

export function AssetDraftReply({ activity, assetName, direction, sourceDescription, fieldKeys, fieldLabel }: {
  activity: DraftActivity; assetName: string; direction: string; sourceDescription?: string; fieldKeys: readonly string[]; fieldLabel: (key: string) => string;
}) {
  const { t } = useAssetProfileTranslation();
  const { phase, source, reply, fields } = activity;
  const active = ["requesting", "reading", "writing", "replying", "recovering"].includes(phase);
  const partial = phase === "interrupted" || phase === "stillRunning";
  const visibleFields = fieldKeys.filter((key) => fields[key]?.trim());
  const excerpt = source?.usedScript ? source.excerpt : sourceDescription;
  const body = <dl className="mt-2 space-y-2.5">{visibleFields.map(key => <div key={key}>
    <dt className="text-xs font-semibold text-violet-200">{fieldLabel(key)}</dt>
    <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-6 text-slate-100">{fields[key]}
      {active && activity.lastField === key && <span aria-hidden="true" className="ml-0.5 inline-block h-3.5 w-0.5 animate-pulse bg-violet-300 align-middle motion-reduce:animate-none"/>}</dd>
  </div>)}</dl>;
  return <section aria-label={t("replyTitle")} className="mt-4 min-w-0 rounded-xl border border-violet-300/20 bg-[#11131b] px-4 py-3.5">
    <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <h4 className="flex items-center gap-2 text-sm font-semibold text-violet-100">
        <MessageCircle aria-hidden="true" size={16} className="text-violet-300" />{t("replyTitle")}
      </h4>
      {(!active || phase === "recovering") && <span role="status" className="flex items-center gap-1.5 text-xs text-slate-300">
        {phase === "ready"
          ? <Check aria-hidden="true" size={13} className="text-emerald-300" />
          : <span aria-hidden="true" className={"size-1.5 rounded-full " + (phase === "interrupted" ? "bg-amber-300" : "bg-violet-300")} />}
        {t(phase)}
      </span>}
    </header>
    {direction && <p className="mt-3 border-l-2 border-violet-300/30 pl-2.5 text-xs leading-5 text-slate-300">
      <span className="mr-2 font-semibold">{t("yourDirection")}</span><span className="whitespace-pre-wrap break-words">{direction}</span>
    </p>}
    {(phase !== "recovering" || reply || source) && <CreationProgress key={activity.startedAt ?? "recovered"} active={active} partial={partial} answering={visibleFields.length > 0}
      startedAt={activity.startedAt} steps={activity.steps} approach={reply} source={source && <div className="text-xs leading-5 text-slate-300">
      <p className="flex items-start gap-2">
        {source.usedScript ? <BookOpenText aria-hidden="true" size={15} className="mt-0.5 shrink-0 text-violet-300" />
          : <FileText aria-hidden="true" size={15} className="mt-0.5 shrink-0 text-violet-300" />}
        <span className="break-words">{t(source.usedScript ? "sourceScript" : "sourceAsset", { name: assetName })}</span>
      </p>
      {excerpt && <blockquote className="mt-1.5 whitespace-pre-wrap break-words border-l border-slate-600 pl-3 text-slate-400">
        {excerpt.length > 200 ? excerpt.slice(0, 200) + "…" : excerpt}</blockquote>}
      {active && !visibleFields.length && <p className="mt-1.5">{t("draftScope", { fields: fieldKeys.filter(key => key !== "name").map(fieldLabel).join(t("fieldSeparator")) })}</p>}
    </div>}/>}
    {visibleFields.length > 0 && (phase === "ready"
      ? <details className="mt-3 border-t border-white/10 pt-3"><summary className="w-fit cursor-pointer text-sm font-semibold text-slate-200">{t("fullDraft")}</summary>{body}</details>
      : <div className="mt-3 border-t border-white/10 pt-3"><h5 className="text-sm font-semibold text-slate-100">{t("draftBody")}</h5>{body}</div>)}
  </section>;
}
