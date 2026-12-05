import { useEffect, useId, useRef, useState } from "react";
import { Layers, ShieldCheck, Sparkles, X } from "lucide-react";
import { useAssetLibraryTranslation } from "./asset-library-i18n";
import { useProductionText } from "./production-i18n";
import { batchError } from "./asset-batch";
import type {
  AssetItem,
  AssetsStoryboardPort,
  ProjectArtDirection,
  RightsEvidenceUpload,
  WorkspaceProjectScope,
} from "./contracts";
import { useDraftProtection } from "./useDraftProtection";
import { LicenseProofField, LicenseTermField, type LicenseEnd } from "./LicenseFields";
import { BatchProduction } from "./AssetProduction";

type Mode = "both" | "register" | "review";
type RowResult = { label: string; failed?: boolean };
type Props = {
  tab: "rights" | "production";
  referenceBatch?: boolean;
  style?: ProjectArtDirection;
  onEditStyle?: () => void;
  onReloadStyle: () => void;
  assets: readonly AssetItem[];
  scope: WorkspaceProjectScope;
  api: AssetsStoryboardPort;
  onQueued: () => void;
  onClose: (saved: AssetItem[]) => void;
};
function needsRecord(asset: AssetItem) {
  return ["missing", "expired", "blocked"].includes(asset.rightsStatus);
}

