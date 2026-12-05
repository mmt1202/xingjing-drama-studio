import { useEffect, useRef, useState } from "react";
import { Download, Film, Play, Scissors } from "lucide-react";
import { useSearch } from "wouter";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import { useAuthStore } from "@/stores/auth-store";
import { controlButton, useProjectFlow } from "@/xingjing_creator_projects/ProjectFlowShell";
import type { ControlEpisode } from "@/xingjing_creator_projects/control-api";
import { useEpisodeMediaText } from "@/xingjing_postproduction/episode-media-i18n";
import { ComplianceApiError } from "./api";
import type { ComplianceExportPort, ComplianceScope, DeliveryRecord } from "./contracts";

const panel = "rounded-xl border border-white/10 bg-[#151820] p-5";
const primary = controlButton + " bg-violet-300 font-semibold text-slate-950";
const issues: Record<string, [string, string?]> = {
  permission_denied: ["permission"],
  tenant_mismatch: ["permission"],
  project_version_changed: ["versionBlock", "episodes"],
  snapshot_not_immutable: ["versionBlock", "postproduction"],
  compliance_not_approved: ["reviewBlock", "compliance"],
  manual_review_incomplete: ["reviewBlock", "compliance"],
  authorization_incomplete: ["rightsBlock", "rights"],
  billing_not_settled: ["billingBlock", "exports/cost-report"],
  aigc_marking_missing: ["labelBlock", "postproduction"],
  commercial_export_disabled: ["targetBlock", "rights"],
};

function ReviewPlayer({
  source,
  projectId,
  workspaceId,
  at,
  onPosition,
}: {
  source: string;
  projectId: string;
  workspaceId: string;
  at: number;
  onPosition: (s: number) => void;
}) {
  const { t } = useEpisodeMediaText();
  const media = useAuthenticatedMedia({ source, projectId, workspaceId });
  if (media.error)
    return (
      <div role="alert">
        {t("fail")}{" "}
        <button className={controlButton} onClick={media.retry}>
          {t("retry")}
        </button>
      </div>
    );
  if (!media.url) return <p role="status">{t("loading")}</p>;
  return (
    <video
      aria-label={t("preview")}
      className="max-h-[55vh] w-full rounded-lg bg-black"
      controls
      src={media.url}
      onError={media.decodeFailed}
      onLoadedMetadata={(e) => {
        if (Number.isFinite(at) && at > 0)
          e.currentTarget.currentTime = Math.min(at, e.currentTarget.duration);
      }}
      onTimeUpdate={(e) => onPosition(e.currentTarget.currentTime)}
    >
      <track kind="captions" />
    </video>
  );
}

function matches(record: DeliveryRecord, scope: ComplianceScope) {
  return (
    record.project_id === scope.projectId &&
    record.project_version === scope.projectVersion &&
    record.target === scope.target &&
    record.format === "mp4" &&
    record.status === "succeeded" &&
    Boolean(record.download_path && record.content_sha256 && record.size_bytes && record.size_bytes > 0)
  );
}

