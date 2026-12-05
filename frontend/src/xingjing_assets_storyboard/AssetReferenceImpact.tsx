import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, Clapperboard, RefreshCw } from "lucide-react";
import { getSessionEpoch } from "@/utils/auth";
import { AiActionSettings, useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import { generationQuote } from "@/xingjing_generation_center/services";
import { shotModelTarget } from "./batch-media-plan";
import type { AssetItem, AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";
import { clearProductionDraft, readProductionDraft, writeProductionDraft, type DraftSlot } from "./draft-state";
import { VisualPreview } from "./ShotVisuals";
import { pendingImpact, submitImpact, type ImpactOffer, type ImpactOutcome, type ImpactRow, type ReferenceImpact } from "./reference-impact";
import { useImpactText } from "./reference-impact-i18n";
import { inputRoles, useShotMediaText } from "./shot-media-i18n";
import { useDraftProtection } from "./useDraftProtection";
import "./reference-impact.css";

interface Props { api: AssetsStoryboardPort; asset: AssetItem; scope: WorkspaceProjectScope; canGenerate: boolean;
  onOpenShot?: (row: Pick<ImpactRow, "boardId" | "shotId" | "episodeId">) => void }

function RowPrice({ api, scope, row, onOffer, busy }: Pick<Props, "api" | "scope"> & {
  row: ImpactRow; busy: boolean; onOffer: (offer: ImpactOffer | undefined, id: string) => void;
}) {
  const { t, i18n } = useImpactText();
  const { workspaceId, projectId } = scope;
  const target = shotModelTarget({ id: row.shotId, storyboardId: row.boardId, episodeId: row.episodeId }, scope);
  const choice = useActionAiOptions(workspaceId, projectId, row.mediaType, target);
  const { value, readiness, consume } = choice;
  const [loaded, setLoaded] = useState<{ key: string; offer?: ImpactOffer }>();
  const key = JSON.stringify([row.taskId, row.capability, choice.readiness, choice.value, workspaceId, projectId]);
  const service = loaded?.key === key ? loaded.offer?.service : undefined;
  useEffect(() => {
    onOffer(undefined, row.taskId);
    if (readiness !== "ready" || !api.getGenerationServices || !projectId) return;
    const controller = new AbortController();
    void api.getGenerationServices({ workspaceId, projectId }, [row.capability], controller.signal, row.mediaType, value.model)
      .then(list => {
        if (controller.signal.aborted) return;
        const item = list.find(s => s.capability === row.capability);
        const offer = item && generationQuote(item) && item.acceptsReferences ? { service: item, options: value, consume: () => consume(value) } : undefined;
        setLoaded({ key, offer }); onOffer(offer, row.taskId);
      }).catch(() => { if (!controller.signal.aborted) setLoaded({ key }); });
    return () => controller.abort();
  }, [api, workspaceId, projectId, row.capability, row.mediaType, row.taskId, key, value, consume, readiness, onOffer]);
  const quote = generationQuote(service);
  const amount = (minor: number) => new Intl.NumberFormat(i18n.resolvedLanguage, { style: "currency", currency: quote?.currency }).format(minor / 100);
  return <div className="xj-impact-price"><AiActionSettings workspaceId={workspaceId} projectId={projectId} kind={row.mediaType} scopeKey={choice.key}
    label={row.shotNo} value={choice.value} onChange={choice.setValue} disabled={busy}/>
    <small>{quote ? [service?.model, t("price", { hold: amount(quote.estimatedMinor) }), quote.successfulOutputMinor != null && t("charge", { charge: amount(quote.successfulOutputMinor) })].filter(Boolean).join(" · ")
      : t(loaded?.key === key || choice.readiness === "error" ? "priceUnavailable" : "quoteLoading")}</small></div>;
}

function CandidateHistory({ row, scope }: { row: ImpactRow; scope: WorkspaceProjectScope }) {
  const { t } = useImpactText();
  const [open, setOpen] = useState(false);
  const count = row.history.reduce((n, run) => n + run.outputIds.length, 0);
  return <details onToggle={e => setOpen(e.currentTarget.open)}><summary>{t("history", { n: count })}</summary>
    {open && <div className="xj-impact-history">{row.history.flatMap(run => run.outputIds.map(id => <figure key={id}>
      <VisualPreview scope={scope} source={`/api/v1/generation-assets/${encodeURIComponent(id)}/content?projectId=${encodeURIComponent(scope.projectId ?? "")}`}
        label={`${row.shotNo} · ${t(row.mediaType)}`}/>
      <figcaption>{[run.oldVersion != null && t("from", { n: run.oldVersion }), run.model, row.selectedId === id && t("adopted")].filter(Boolean).join(" · ")}</figcaption>
    </figure>))}</div>}</details>;
}

function selectionKey(row: ImpactRow) {
  return JSON.stringify([row.taskId, row.recipe?.inputs.map(input => [input.id, input.versionId, input.mediaDigest, input.role])]);
}

function ImpactList({ api, scope, asset, canGenerate, report, refresh, onOpenShot, selectionSlot }: Props & {
  report: ReferenceImpact; refresh: () => void; selectionSlot: DraftSlot;
}) {
  const { t, i18n } = useImpactText();
  const { t: media } = useShotMediaText();
  const [selected, setSelected] = useState(() => {
    const saved = readProductionDraft(selectionSlot, (value): value is string[] => Array.isArray(value) && value.every(id => typeof id === "string"));
    const previous = new Set(saved?.sourceVersion === report.assetVersionId ? saved.value : []);
    return new Set(report.rows.filter(row => row.state === "changed" && previous.has(selectionKey(row))).map(row => row.taskId));
  });
  useEffect(() => {
    const keys = report.rows.filter(row => row.state === "changed" && selected.has(row.taskId)).map(selectionKey);
    if (keys.length) writeProductionDraft(selectionSlot, report.assetVersionId, keys);
    else clearProductionDraft(selectionSlot);
  }, [report, selected, selectionSlot]);
  const [offers, setOffers] = useState<Record<string, ImpactOffer | undefined>>({});
  const [results, setResults] = useState<Record<string, ImpactOutcome>>({});
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const operation = useRef<AbortController | undefined>(undefined);
  const busy = !!progress;
  useDraftProtection(busy);
  useEffect(() => () => operation.current?.abort(), []);
  const setOffer = useCallback((offer: ImpactOffer | undefined, id: string) => setOffers(prior => {
    if (prior[id] === offer) return prior;
    return { ...prior, [id]: offer };
  }), []);
  const rows = useMemo(() => [...report.rows].sort((a, b) => a.episodeId.localeCompare(b.episodeId, i18n.resolvedLanguage, { numeric: true })
    || a.sequence - b.sequence || a.mediaType.localeCompare(b.mediaType)), [report, i18n.resolvedLanguage]);
  const checked = canGenerate ? rows.filter(row => selected.has(row.taskId) && results[row.taskId] !== "accepted" && row.state === "changed") : [];
  const canRun = !!checked.length && checked.every(row => offers[row.taskId] || pendingImpact(scope, asset.id, row));
  const totals = new Map<string, { hold: number; charge: number; known: number; unknown: number }>();
  for (const row of checked) {
    const quote = generationQuote(offers[row.taskId]?.service);
    if (!quote) continue;
    const sum = totals.get(quote.currency) ?? { hold: 0, charge: 0, known: 0, unknown: 0 };
    sum.hold += quote.estimatedMinor;
    if (quote.successfulOutputMinor == null) sum.unknown++;
    else { sum.charge += quote.successfulOutputMinor; sum.known++; }
    totals.set(quote.currency, sum);
  }
  async function run(targets: ImpactRow[]) {
    if (operation.current || !canGenerate || !targets.length) return;
    const controller = new AbortController(); operation.current = controller;
    setProgress({ done: 0, total: targets.length });
    try {
      for (const [i, row] of targets.entries()) {
        const result = await submitImpact(api, scope, asset.id, report.assetVersionId, row, offers[row.taskId], controller.signal);
        if (controller.signal.aborted) return;
        setResults(current => ({ ...current, [row.taskId]: result }));
        if (result === "accepted") setSelected(prior => { const next = new Set(prior); next.delete(row.taskId); return next; });
        setProgress({ done: i + 1, total: targets.length });
      }
    } finally { operation.current = undefined; if (!controller.signal.aborted) setProgress(undefined); }
  }
  return <div className="xj-impact-list">
    <div className="xj-impact-summary"><span>{rows.length ? t("summary", { total: rows.length, changed: rows.filter(r => r.state === "changed").length }) : t("empty")}</span>
      <button type="button" disabled={busy} onClick={refresh}><RefreshCw size={14}/>{t("refresh")}</button></div>
    {rows.map(row => {
      const result = results[row.taskId], pending = pendingImpact(scope, asset.id, row);
      const action = canGenerate && row.state === "changed" && result !== "accepted";
      const title = [t("episode", { n: row.episodeId }), row.shotNo, t(row.mediaType)].join(" · ");
      const role = inputRoles.find(role => role === row.role);
      return <article key={row.taskId}>
        <div className="xj-impact-line"><label>{action && <input type="checkbox" disabled={busy} checked={selected.has(row.taskId)}
          onChange={e => { const checked = e.target.checked; setSelected(prior => { const next = new Set(prior); if (checked) next.add(row.taskId); else next.delete(row.taskId); return next; }); }}/>}
          <strong>{title}</strong></label><small>{t(result ?? (row.state === "current" && !row.outputIds.includes(row.selectedId ?? "") ? "awaitingAdoption" : row.state))}</small></div>
        <p>{[t(row.relation), role && media(role), row.oldVersion != null && t("from", { n: row.oldVersion }), row.newVersion != null && t("to", { n: row.newVersion })].filter(Boolean).join(" · ")}</p>
        <CandidateHistory row={row} scope={scope}/>
        {onOpenShot && <div className="xj-impact-links"><button type="button" disabled={busy} onClick={() => onOpenShot(row)}>{t("openShot")}</button>
          {row.state === "parent" && row.upstream.filter(parent => parent.boardId !== row.boardId || parent.shotId !== row.shotId).map(parent =>
            <button key={parent.shotId} type="button" disabled={busy} onClick={() => onOpenShot(parent)}>{t("openSource", { name: parent.shotNo })}</button>)}</div>}
        {selected.has(row.taskId) && action && <><RowPrice api={api} scope={scope} row={row} onOffer={setOffer} busy={busy}/>
          <details><summary>{t("detail")}</summary><p className="xj-impact-prompt">{row.recipe?.approvedPrompt}</p></details></>}
        {pending && canGenerate && <button type="button" disabled={busy} onClick={() => void run([row])}>{t("recover")}</button>}
      </article>;
    })}
    {report.unknownShots > 0 && <p>{t("missing", { n: report.unknownShots })}</p>}
    {rows.some(row => row.state === "changed") && <footer><p>{t(canGenerate ? "preserve" : "denied")}</p>
      {[...totals].map(([currency, sum]) => {
        const money = (minor: number) => new Intl.NumberFormat(i18n.resolvedLanguage, { style: "currency", currency }).format(minor / 100);
        return <small key={currency}>{t("total", { amount: money(sum.hold) })} · {t(sum.unknown ? (sum.known ? "partialCharge" : "pendingCharge") : "totalCharge", { amount: money(sum.charge), n: sum.unknown })}</small>;
      })}
      {progress && <span role="status">{t("progress", progress)}</span>}
      {canGenerate && <button type="button" className="xj-board-primary" disabled={busy || !canRun} onClick={() => void run(checked)}>{t("run", { n: checked.length })}</button>}</footer>}
  </div>;
}

export function AssetReferenceImpact(props: Props) {
  const epoch = getSessionEpoch();
  const key = JSON.stringify(["reference-impact-panel", epoch, props.scope.workspaceId, props.scope.projectId, props.asset.id]);
  const slot = useMemo(() => ({ epoch, key }), [epoch, key]);
  return <AssetImpactPanel key={key} {...props} slot={slot}/>;
}

function AssetImpactPanel({ slot, ...props }: Props & { slot: DraftSlot }) {
  const { api, scope, asset } = props;
  const { t } = useImpactText();
  const id = useId();
  const [open, setOpen] = useState(() => !!readProductionDraft(slot, (value): value is true => value === true));
  const selectionSlot = useMemo(() => ({ epoch: slot.epoch, key: `${slot.key}:selection` }), [slot]);
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; report?: ReferenceImpact }>();
  const { workspaceId, projectId } = scope;
  const key = JSON.stringify([revision, workspaceId, projectId, asset.id, asset.currentVersionId]);
  useEffect(() => {
    if (!open || !api.getReferenceImpact || !projectId) return;
    const controller = new AbortController();
    void api.getReferenceImpact({ workspaceId, projectId }, asset.id, controller.signal)
      .then(report => { if (!controller.signal.aborted) setLoaded({ key, report }); })
      .catch(() => { if (!controller.signal.aborted) setLoaded({ key }); });
    return () => controller.abort();
  }, [api, open, key, workspaceId, projectId, asset.id]);
  function toggle() {
    if (open) clearProductionDraft(slot);
    else { writeProductionDraft(slot, "", true); setRevision(value => value + 1); }
    setOpen(!open);
  }
  return <section className="xj-reference-impact"><button type="button" aria-controls={id} aria-expanded={open} className="xj-impact-toggle" onClick={toggle}>
    <Clapperboard size={17}/><strong>{t("title")}</strong><span>{t(open ? "close" : "show")}</span><ChevronDown size={15}/></button>
    {open && <div id={id}>{loaded?.key !== key ? <p role="status">{t("loading")}</p> : loaded.report
      ? <ImpactList key={key} {...props} report={loaded.report} selectionSlot={selectionSlot} refresh={() => setRevision(n => n + 1)}/>
      : <p role="alert">{t("unavailable")} <button type="button" onClick={() => setRevision(n => n + 1)}>{t("refresh")}</button></p>}</div>}</section>;
}