export function AssetBatchDialog({
  tab,
  referenceBatch,
  style,
  onEditStyle,
  onReloadStyle,
  assets,
  scope,
  api,
  onQueued,
  onClose,
}: Props) {
  const { t } = useAssetLibraryTranslation();
  const { t: pt } = useProductionText();
  const [section, setSection] = useState(tab);
  const [mode, setMode] = useState<Mode>("both");
  const [rows, setRows] = useState<Record<string, RowResult>>({});
  const saved = useRef(new Map<string, AssetItem>());
  const [rowsLimit, setRowsLimit] = useState(8);
  const [holder, setHolder] = useState("");
  const [licenseScope, setLicenseScope] = useState("owner_project_only");
  const [validTo, setValidTo] = useState<LicenseEnd>(() =>
    assets.some((a) => a.rightsStatus === "expired") ? "" : null,
  );
  const [file, setFile] = useState<File>();
  const [attested, setAttested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [submissionKey] = useState(() => crypto.randomUUID());
  const proofs = useRef(new Map<string, Promise<RightsEvidenceUpload>>());
  const latch = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const items = assets.filter(
    (a) =>
      (mode !== "review" && needsRecord(a)) ||
      (mode !== "register" && a.rightsStatus === "pending" && Boolean(a.rights?.id)),
  );
  const targets = items.filter((a) => !rows[a.id] || rows[a.id].failed);
  const started = Object.keys(rows).length > 0;
  const registering = items.some((a) => needsRecord(a));
  const maySubmit = !busy && targets.length > 0 && attested && (!registering || Boolean(holder.trim()));
  useDraftProtection(busy);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  function close() {
    if (!busy && !latch.current) onClose([...saved.current.values()]);
  }
  function setRow(id: string, label: string, failed = false) {
    setRows((current) => ({ ...current, [id]: { label, failed } }));
  }
  async function handleAsset(original: AssetItem) {
    let asset = saved.current.get(original.id) ?? original;
    const projectId = scope.projectId ?? asset.projectId;
    if (!projectId) throw new Error("missing owner");
    const owned = { ...scope, projectId };
    if (mode !== "review" && needsRecord(asset)) {
      let upload = proofs.current.get(projectId);
      if (!upload && file) {
        upload = api.uploadRightsEvidence(owned, asset, file);
        proofs.current.set(projectId, upload);
        void upload.catch(() => proofs.current.delete(projectId));
      }
      const proof = await upload;
      const result = await api.assetAction(owned, {
        action: "saveRights",
        targetId: asset.id,
        version: asset.version,
        idempotencyKey: submissionKey + ":register:" + asset.id,
        payload: {
          ownerProjectId: projectId,
          holder: holder.trim(),
          licenseScope,
          validTo: validTo || undefined,
          ...(proof ? { proofObjectKey: proof.objectKey, proofSha256: proof.sha256 } : {}),
        },
      });
      if (!result.asset) throw new Error("missing record");
      asset = result.asset;
      saved.current.set(asset.id, asset);
    }
    if (mode !== "register" && asset.rightsStatus === "pending" && asset.rights?.id) {
      const result = await api.assetAction(owned, {
        action: "confirmRights",
        targetId: asset.id,
        version: asset.version,
        idempotencyKey: submissionKey + ":confirm:" + asset.id,
        payload: { ownerProjectId: projectId, rightsRecordId: asset.rights.id },
      });
      if (!result.asset) throw new Error("missing record");
      asset = result.asset;
      saved.current.set(asset.id, asset);
    }
    setRow(asset.id, asset.rightsStatus);
  }
  async function submit() {
    if (latch.current || !maySubmit) return;
    latch.current = true;
    setBusy(true);
    let next = 0;
    async function worker() {
      while (next < targets.length) {
        const asset = targets[next++];
        setRow(asset.id, "batchSending");
        try {
          await handleAsset(asset);
        } catch (cause) {
          setRow(asset.id, batchError(cause), true);
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(targets.length, 3) }, worker));
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  async function download(asset: AssetItem) {
    if (!api.downloadRightsEvidence || !asset.rights?.id) return;
    try {
      const blob = await api.downloadRightsEvidence(
        { ...scope, projectId: scope.projectId ?? asset.projectId },
        asset,
        asset.rights.id,
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.download =
        asset.name +
        "." +
        ({ "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[blob.type] ??
          "bin");
      link.href = url;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setNotice("proofError");
    }
  }
  return (
    <dialog
      ref={dialog}
      className="xj-permission-dialog xj-bulk-workspace"
      aria-labelledby={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <div className="xj-rights-symbol">
          <Layers />
        </div>
        <div>
          <h2 id={title}>{pt("batch")}</h2>
          <p>{pt("countSelected", { count: assets.length })}</p>
        </div>
        <button type="button" className="xj-lib-close" aria-label={t("close")} disabled={busy} onClick={close}>
          <X size={19} />
        </button>
      </header>
      {scope.projectId && (
        <div className="xj-bulk-tabs">
          {(["rights", "production"] as const).map((which) => (
            <button
              type="button"
              key={which}
              disabled={busy}
              aria-pressed={section === which}
              onClick={() => setSection(which)}
            >
              {which === "rights" ? <ShieldCheck size={15} /> : <Sparkles size={15} />}
              {pt(which === "rights" ? "license" : "produce")}
            </button>
          ))}
        </div>
      )}
      <div hidden={section !== "rights"}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="xj-permission-body">
            <label>
              {pt("permissionMode")}
              <select
                value={mode}
                disabled={busy || started}
                onChange={(e) => {
                  setMode(e.target.value as Mode);
                  setAttested(false);
                }}
              >
                {(["both", "register", "review"] as const).map((m) => (
                  <option key={m} value={m}>
                    {pt(m)}
                  </option>
                ))}
              </select>
            </label>
            <p>{pt("licenseInfo")}</p>
            {assets.length > items.length && <p>{t("batchSkipped", { count: assets.length - items.length })}</p>}
            {registering && (
              <fieldset disabled={busy || started}>
                <div className="xj-lib-fieldpair">
                  <label>
                    {t("holder")}
                    <input
                      required
                      maxLength={256}
                      value={holder}
                      placeholder={t("holderHint")}
                      onChange={(e) => setHolder(e.target.value)}
                    />
                  </label>
                  <label>
                    {t("scope")}
                    <select value={licenseScope} onChange={(e) => setLicenseScope(e.target.value)}>
                      <option value="owner_project_only">{t("projectScope")}</option>
                      <option value="workspace">{t("workspaceScope")}</option>
                    </select>
                  </label>
                </div>
                <LicenseTermField value={validTo} onChange={setValidTo} />
                <LicenseProofField file={file} onChange={setFile} />
              </fieldset>
            )}
            <ul className="xj-batch-list">
              {items.slice(0, rowsLimit).map((a) => (
                <li key={a.id}>
                  <div>
                    <strong>{a.name}</strong>
                    <small>
                      {t(a.type)} · {t(a.rightsStatus)}
                      {a.rights &&
                        " · " +
                          [
                            a.rights.holder,
                            t(
                              a.rights.licenseScope === "workspace"
                                ? "workspaceScope"
                                : a.rights.licenseScope === "project_allowlist"
                                  ? "allowlist"
                                  : "projectScope",
                            ),
                            a.rights.validTo?.slice(0, 10) || t("unspecified"),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                    </small>
                  </div>
                  {rows[a.id] ? (
                    <span className={rows[a.id].failed ? "xj-batch-error" : ""}>{t(rows[a.id].label)}</span>
                  ) : (
                    a.rights?.proofUploadId && (
                      <button type="button" className="xj-lib-textbtn" onClick={() => void download(a)}>
                        {t("download")}
                      </button>
                    )
                  )}
                </li>
              ))}
            </ul>
            {items.length > rowsLimit && (
              <button type="button" className="xj-lib-textbtn" onClick={() => setRowsLimit((n) => n + 20)}>
                {pt("more", { count: Math.min(20, items.length - rowsLimit) })}
              </button>
            )}
            {targets.length > 0 && (
              <label className="xj-attest">
                <input
                  type="checkbox"
                  checked={attested}
                  disabled={busy || started}
                  onChange={(e) => setAttested(e.target.checked)}
                />
                {pt("attest")}
              </label>
            )}
            {notice && <p role="alert">{t(notice)}</p>}
            {started && (
              <p role="status">
                {t("batchProgress", {
                  done: Object.values(rows).filter((r) => !r.failed && r.label !== "batchSending").length,
                  total: items.length,
                })}
              </p>
            )}
            {targets.length > 0 && (
              <button type="submit" className="xj-lib-primary" disabled={!maySubmit}>
                {busy ? pt("working") : started ? t("batchRetry") : pt("permissionDo", { count: targets.length })}
              </button>
            )}
            {started && !busy && scope.projectId && (
              <button type="button" className="xj-lib-btn" onClick={() => setSection("production")}>
                {pt("rightsNext")}
              </button>
            )}
          </div>
        </form>
      </div>
      {scope.projectId && (
        <div hidden={section !== "production"}>
          <BatchProduction
            assets={assets}
            initialStep={referenceBatch ? "reference" : undefined}
            scope={scope}
            api={api}
            style={style}
            onEditStyle={onEditStyle}
            onReloadStyle={onReloadStyle}
            onBusy={setBusy}
            onQueued={onQueued}
          />
        </div>
      )}
      <footer>
        <button type="button" className="xj-lib-btn" disabled={busy} onClick={close}>
          {pt("close")}
        </button>
      </footer>
    </dialog>
  );
}
