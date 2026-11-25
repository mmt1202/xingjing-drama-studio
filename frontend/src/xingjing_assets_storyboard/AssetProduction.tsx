import { useEffect, useRef, useState } from "react";
import { BookOpenText, Box, Check, Image, Palette, Sparkles } from "lucide-react";
import { useProductionText } from "./production-i18n";
import { profileDetails } from "./asset-profile-i18n";
import { useAssetImageModels } from "./asset-image-models";
import { artDirectionTitle } from "./ArtDirection";
import { AssetsStoryboardApiError } from "./api";
import type {
  AssetItem,
  AssetsStoryboardPort,
  LibraryProduction,
  ProjectArtDirection,
  ProductionStep,
  WorkspaceProjectScope,
} from "./contracts";

type ApiProps = { api: AssetsStoryboardPort; scope: WorkspaceProjectScope };
const steps: ProductionStep[] = ["profile", "reference", "turnaround"];
const icons = { profile: BookOpenText, reference: Image, turnaround: Box };
const active = new Set(["queued", "running", "publishing", "retrying", "cancelling", "checking"]);
export function missingProfile(asset: AssetItem) {
  return [asset.description, ...profileDetails[asset.type].map((field) => asset.metadata[field])].filter(
    (value) => typeof value !== "string" || !value.trim(),
  ).length;
}
function hasImage(asset: AssetItem) {
  return Boolean(asset.metadata.generatedAssetId && asset.metadata.generatedMediaType === "image");
}

