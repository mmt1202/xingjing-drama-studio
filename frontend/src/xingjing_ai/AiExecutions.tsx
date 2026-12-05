import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { getSessionEpoch } from "@/utils/auth";
import { aiApi, type AiRecord } from "./api";
import { useAiTranslation } from "./i18n";

interface Props {
  workspaceId: string;
  projectId: string;
  canAdopt: boolean;
  scriptId?: string;
  kind?: "script" | "rewrite";
  reveal?: number;
  onAdopt?: () => void;
}

export function AiScriptCandidates(props: Props & { scriptId: string }) {
  return <AiExecutions {...props} />;
}

export function AiExecutions(props: Props) {
  const { workspaceId, projectId, scriptId, kind } = props;
  return <ExecutionList key={JSON.stringify([getSessionEpoch(), workspaceId, projectId, scriptId, kind])} {...props} />;
}

function ExecutionList({ workspaceId, projectId, canAdopt, scriptId, kind, reveal = 0, onAdopt }: Props) {
  const { t, i18n } = useAiTranslation();
  const request = useMemo(() => aiApi(workspaceId), [workspaceId]);
  const [records, setRecords] = useState<AiRecord[]>();
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const list = useRef<HTMLDetailsElement>(null);
  const load = useCallback(async () => {
    const serial = ++latest.current;
    const filters = new URLSearchParams();
    if (scriptId) filters.set("scriptId", scriptId);
    if (kind) filters.set("taskKind", kind);
    try {
      const rows = await request<AiRecord[]>(`/projects/${encodeURIComponent(projectId)}/ai-executions${filters.size ? "?" + filters.toString() : ""}`);
      if (serial !== latest.current) return;
      setRecords(rows.filter(row => (!scriptId || row.candidate?.scriptId === scriptId) && (!kind || row.aiExecution.taskKind === kind)));
      setFeedback(previous => previous === "error" ? "" : previous);
    } catch { if (serial === latest.current) setFeedback("error"); }
  }, [request, projectId, scriptId, kind]);
  useEffect(() => {
    if (!reveal || !list.current) return;
    if (list.current.open) void load();
    else list.current.open = true;
  }, [reveal, load]);
  useEffect(() => {
    const done = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId?: string; projectId?: string; taskKind?: string }>).detail;
      if (list.current?.open && detail?.projectId === projectId && (!detail.workspaceId || detail.workspaceId === workspaceId)
        && (!kind || detail.taskKind === kind)) void load();
    };
    window.addEventListener("ai-execution-complete", done);
    return () => { window.removeEventListener("ai-execution-complete", done); };
  }, [workspaceId, projectId, kind, load]);

  async function adopt(record: AiRecord) {
    if (!canAdopt || !record.candidate || busy) return;
    setBusy(true);
    try {
      await request(`/projects/${encodeURIComponent(projectId)}/scripts/actions`, {
        action: "adoptAiCandidate", targetId: record.candidate.scriptId, payload: { executionId: record.aiExecution.id },
      }, "POST", { "If-Match": `"${record.candidate.revision}"`, "Idempotency-Key": `ai-adopt:${record.aiExecution.id}` });
      setFeedback(onAdopt ? "adoptedHere" : "adoptedHelp");
      await load();
      onAdopt?.();
    } catch (error) { setFeedback(error instanceof Error ? error.message : "error"); }
    finally { setBusy(false); }
  }

  return <details ref={list} className="xj-ai-history" onToggle={event => {
    if (event.target === event.currentTarget && event.currentTarget.open) void load();
  }}>
    <summary>{t(scriptId ? "scriptCandidates" : "records")}</summary>
    <p className="xj-ai-help">{t(scriptId ? "scriptCandidatesHelp" : "recordsHelp")}</p>
    <button type="button" onClick={() => void load()}><RefreshCw size={14} aria-hidden="true" />{t("refresh")}</button>
    {feedback && <p role="status">{t(feedback, { defaultValue: t("error") })}</p>}
    {!records && !feedback && <p role="status">{t("recordsLoading")}</p>}
    {records?.length === 0 && <p className="xj-ai-help">{t(scriptId ? "noScriptCandidates" : "noRecords")}</p>}
    {records?.map(record => <article className="xj-ai-record" key={record.aiExecution.id}>
      <div className="xj-ai-record-heading"><strong>{t(record.aiExecution.taskKind)} · {record.aiExecution.model?.label}</strong><span>{t(record.status, { defaultValue: record.status })}</span></div>
      <p className="xj-ai-help">{new Date(record.aiExecution.createdAt).toLocaleString(i18n.resolvedLanguage)} · {t(record.aiExecution.config.thinking)} / {t(record.aiExecution.config.effort)} · {t("search")} · {t(record.aiExecution.config.search)} · {t("version", { workspace: record.aiExecution.workspaceVersion, project: record.aiExecution.projectVersion })}</p>
      {record.calls.map((call, index) => <div key={index} className="xj-ai-help">
        {t("tokens")} · {call.inputTokens ?? t("unknown")} / {call.outputTokens ?? t("unknown")} · {t("reasoning")} · {call.reasoningTokens ?? t("unknown")} · {t("latency")} · {call.latencyMs == null ? t("unknown") : (call.latencyMs / 1000).toFixed(1) + " s"}
        {!!call.search?.citations?.length && <details><summary>{t("sources")}</summary>{call.search.citations.filter(c => /^https?:\/\//.test(c.url)).map(c => <p key={c.url}><a href={c.url} target="_blank" rel="noreferrer">{c.title || c.url}</a></p>)}</details>}
      </div>)}
      {record.candidate && <details><summary>{t("compare")}</summary>
        <div className="xj-ai-compare"><section><h4>{t("original")}</h4><pre>{record.candidate.original}</pre></section>
          <section><h4>{t("candidate")}</h4><pre>{record.candidate.content}</pre>{record.candidate.analysis && <div>
            <h4>{t("characters")}</h4>{record.candidate.analysis.characters.map(character => <p key={character.name}><strong>{character.name}</strong> · {character.description}</p>)}
            <h4>{t("locations")}</h4><p>{record.candidate.analysis.locations.join(" · ")}</p><h4>{t("props")}</h4><p>{record.candidate.analysis.props.join(" · ")}</p>
            <h4>{t("beats")}</h4>{record.candidate.analysis.story_beats.map((beat, index) => <p key={index}><strong>{beat.label}</strong> · {beat.summary}</p>)}
          </div>}</section></div>
        <p className="xj-ai-help">{t("adoptHelp")}</p>
        <button type="button" disabled={!canAdopt || busy || record.status === "adopted"} onClick={() => void adopt(record)}>{t("adopt")}</button>
      </details>}
    </article>)}
  </details>;
}
