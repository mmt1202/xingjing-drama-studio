import { useEffect, useId, useState, type ReactNode } from "react";
import { BookOpenText, Brain, ChevronDown, CirclePause, Globe, ScanText } from "lucide-react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import type { CreationStep } from "./creation-progress";

const zh = {
  excerpt: "原文 · {{detail}}", description: "当前描述 · {{detail}}", references: "已读取参考 · {{detail}}",
  title: "创作思路", starting: "正在准备这次创作", elapsed: "{{count}} 秒", context: "已读取「{{detail}}」的创作资料",
  research: "正在确定需要查证的资料", planning: "正在说明要查证的细节", search: "正在检索「{{detail}}」", read: "正在读取 {{detail}} 的资料",
  connecting: "正在向模型提交创作要求", thinking: "AI 正在思考", finalOnly: "当前模型将在完成后一次返回正文",
  searched: "检索「{{detail}}」", page: "读取 {{detail}} 的资料", writing: "正在撰写创作思路", answering: "正在写正文", partial: "本次连接已结束",
};
const en: typeof zh = {
  excerpt: "Source · {{detail}}", description: "Current description · {{detail}}", references: "Read references · {{detail}}",
  title: "Creative approach", starting: "Preparing this request", elapsed: "{{count}} s", context: "Read the creative material for “{{detail}}”",
  research: "Planning the source check", planning: "Outlining what to check", search: "Searching for “{{detail}}”", read: "Reading material from {{detail}}",
  connecting: "Sending the brief to the model", thinking: "The model is thinking", finalOnly: "This model returns the text when it finishes",
  searched: "Search for “{{detail}}”", page: "Read from {{detail}}", writing: "Writing the creative approach", answering: "Writing the reply", partial: "Connection ended",
};
const vi: typeof zh = {
  excerpt: "Trích đoạn · {{detail}}", description: "Mô tả hiện tại · {{detail}}", references: "Đã đọc tư liệu · {{detail}}",
  title: "Hướng sáng tác", starting: "Đang chuẩn bị yêu cầu", elapsed: "{{count}} giây", context: "Đã đọc tư liệu sáng tác cho “{{detail}}”",
  research: "Đang xác định tư liệu cần kiểm chứng", planning: "Đang nêu chi tiết cần kiểm chứng", search: "Đang tìm “{{detail}}”", read: "Đang đọc tư liệu từ {{detail}}",
  connecting: "Đang gửi yêu cầu đến mô hình", thinking: "AI đang suy nghĩ", finalOnly: "Mô hình này sẽ trả toàn bộ nội dung khi hoàn tất",
  searched: "Tìm “{{detail}}”", page: "Đọc tư liệu từ {{detail}}", writing: "Đang viết hướng sáng tác", answering: "Đang viết nội dung", partial: "Kết nối đã kết thúc",
};
for (const [locale, copy] of Object.entries({ zh, en, vi })) i18n.addResourceBundle(locale, "creationProgress", copy, true, false);

export function CreationProgress({ steps = [], approach, source, active, answering = false, partial = false, startedAt }: {
  steps?: CreationStep[]; approach?: string; source?: ReactNode; active: boolean; answering?: boolean;
  partial?: boolean; startedAt?: number;
}) {
  const { t } = useTranslation("creationProgress");
  const body = useId();
  const [expanded, setExpanded] = useState<boolean>();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active || startedAt === undefined) return;
    const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [active, startedAt]);
  const open = expanded ?? (active || partial);
  const latest = steps.at(-1);
  const status = partial ? t("partial") : answering ? t("answering") : approach ? t("writing")
    : latest ? t(latest.stage, { detail: latest.detail }) : t("starting");
  const sources = steps.filter(step => ["search", "read", "context", "excerpt", "description", "references", "planning"].includes(step.stage));

  return <div className="my-2 min-w-0 rounded-lg border-l-2 border-violet-400/60 bg-violet-400/[0.055] px-3 py-2">
    <button type="button" aria-expanded={open} aria-controls={body} onClick={() => setExpanded(!open)}
      className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded text-left text-sm font-semibold text-violet-200 focus-visible:outline-2 focus-visible:outline-violet-400">
      <Brain size={16} aria-hidden="true" />{t("title")}
      {active && startedAt !== undefined && <span aria-hidden="true" className="text-xs font-normal tabular-nums text-slate-400">{t("elapsed", { count: seconds })}</span>}
      <ChevronDown size={15} aria-hidden="true" className={"ml-auto shrink-0 " + (open ? "rotate-180" : "")}/>
    </button>
    <div id={body} hidden={!open} className="space-y-2.5 pb-1 pt-1 text-sm leading-6">
      {source}
      {sources.length > 0 && <ul className="space-y-1 text-xs text-slate-300">{sources.map((step, index) => {
        const Icon = step.stage === "search" ? Globe : BookOpenText;
        return <li key={index} className="flex items-start gap-2 break-words"><Icon size={14} aria-hidden="true" className="mt-1 shrink-0"/>
          <span>{step.stage === "planning" ? step.detail : t(step.stage === "search" ? "searched" : step.stage === "read" ? "page" : step.stage, { detail: step.detail })}</span></li>;
      })}</ul>}
      {approach && <div className="whitespace-pre-wrap break-words text-slate-200">{approach}
        {active && !answering && <span aria-hidden="true" className="ml-0.5 inline-block h-3.5 w-0.5 animate-pulse bg-violet-300 align-middle motion-reduce:animate-none"/>}</div>}
    </div>
    {(active || partial) && <span role="status" className="flex items-center gap-1.5 text-xs leading-5 text-slate-400">
      {active ? <ScanText size={13} aria-hidden="true"/> : <CirclePause size={13} aria-hidden="true"/>}{status}
    </span>}
  </div>;
}