export function EpisodeExport({
  api,
  episode,
  requested,
  target,
}: {
  api: ComplianceExportPort;
  episode: ControlEpisode;
  requested?: string;
  target: string;
}) {
  const { t } = useEpisodeMediaText();
  const { data, go } = useProjectFlow();
  const search = useSearch();
  const at = Number(new URLSearchParams(search).get("at") ?? 0);
  const playhead = useRef(at);
  const epoch = useAuthStore((s) => s.sessionEpoch);
  const projectId = data.project.id;
  const final = episode.finalVersionId;
  const stale = Boolean(requested && requested !== final);
  const [play, setPlay] = useState(false);
  const [record, setRecord] = useState<DeliveryRecord>();
  const [blocked, setBlocked] = useState<string[]>([]);
  const [state, setState] = useState("loading");
  const [reload, setReload] = useState(0);
  const attempt = useRef<AbortController | null>(null);
  const actionKey = useRef<string | null>(null);
  const key = JSON.stringify(["episode-export", epoch, data.workspaceId, projectId, final, target]);
  function newDelivery() {
    actionKey.current = null;
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* Session storage is optional. */
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    if (final && !stale) {
      const scope = { projectId, projectVersion: final, target };
      void api
        .listDeliveries(projectId, controller.signal)
        .then(async (rows) => {
          const found = rows.find((item) => matches(item, scope));
          const ok =
            found &&
            api.verifyDelivery &&
            (await api.verifyDelivery(projectId, found.request_id, found.size_bytes!, controller.signal));
          if (controller.signal.aborted) return;
          setRecord(ok ? found : undefined);
          setState(found && !ok ? "badFile" : "ready");
        })
        .catch((error) => {
          if (!controller.signal.aborted)
            setState(
              error instanceof ComplianceApiError && [401, 403].includes(error.status)
                ? "permission"
                : "fail",
            );
        });
    }
    return () => {
      controller.abort();
      attempt.current?.abort();
    };
  }, [api, final, projectId, target, stale, reload]);
  function edit() {
    const q = new URLSearchParams({ at: String(Math.max(0, playhead.current) || 0) });
    const timeline = new URLSearchParams(search).get("timelineId") ?? episode.timelineId;
    if (timeline) q.set("timelineId", timeline);
    go("postproduction?" + q.toString(), episode.episode);
  }
  async function deliver() {
    if (!final || !target || stale || attempt.current) return;
    const controller = new AbortController();
    attempt.current = controller;
    const signal = controller.signal;
    const scope = { projectId, projectVersion: final, target };
    setBlocked([]);
    try {
      if (record) {
        setState("downloading");
        const blob = await api.downloadDelivery(projectId, record.request_id, signal);
        if (signal.aborted) return;
        if (blob.size !== record.size_bytes || blob.type.split(";")[0] !== "video/mp4") {
          setRecord(undefined);
          setState("badFile");
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download =
          [data.project.name, t("episode", { n: episode.episode }), episode.title]
            .join(" · ")
            .replace(/[<>:"/\\|?*]/g, "_") + ".mp4";
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30000);
        setState("finished");
        return;
      }
      setState("assembling");
      const check = await api.preflightExport(scope, signal);
      if (signal.aborted) return;
      if (!check.allowed) {
        setBlocked([...new Set(check.blockCodes)]);
        setState("blocked");
        return;
      }
      if (!actionKey.current) {
        try {
          actionKey.current = sessionStorage.getItem(key);
        } catch {
          /* storage is optional */
        }
        actionKey.current ||= crypto.randomUUID();
        try {
          sessionStorage.setItem(key, actionKey.current);
        } catch {
          /* same-page replay is still available */
        }
      }
      const delivery = await api.submitExport(scope, "mp4", signal, actionKey.current);
      const ok =
        matches(delivery, scope) &&
        api.verifyDelivery &&
        (await api.verifyDelivery(projectId, delivery.request_id, delivery.size_bytes!, signal));
      if (signal.aborted) return;
      if (!ok) {
        newDelivery();
        setState("badFile");
        return;
      }
      setRecord(delivery);
      setState("ready");
      newDelivery();
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ComplianceApiError && error.code === "COMPLIANCE_AUTHORITY_DATA_MISSING") {
        setBlocked(["missing_evidence"]);
        setState("blocked");
      } else if (error instanceof ComplianceApiError && error.code.startsWith("FORMAL_EXPORT_BLOCKED:")) {
        setBlocked(error.code.slice("FORMAL_EXPORT_BLOCKED:".length).split(",").filter(Boolean));
        setState("blocked");
      } else {
        setState(
          error instanceof ComplianceApiError && [401, 403].includes(error.status)
            ? "permission"
            : "unavailable",
        );
      }
    } finally {
      if (attempt.current === controller) attempt.current = null;
    }
  }
  const working = ["loading", "assembling", "downloading"].includes(state);
  return (
    <section className="grid gap-5 text-slate-100">
      <header>
        <div className="text-sm text-violet-300">
          {t("episode", { n: episode.episode })} · {episode.title}
        </div>
        <h1 className="mt-1 text-2xl font-bold">{t("exportTitle")}</h1>
      </header>
      {!final || stale ? (
        <div className={panel}>
          <p>{t(stale ? "stale" : "noFinal")}</p>
          <button
            className={controlButton + " mt-3"}
            onClick={() =>
              stale ? go("exports?projectVersion=" + encodeURIComponent(final!), episode.episode) : edit()
            }
          >
            {t(stale ? "current" : "timeline")}
          </button>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(16rem,1fr)]">
          <div className={panel}>
            <div className="flex min-h-52 items-center justify-center rounded-lg bg-black/50 p-3">
              {play ? (
                <ReviewPlayer
                  source={
                    "/api/v1/projects/" +
                    encodeURIComponent(projectId) +
                    "/final-video-versions/" +
                    encodeURIComponent(final) +
                    "/preview?episode_id=" +
                    episode.episode
                  }
                  projectId={projectId}
                  workspaceId={data.workspaceId}
                  at={at}
                  onPosition={(s) => {
                    playhead.current = s;
                  }}
                />
              ) : (
                <button className={controlButton} onClick={() => setPlay(true)}>
                  <Play size={17} />
                  {t("preview")}
                </button>
              )}
            </div>
            <button className={controlButton + " mt-3"} onClick={edit}>
              <Scissors size={16} />
              {t("cutHere")}
            </button>
          </div>
          <div className={panel}>
            <h2 className="mb-4 flex gap-2 text-lg font-semibold">
              <Film size={21} />
              {t("file")}
            </h2>
            <p role="status" className="mb-3 text-sm text-slate-300">
              {state === "ready" ? (record ? t("available") : "") : t(state)}
            </p>
            {!!blocked.length && (
              <ul className="mb-4 grid gap-2">
                {blocked.map((code) => {
                  const [label, route] = issues[code] ?? ["verification", "compliance"];
                  return (
                    <li key={code}>
                      {route ? (
                        <button
                          className="text-left text-violet-300 underline"
                          onClick={() => go(route, episode.episode)}
                        >
                          {t(label)}
                        </button>
                      ) : (
                        t(label)
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {!target ? (
              <p>{t("targetBlock")}</p>
            ) : state === "fail" ? (
              <button
                className={controlButton}
                onClick={() => {
                  setState("loading");
                  setReload((n) => n + 1);
                }}
              >
                {t("retry")}
              </button>
            ) : record || data.permissions.includes("export.manage") ? (
              <button className={primary} disabled={working} onClick={() => void deliver()}>
                <Download size={17} />
                {t(record ? "download" : "create")}
              </button>
            ) : (
              state === "ready" && <p>{t("permission")}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
