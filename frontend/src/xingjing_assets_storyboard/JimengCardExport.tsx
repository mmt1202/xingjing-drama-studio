import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { fetchProjectMedia } from "@/hooks/useAuthenticatedMedia";
import { createAuthenticatedFetcher, getSessionEpoch, getTokenForSession } from "@/utils/auth";
import type { WorkspaceProjectScope } from "./contracts";
import type { FreeRunDraft } from "./canvas-run-receipt";
import { useCanvasText } from "./creation-canvas-i18n";
import type { CardInput } from "./CanvasCardBrief";

const extensions: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "image/avif": "avif", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
};

async function mediaExtension(blob: Blob) {
  const known = extensions[blob.type.split(";")[0].toLowerCase()];
  if (known) return known;
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  if (header.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (header.startsWith("RIFF") && header.slice(8, 12) === "WEBP") return "webp";
  if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) return "gif";
  if (header.startsWith("\x1a\x45\xdf\xa3")) return "webm";
  if (header.slice(4, 8) === "ftyp") {
    const brand = header.slice(8, 12);
    if (brand === "avif" || brand === "avis") return "avif";
    if (brand === "qt  ") return "mov";
    if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(brand)) return "mp4";
  }
  throw new Error("UNSUPPORTED_REFERENCE_MEDIA");
}

export function JimengCardExport({ scope, cardId, title, draft, inputs, blocked, close }: {
  scope: WorkspaceProjectScope; cardId: string; title: string; draft: FreeRunDraft;
  inputs: CardInput[]; blocked?: string; close: () => void;
}) {
  const t = useCanvasText();
  const current = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => () => { current.current?.abort(); }, []);

  async function download() {
    if (current.current || !scope.projectId || !draft.prompt.trim() || blocked) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setMessage("");
    let reading: string | undefined;
    try {
      const epoch = getSessionEpoch();
      const token = getTokenForSession(epoch);
      const fetcher = createAuthenticatedFetcher({ workspaceId: scope.workspaceId });
      const files: { name: string; input: Blob | string }[] = [];
      const references: { file: string; name: string; role: string; versionId?: string }[] = [];
      const selected = draft.references.map(ref => ({ id: ref.assetId, role: ref.role, versionId: ref.versionId }));
      if (draft.sourceCandidate) selected.push({ id: draft.sourceCandidate.id, role: "sourceCandidate", versionId: undefined });
      for (const ref of selected) {
        const input = inputs.find(item => item.selector === ref.id && item.versionId === ref.versionId);
        reading = input?.name || t("cardInputs");
        if (!input?.original) throw new Error("MISSING_REFERENCE_ORIGINAL");
        const blob = await fetchProjectMedia(input.original.url, scope.workspaceId, input.original.projectId, token, fetcher, controller.signal);
        const file = `references/${String(references.length + 1).padStart(2, "0")}.${await mediaExtension(blob)}`;
        files.push({ name: file, input: blob });
        references.push({ file, name: input.name, role: ref.role, versionId: ref.versionId });
      }
      reading = undefined;
      const card = {
        format: "xingjing-jimeng-card", version: 1, title,
        source: { workspaceId: scope.workspaceId, projectId: scope.projectId, cardId },
        media: draft.media, prompt: draft.prompt, aspectRatio: draft.aspectRatio,
        durationSeconds: draft.media === "video" ? draft.duration : undefined, references,
      };
      files.push({ name: "card.json", input: JSON.stringify(card, null, 2) });
      const { downloadZip } = await import("client-zip");
      const blob = await downloadZip(files).blob();
      controller.signal.throwIfAborted();
      getTokenForSession(epoch);
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = `xingjing-jimeng-${title.replace(/[^\p{L}\p{N}._ -]/gu, "-").slice(0, 64) || draft.media}.zip`;
        link.click();
      } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
      setMessage(t("jimengExported"));
    } catch {
      if (!controller.signal.aborted) setMessage(reading ? t("jimengOriginalUnavailable", { name: reading }) : t("jimengExportFailed"));
    } finally {
      current.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="xj-card-handoff">
    <button type="button" disabled={busy || !!blocked || !draft.prompt.trim() || !scope.projectId} aria-busy={busy}
      onClick={() => void download()} onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      }}>
      <Download size={16}/><span><strong>{t(busy ? "jimengExporting" : "jimengExport")}</strong>
        <small>{blocked || t(draft.prompt.trim() ? "jimengExportHint" : "jimengNeedsPrompt")}</small></span>
    </button>
    {message && <small role="status">{message}</small>}
  </div>;
}