export function usePageProduction(
  api: AssetsStoryboardPort,
  scope: WorkspaceProjectScope,
  assets: readonly AssetItem[],
  refresh: number,
  onRefresh: () => void,
) {
  const pageKey = JSON.stringify(assets.map((asset) => [asset.id, asset.projectId]));
  const [page, setPage] = useState<{ key: string; data?: Record<string, LibraryProduction>; error?: boolean }>();
  const refreshPage = useRef(onRefresh);
  useEffect(() => {
    refreshPage.current = onRefresh;
  }, [onRefresh]);
  useEffect(() => {
    if (!api.getLibraryProduction || !scope.projectId || !assets.length) return;
    const controller = new AbortController();
    let timer: number;
    let previous: Record<string, LibraryProduction> | undefined;
    const ids = assets.map((asset) => asset.id);
    async function read() {
      try {
        const data = await api.getLibraryProduction!(scope, ids, controller.signal);
        if (controller.signal.aborted) return;
        const changed =
          previous &&
          ids.some(
            (id) =>
              previous?.[id]?.order?.state === "active" &&
              (data[id]?.order?.state !== "active" || previous[id]?.order?.step !== data[id]?.order?.step),
          );
        previous = data;
        setPage({ key: pageKey, data });
        if (changed) refreshPage.current();
      } catch {
        if (!controller.signal.aborted) setPage({ key: pageKey, error: true });
      }
      if (!controller.signal.aborted) {
        const working = Object.values(previous ?? {}).some(
          (p) =>
            p.order?.state === "active" ||
            active.has(p.reference?.state ?? "") ||
            active.has(p.turnaround?.state ?? ""),
        );
        timer = window.setTimeout(() => void read(), working ? 4000 : 20000);
      }
    }
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [api, scope, pageKey, assets, refresh]);
  return page?.key === pageKey ? page : undefined;
}

function imageLabel(
  asset: AssetItem,
  phase: "reference" | "turnaround",
  progress?: LibraryProduction,
  known?: boolean,
  failed?: boolean,
) {
  const latest = progress?.[phase];
  const status = latest?.state;
  if (status === "checking") return "checking";
  if (status === "waiting_stopped") return "stopped";
  if (status && active.has(status)) return status === "queued" ? "pending" : "running";
  const current = asset.versions.find((v) => v.id === asset.currentVersionId);
  if (hasImage(asset) && (phase === "reference" || current?.imageCapability === "character_turnaround"))
    return "adopted";
  if (status === "succeeded" && (latest?.outputId || latest?.hasOutput))
    return latest.source === asset.currentVersionId ? "ready" : "earlier";
  if (status) return "failed";
  return known ? "notMade" : failed ? "statusError" : "loadingProgress";
}

export function AssetProductionStatus({
  asset,
  progress,
  known,
  failed,
  scope,
}: {
  asset: AssetItem;
  progress?: LibraryProduction;
  known: boolean;
  failed?: boolean;
  scope: WorkspaceProjectScope;
}) {
  const { t } = useProductionText();
  const missing = missingProfile(asset);
  const order = progress?.order;
  const failure =
    order?.reason === "REFERENCE_REQUIRED"
      ? "needReference"
      : order?.reason === "GENERATION_INSUFFICIENT_CREDITS"
        ? "credit"
        : order?.reason?.includes("CONFLICT")
          ? "changed"
          : order?.reason === "WAITING_STOPPED"
            ? "stopped"
            : "failed";
  return (
    <div className="xj-production-badges" aria-label={t("progress")}>
      <span data-tone={missing ? undefined : "good"}>
        <BookOpenText size={13} />
        {t("profileData")} · {t(missing ? "missing" : "complete", { count: missing })}
      </span>
      {scope.projectId &&
        asset.type !== "voice" &&
        (asset.type === "character" ? (["reference", "turnaround"] as const) : (["reference"] as const)).map(
          (phase) => {
            const Icon = icons[phase];
            const key = imageLabel(asset, phase, progress, known, failed);
            const taskId = progress?.[phase]?.taskId;
            const params = new URLSearchParams();
            if (taskId) params.set("taskId", taskId);
            if (scope.episodeId) params.set("episodeId", scope.episodeId);
            const body = (
              <>
                <Icon size={13} />
                {t(phase)} · {t(key)}
              </>
            );
            const tone = ["adopted", "ready", "earlier"].includes(key)
              ? "good"
              : ["running", "pending", "checking"].includes(key)
                ? "work"
                : undefined;
            return (
              <span key={phase} data-tone={tone}>
                {taskId ? (
                  <a
                    href={`/app/workspaces/${encodeURIComponent(scope.workspaceId)}/projects/${encodeURIComponent(scope.projectId!)}/tasks?${params}`}
                    aria-label={t("record", { name: asset.name, kind: t(phase), state: t(key) })}
                  >
                    {body}
                  </a>
                ) : (
                  body
                )}
              </span>
            );
          },
        )}
      {order && order.state !== "done" && (
        <span data-tone={order.state === "failed" ? "warn" : "work"}>
          {t(order.step)} · {t(order.state === "failed" ? failure : "running")}
        </span>
      )}
    </div>
  );
}

export function BatchProduction({
  api,
  scope,
  assets,
  style,
  onEditStyle,
  onReloadStyle,
  onBusy,
  onQueued,
}: ApiProps & {
  assets: readonly AssetItem[];
  style?: ProjectArtDirection;
  onEditStyle?: () => void;
  onReloadStyle: () => void;
  onBusy: (busy: boolean) => void;
  onQueued: () => void;
}) {
  const { t, i18n } = useProductionText();
  const canGenerate = style?.canGenerate === true;
  const [chosen, setChosen] = useState<ProductionStep[]>(["profile"]);
  const [redraw, setRedraw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState({ accepted: 0, skipped: 0 });
  const [error, setError] = useState(false);
  const [conflictStyle, setConflictStyle] = useState<string>();
  const plans = useRef<{ id: string; items: readonly AssetItem[] }[] | null>(null);
  const lock = useRef(false);
  const [finished, setFinished] = useState(false);
  const [started, setStarted] = useState(false);
  const models = useAssetImageModels(api, scope.workspaceId, scope.projectId);
  const needsReference = (asset: AssetItem) => asset.type !== "voice" && (redraw || !hasImage(asset));
  const needsSheet = (asset: AssetItem) =>
    asset.type === "character" &&
    (chosen.includes("reference") || hasImage(asset)) &&
    (redraw ||
      !asset.versions.some((v) => v.id === asset.currentVersionId && v.imageCapability === "character_turnaround"));
  const counts = {
    profile: assets.filter((asset) => missingProfile(asset) > 0).length,
    reference: assets.filter(needsReference).length,
    turnaround: assets.filter(needsSheet).length,
  };
  const can = (step: ProductionStep) => {
    if (step === "profile") return counts.profile > 0;
    return canGenerate && (step === "reference" ? counts.reference > 0 : assets.some((a) => a.type === "character"));
  };
  const offerList = (["reference", "turnaround"] as const)
    .filter((p) => chosen.includes(p) && counts[p] > 0)
    .map((p) => ({ n: counts[p], capability: p === "reference" ? "image_generation" : "character_turnaround" }));
  const available = offerList.every(({ capability }) => models.supports(capability));
  const amounts = new Map<string, number>();
  for (const { n, capability } of offerList) {
    const offer = models.offer(capability);
    if (offer?.currency && offer.estimatedMinor != null)
      amounts.set(offer.currency, (amounts.get(offer.currency) ?? 0) + n * offer.estimatedMinor);
  }
  const money = Array.from(amounts, ([currency, cents]) =>
    new Intl.NumberFormat(i18n.resolvedLanguage, { style: "currency", currency }).format(cents / 100),
  ).join(" + ");
  async function submit() {
    if (lock.current || !api.startLibraryProduction || !available || style === undefined) return;
    lock.current = true;
    setBusy(true);
    onBusy(true);
    setError(false);
    setConflictStyle(undefined);
    if (!plans.current) {
      const eligible = assets.filter(
        (a) =>
          (chosen.includes("profile") && missingProfile(a)) ||
          (chosen.includes("reference") && needsReference(a)) ||
          (chosen.includes("turnaround") && needsSheet(a)),
      );
      plans.current = [];
      setStarted(true);
      for (let i = 0; i < eligible.length; i += 100)
        plans.current.push({ id: crypto.randomUUID(), items: eligible.slice(i, i + 100) });
      setReceipt({ accepted: 0, skipped: assets.length - eligible.length });
    }
    try {
      while (plans.current.length) {
        const part = plans.current[0];
        const res = await api.startLibraryProduction(scope, {
          runId: part.id,
          steps: steps.filter((s) => chosen.includes(s)),
          style: style.style,
          redraw: redraw && chosen.some((s) => s !== "profile"),
          sources: Object.fromEntries(part.items.map((a) => [a.id, a.currentVersionId!])),
        });
        plans.current.shift();
        setReceipt((r) => ({ accepted: r.accepted + res.accepted, skipped: r.skipped + res.skipped }));
      }
      setFinished(true);
    } catch (cause) {
      if (cause instanceof AssetsStoryboardApiError && cause.code === "PROJECT_STYLE_CHANGED") {
        setConflictStyle(style.style);
        onReloadStyle();
      } else setError(true);
    } finally {
      lock.current = false;
      setBusy(false);
      onBusy(false);
      onQueued();
    }
  }
  return (
    <div className="xj-permission-body xj-recipe">
      <h3>{t("recipe")}</h3>
      <p>{t("recipeInfo")}</p>
      <dl className="xj-recipe-direction">
        <dt>
          <Palette size={15} />
          {t("style")}
          {onEditStyle && !started && (
            <button type="button" className="xj-lib-textbtn" onClick={onEditStyle}>
              {t("switchArt")}
            </button>
          )}
        </dt>
        <dd>{style ? artDirectionTitle(style, t) : t("loadingStyle")}</dd>
      </dl>
      {style && !canGenerate && <p>{t("needImagePermission")}</p>}
      {canGenerate && assets.some((asset) => asset.type !== "voice") && (
        <label className="xj-recipe-existing">
          {t("existingImages")}
          <select
            disabled={busy || started}
            value={redraw ? "redraw" : "reuse"}
            onChange={(e) => setRedraw(e.target.value === "redraw")}
          >
            <option value="reuse">{t("reuseImages")}</option>
            <option value="redraw">{t("redrawImages")}</option>
          </select>
        </label>
      )}
      <fieldset disabled={busy || started}>
        {steps.map((step) => {
          const Icon = icons[step];
          return (
            <label key={step} className="xj-recipe-step">
              <input
                type="checkbox"
                checked={chosen.includes(step)}
                disabled={!can(step) && !chosen.includes(step)}
                onChange={(e) =>
                  setChosen((previous) => (e.target.checked ? [...previous, step] : previous.filter((s) => s !== step)))
                }
              />
              <Icon size={18} />
              <span>
                <strong>{t(step)}</strong>
                <small>{t(step + "Hint")}</small>
              </span>
              <small>{t("applies", { count: counts[step] })}</small>
            </label>
          );
        })}
      </fieldset>
      {chosen.includes("turnaround") && <p>{t(chosen.includes("reference") ? "adopt" : "requiresRef")}</p>}
      {offerList.length > 0 &&
        (available ? (
          money && <p>{t("price", { amount: money })}</p>
        ) : (
          <p>
            {t("unavailable")}{" "}
            <button type="button" className="xj-lib-textbtn" onClick={models.recheck}>
              {t("retry")}
            </button>
          </p>
        ))}
      <p>{t("skipWhy")}</p>
      {started && (
        <p role="status">
          <Check size={15} />
          {t("queued", receipt)}
        </p>
      )}
      {error && <p role="alert">{t("submitError")}</p>}
      {conflictStyle !== undefined && (
        <p role="alert">
          {t("batchStyleChanged")}{" "}
          {style?.style === conflictStyle && (
            <button type="button" className="xj-lib-textbtn" onClick={onReloadStyle}>
              {t("retry")}
            </button>
          )}
        </p>
      )}
      {!finished && (
        <button
          type="button"
          className="xj-lib-primary"
          disabled={busy || !chosen.some((s) => counts[s]) || !available || !style || conflictStyle === style.style}
          onClick={() => void submit()}
        >
          <Sparkles size={16} />
          {t(busy ? "working" : started ? "continueRemaining" : "start")}
        </button>
      )}
    </div>
  );
}
