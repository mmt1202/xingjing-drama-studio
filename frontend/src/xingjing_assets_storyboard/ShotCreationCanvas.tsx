import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  Box,
  Clapperboard,
  ChevronUp,
  Clipboard,
  Command,
  Ellipsis,
  Copy,
  FileText,
  Film,
  Focus,
  FolderOpen,
  GitFork,
  GripHorizontal,
  Group,
  Hand,
  Image as ImageIcon,
  Layers,
  Link2,
  Map as MapIcon,
  Maximize,
  MessageCircle,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  Scan,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Timeline,
  Undo2,
  Unlink2,
  Upload,
  Video,
  X,
  ZoomIn,
} from "lucide-react";
import { CreativeAssistant } from "@/xingjing_creative_assistant/CreativeAssistant";
import type { ComposerMode } from "@/xingjing_creative_assistant/CardChatComposer";
import { ProductionInputs } from "@/xingjing_creative_assistant/CreativeInputInspector";
import { getShotVisualChoices, type CanvasChatRun, type CanvasChatTarget, type ImportedCreatorMedia, type ShotVisualChoice } from "@/xingjing_creative_assistant/api";
import type { AssetItem, AssetsStoryboardPort, ShotItem, WorkspaceProjectScope } from "./contracts";
import { CanvasBlocking } from "./CanvasBlocking";
import { CanvasCardSubject, type CardMedia } from "./CanvasCardSubject";
import { CanvasCardBrief, cardWritingBrief, chatSources, type CardInput } from "./CanvasCardBrief";
import { canvasSkills, skillReference } from "./canvas-creation-skills";
import { resolveCanvasAsset } from "./CanvasResolvedAssets";
import { useProductionInputText } from "@/xingjing_creative_assistant/production-input-i18n";
import { CanvasImagePreview, CanvasMedia, type CanvasImageSource } from "./CanvasLibrary";
import { CanvasAssetShelf, type CanvasShelfEntry } from "./CanvasAssetShelf";
import { CanvasPaletteItem, type CanvasPoint } from "./CanvasPaletteItem";
import { CanvasToolDock } from "./CanvasToolDock";
import { CanvasMinimap } from "./CanvasMinimap";
import { CreatorMediaImport } from "./CreatorMediaImport";
import { CanvasContextMenu, type CanvasMenuAction } from "./CanvasContextMenu";
import { canvasGroupLimit, canvasNodeLimit, copyCanvasNodes, pasteCanvasNodes, readCanvasClipboard } from "./creation-canvas-selection";
import { useCanvasText } from "./creation-canvas-i18n";
import {
  candidateMedia,
  canvasNodeText,
  canvasShotPrompt,
  canvasRoles,
  linkNodes,
  nodeAt,
  productionDraft,
  productionInputs,
  seedCanvas,
  type CanvasGraph,
  type CanvasEdge,
  type CanvasKind,
  type CanvasNode,
  type CanvasProductionDraft,
  type CanvasRole,
  type StageMark,
} from "./creation-canvas-model";
import { sessionForCanvas } from "./creation-canvas-store";
import { CanvasConnections, sameConnection } from "./CanvasConnections";
import { arrangeCanvas, canvasCard, cardSize, contentBounds, makeRoomForEditor, openRow, spaceCanvasCards, type MediaRatios, type OpenCardSize } from "./creation-canvas-layout";
import { getSessionEpoch } from "@/utils/auth";
import { CanvasChatOutput, generatorChatTarget, type CanvasOutputFile } from "./CanvasChatOutput";
import { shotVisuals, readScopeShots, shotWorkStatus, shotInProduction } from "./shot-reading";
import { useShotProductionText } from "./shot-production-i18n";
import { useCurrentTask } from "./ShotVisuals";
import { CanvasFreeGeneration, CanvasRunStatus } from "./CanvasFreeGeneration";
import { canvasInputChoice, freeRunSlot, readFreeRun, type FreeRunCommand } from "./canvas-run-receipt";
import { clearProductionDraft, writeProductionDraft } from "./draft-state";
import "./creation-canvas.css";

interface Props {
  scope: WorkspaceProjectScope;
  shots: readonly ShotItem[];
  shot: ShotItem;
  api: AssetsStoryboardPort;
  canManage: boolean;
  canImportMedia?: boolean;
  onFocusShot: (shot: ShotItem) => void;
  onOpenProduction: (shot: ShotItem, draft?: CanvasProductionDraft, candidateId?: string) => void;
  onEditShot?: (shot: ShotItem) => void;
  onRefresh?: () => void;
  onOpenAudio?: () => void;
  onOpenTimeline?: () => void;
  directionEditor?: React.ReactNode;
}
type EditorProps = Omit<Props, "shot" | "shots" | "onFocusShot" | "onOpenProduction"> &
  Partial<Pick<Props, "shot" | "shots" | "onFocusShot" | "onOpenProduction">> & { onBack?: () => void; projectName?: string };
type Menu = "upload" | "add" | "options" | "connect" | "search" | "assign" | "scene" | "shortcuts";
type CardView = "content" | "discussion" | "properties";
type CanvasContext = { at: CanvasPoint; point: CanvasPoint; card?: CanvasNode; edge?: CanvasEdge };
type CardDrag = { ids: ReadonlySet<string>; origins: ReadonlyMap<string, CanvasNode>; dx: number; dy: number };
const addTools = [
  { kind: "text", label: "newTextTool", action: "addTextCard" },
  { kind: "image", label: "newImageTool", action: "addImageCard" },
  { kind: "video", label: "newVideoTool", action: "addVideoCard" },
  { kind: "blocking", label: "newBlockingTool", action: "addBlockingCard" },
] as const;
type CanvasCommand = (typeof addTools)[number]["kind"] | "assets" | "open" | "copy" | "paste" | "all" |
  "group" | "remove" | "source" | "target" | "disconnect" | "shortcuts";
const textFields = "input, textarea, select, [contenteditable]:not([contenteditable=false])";
const isIdea = (node: CanvasNode) => node.kind === "text" && node.id !== "direction";
const isGenerator = (node: CanvasNode) => node.kind === "image" || node.kind === "video";
const icons = {
  text: FileText,
  asset: Box,
  image: ImageIcon,
  video: Video,
  candidate: Film,
  blocking: Clapperboard,
};
const panMargin = 640;
const { width, height } = canvasCard;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const pos = (n: number) => clamp(Math.round(n), -32768, 32768);
function useCanvasPositions(nodes: readonly CanvasNode[], ratios: MediaRatios, expanded: OpenCardSize | undefined, drag?: CardDrag) {
  const restingNodes = useMemo(() => spaceCanvasCards(nodes, ratios), [nodes, ratios]);
  const layoutNodes = useMemo(() => makeRoomForEditor(restingNodes, ratios, expanded), [restingNodes, ratios, expanded]);
  const visibleNodes = useMemo(() => drag ? layoutNodes.map(node => {
    const origin = drag.ids.has(node.id) && drag.origins.get(node.id);
    return origin ? { ...node, x: pos(origin.x + drag.dx), y: pos(origin.y + drag.dy) } : node;
  }) : layoutNodes, [layoutNodes, drag]);
  const positions = useMemo(() => new Map(visibleNodes.map(node => [node.id, node])), [visibleNodes]);
  return { restingNodes, layoutNodes, visibleNodes, positions };
}
function fitView(el: HTMLElement, bounds: ReturnType<typeof contentBounds>) {
  const horizontal = el.clientWidth < 600 ? 28 : 96;
  const scale = bounds.width && bounds.height
    ? clamp(Math.min((el.clientWidth - horizontal) / bounds.width, (el.clientHeight - 108) / bounds.height), 0.12, 1)
    : 1;
  return {
    zoom: scale,
    left: panMargin + Math.max(0, (bounds.width * scale - el.clientWidth) / 2),
    top: panMargin + Math.max(0, (bounds.height * scale - el.clientHeight) / 2),
  };
}
function openingView(el: HTMLElement, nodes: CanvasNode[], key: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null") as { zoom: number; left: number; top: number; width?: number } | null;
    if (saved && Number.isFinite(saved.zoom) && (!saved.width || (saved.width < 650) === (el.clientWidth < 650))) {
      return { zoom: clamp(saved.zoom, 0.12, 1.8), left: Number(saved.left) || 0, top: Number(saved.top) || 0 };
    }
  } catch { /* Fit the current graph when preferences are unavailable. */ }
  const bounds = contentBounds(nodes, {});
  const fit = fitView(el, bounds);
  if (fit.zoom >= (el.clientWidth < 650 ? 0.76 : 0.48)) return fit;
  const subject = nodes.find(n => n.kind === "candidate") ?? nodes.find(n => n.kind === "image" || n.kind === "video") ?? nodes[0];
  if (!subject) return fit;
  const zoom = el.clientWidth < 650 ? 0.92 : 0.82, size = cardSize(subject);
  return {
    zoom,
    left: panMargin + Math.max(0, (el.clientWidth - bounds.width * zoom) / 2) +
      (subject.x - bounds.left + size.width / 2) * zoom - el.clientWidth / 2,
    top: panMargin + Math.max(0, (el.clientHeight - bounds.height * zoom) / 2) +
      (subject.y - bounds.top + size.height / 2) * zoom - el.clientHeight / 2,
  };
}
const resourcePath = (id: string, project: string) =>
  "/api/v1/generation-assets/" +
  encodeURIComponent(id) +
  "/content?" +
  new URLSearchParams({ projectId: project }).toString();

export function ShotCreationCanvas(props: Props) {
  return (
    <CanvasEditor
      key={JSON.stringify([
        props.scope.workspaceId,
        props.scope.projectId,
        props.shot.storyboardId,
        props.shot.id,
      ])}
      {...props}
    />
  );
}
export function FreeCreationCanvas(props: Pick<EditorProps, "scope" | "api" | "canManage" | "canImportMedia" | "onBack" | "projectName" | "onOpenAudio" | "onOpenTimeline">) {
  return (
    <CanvasEditor key={JSON.stringify([getSessionEpoch(), props.scope.workspaceId, props.scope.projectId, "free"])} {...props} />
  );
}

function CanvasEditor({
  scope,
  shot,
  shots = [],
  api,
  canManage,
  canImportMedia,
  onOpenProduction,
  onFocusShot,
  onEditShot,
  onRefresh,
  onOpenAudio,
  onOpenTimeline,
  directionEditor,
  onBack,
  projectName,
}: EditorProps) {
  const t = useCanvasText();
  const { t: production } = useShotProductionText();
  const { t: inputText } = useProductionInputText();
  const [session] = useState(() =>
    sessionForCanvas(scope, shot?.storyboardId ?? "", shot?.id ?? "", seedCanvas(shot)),
  );
  const mounted = useRef(true);
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const graph = state.graph;
  const [selectedId, setSelected] = useState<string>();
  const [edgeSelection, setEdgeSelection] = useState<CanvasEdge>();
  const [edgeAnchor, setEdgeAnchor] = useState<CanvasPoint>();
  const edgeTool = useRef<HTMLDivElement>(null);
  const selectedEdge = edgeSelection && graph.edges.find(e => sameConnection(edgeSelection, e));
  const [removedEdge, setRemovedEdge] = useState<{ edge: CanvasEdge; graph: CanvasGraph }>();
  const [branchFrom, setBranchFrom] = useState<string>();
  const [ratios, setRatios] = useState<MediaRatios>({});
  const [opened, setOpened] = useState<{ id: string; view: CardView }>();
  const [previewImage, setPreviewImage] = useState<CanvasImageSource>();
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const [delivery, setDelivery] = useState<{ card: string; target: string }>();
  const expandedId = directionEditor ? "direction" : opened?.id;
  const cardView = opened && opened.id === expandedId ? opened.view : "content";
  const [openSize, setOpenSize] = useState<OpenCardSize>();
  const openNode = graph.nodes.find(n => n.id === expandedId);
  const activeCard = openSize?.id === openNode?.id ? openSize : undefined;
  const nodeSize = (n: CanvasNode) => cardSize(n, ratios);
  const [menu, setMenu] = useState<Menu>();
  const shelfId = useId();
  const [shelf, setShelf] = useState<{ subjects: boolean; targetId?: string }>();
  const shelfTrigger = useRef<HTMLElement | null>(null);
  const [hand, setHand] = useState(false);
  const [spacePan, setSpacePan] = useState(false);
  const panning = hand || spacePan;
  const [contextMenu, setContextMenu] = useState<CanvasContext>();
  const [marquee, setMarquee] = useState<{ from: CanvasPoint; to: CanvasPoint }>();
  const [placedIds, setPlacedIds] = useState<ReadonlySet<string>>();
  const [notice, setNotice] = useState("");
  const [zoom, setZoom] = useState(0.83);
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [showMinimap, setShowMinimap] = useState(true);
  const [multi, setMulti] = useState<string[]>([]);
  const selection = useMemo(() => {
    const ids = new Set(multi.length ? multi : selectedId ? [selectedId] : []);
    return new Set(graph.nodes.filter(node => ids.has(node.id)).map(node => node.id));
  }, [graph.nodes, multi, selectedId]);
  const clipboardScope = JSON.stringify([getSessionEpoch(), scope.workspaceId, scope.projectId]);
  const shortcutModifier = navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl";
  const [folded, setFolded] = useState<string[]>([]);
  const [assetRows, setAssetRows] = useState<ShotVisualChoice[]>([]);
  const [freeShots, setFreeShots] = useState<ShotItem[]>([]);
  const [assignBusy, setAssignBusy] = useState(false);
  const [drag, setDrag] = useState<CardDrag>();
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const originBeforeMove = useRef<{ left: number; top: number } | undefined>(undefined);
  const drawing = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  const consumedSocketClick = useRef(false);
  const [wire, setWire] = useState<{ source: CanvasNode; x: number; y: number; target?: string }>();
  const lastPointer = useRef<CanvasPoint>(undefined);
  const recentPaste = useRef<{ fragment: CanvasGraph; point: CanvasPoint; count: number }>(undefined);

  const surface = useRef<HTMLDivElement>(null);
  const template = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{
    pointerId: number; nodeId?: string; ids: ReadonlySet<string>; startX: number; startY: number;
    left: number; top: number; origins: ReadonlyMap<string, CanvasNode>; moved: boolean;
    mode: "pan" | "move" | "select"; from?: CanvasPoint; extend?: boolean;
  }>(undefined);
  const suppressDragClick = useRef(false);
  const directionNode = graph.nodes.find((node) => node.id === "direction");
  const selected = directionEditor ? directionNode : graph.nodes.find((n) => n.id === selectedId);
  const media = useMemo(() => candidateMedia(shot), [shot]);
  const awaitingReview = media.filter(item => !item.selected && (item.url || item.thumbnail));
  const work = shot && shotWorkStatus(shot);
  const workMedium = shot && (shotInProduction(shot) ? shot.generationMediaType : shot.generationPendingMediaType ?? shot.generationMediaType);
  const editable = canManage && state.status !== "loading" && state.status !== "error";
  const toggleMenu = (value: Menu) => {
    setContextMenu(undefined);
    setEdgeSelection(undefined);
    setBranchFrom(undefined);
    setOpened(undefined);
    setMessage("");
    setMenu((current) => (current === value ? undefined : value));
  };
  function openAssetShelf(subjects = false, targetId?: string) {
    shelfTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setContextMenu(undefined);
    setEdgeSelection(undefined);
    setMenu(undefined);
    setBranchFrom(undefined);
    if (!targetId) setOpened(undefined);
    setMessage("");
    setShelf({ subjects, targetId });
  }
  function closeAssetShelf() {
    setShelf(undefined);
    requestAnimationFrame(() => {
      const button = shelfTrigger.current;
      (button?.isConnected ? button : viewport.current)?.focus({ preventScroll: true });
    });
  }
  function toggleAssetShelf(subjects = false) {
    if (shelf?.subjects === subjects && !shelf.targetId) closeAssetShelf();
    else openAssetShelf(subjects);
  }
  useEffect(() => {
    mounted.current = true;
    void session.load();
    const online = () => void session.load();
    window.addEventListener("online", online);
    return () => {
      mounted.current = false;
      window.removeEventListener("online", online);
      void session.flush();
    };
  }, [session]);
  useEffect(() => {
    const release = (event: KeyboardEvent) => { if (event.code === "Space") setSpacePan(false); };
    const reset = () => setSpacePan(false);
    window.addEventListener("keyup", release);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", reset);
    };
  }, []);
  useEffect(() => {
    if (!contextMenu) return;
    const outside = (event: PointerEvent) => {
      if (!(event.target as Element).closest(".xj-canvas-context")) setContextMenu(undefined);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [contextMenu]);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 2400);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  const boardId = shot?.storyboardId,
    shotId = shot?.id,
    version = shot?.version;
  const { workspaceId, projectId } = scope;
  useEffect(() => {
    if (!projectId || !boardId || !shotId || !version) return;
    const abort = new AbortController();
    void getShotVisualChoices({ workspaceId, projectId }, boardId, shotId, version, undefined, abort.signal)
      .then((rows) => {
        if (!abort.signal.aborted) setAssetRows(rows);
      })
      .catch(() => undefined);
    return () => abort.abort();
  }, [workspaceId, projectId, boardId, shotId, version]);
  const [assetCache, setAssetCache] = useState<Record<string, AssetItem>>({});
  const assetIds = JSON.stringify(
    [...new Set(graph.nodes.flatMap((n) => (n.assetId ? [n.assetId] : [])))].sort(),
  );
  useEffect(() => {
    const read = api.getAsset?.bind(api);
    if (!projectId || !read) return;
    const abort = new AbortController();
    const ids = JSON.parse(assetIds) as string[];
    void Promise.allSettled(ids.map((id) => read({ workspaceId, projectId }, id, abort.signal))).then(
      (results) => {
        if (abort.signal.aborted) return;
        const assets = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
        setAssetCache((previous) => ({
          ...previous,
          ...Object.fromEntries(assets.map((asset) => [asset.id, asset])),
        }));
      },
    );
    return () => abort.abort();
  }, [api, assetIds, workspaceId, projectId]);
  const actualCandidates = new Set(graph.nodes.flatMap((n) => (n.candidateId ? [n.candidateId] : [])));
  const availableMedia = media.filter((item) => !actualCandidates.has(item.id));
  const ordinals = useMemo(() => {
    const labels = new Map<string, number>();
    for (const kind of ["image", "video"] as const) {
      const unnamed = graph.nodes.filter(n => n.kind === kind && !n.title);
      if (unnamed.length > 1) unnamed.forEach((n, i) => labels.set(n.id, i + 1));
    }
    return labels;
  }, [graph.nodes]);
  const nodeName = (n: CanvasNode) =>
    n.title ||
    (n.kind === "candidate"
      ? t(media.find((m) => m.id === n.candidateId)?.selected ? "adopted" :
        n.mediaType === "video" ? "videoResult" : "imageResult")
      : n.kind === "image" || n.kind === "video"
        ? [t(n.kind === "image" ? "imageNode" : "videoNode"), ordinals.get(n.id)].filter(Boolean).join(" ")
        : t(n.id === "direction" ? "direction" : n.kind));
  function selectEdge(edge: CanvasEdge, point: CanvasPoint) {
    setEdgeSelection(edge);
    setEdgeAnchor({ x: point.x, y: point.y });
    setSelected(openNode?.id);
    setMulti([]);
    setMenu(undefined);
    setMessage("");
  }
  function disconnect(edge: CanvasEdge) {
    if (!editable) return;
    const current = session.snapshot().graph;
    if (!current.edges.some(e => sameConnection(edge, e))) return;
    const next = { ...current, edges: current.edges.filter(e => !sameConnection(edge, e)) };
    session.edit(next);
    setRemovedEdge({ edge, graph: session.snapshot().graph });
    setEdgeSelection(undefined);
    setMessage("");
    viewport.current?.focus({ preventScroll: true });
  }
  function focusNode(n: CanvasNode) {
    setEdgeSelection(undefined);
    setSelected(n.id);
    setMulti([]);
    setMenu(undefined);
    setMessage("");
    setFolded((f) => f.filter((id) => id !== n.group));
    requestAnimationFrame(() => {
      const el = viewport.current, space = world.current;
      if (!el || !space) return;
      const box = el.querySelector<HTMLElement>(`[data-canvas-node-id="${CSS.escape(n.id)}"]`)?.getBoundingClientRect();
      const view = el.getBoundingClientRect();
      if (box) el.scrollBy(box.left - view.left + (box.width - el.clientWidth) / 2,
        box.top - view.top + (box.height - el.clientHeight) / 2);
    });
  }
  function patchNode(id: string, patch: Partial<CanvasNode>) {
    if (!editable) return;
    const g = session.snapshot().graph;
    session.edit({ ...g, nodes: g.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });
  }
  function updateBrief(id: string, text: string) {
    const node = session.snapshot().graph.nodes.find(item => item.id === id);
    if (!node || canvasNodeText(node, shot) === text) return;
    patchNode(id, { text, ...(id === "direction" && shot && { directionSource: text === (shot.prompt ?? "") ? undefined : "card" }) });
  }
  async function saveReply(id: string, reply: string, append: boolean) {
    const node = session.snapshot().graph.nodes.find(item => item.id === id);
    const excerpt = reply.trim();
    if (!editable || !node || !excerpt) return false;
    const current = canvasNodeText(node, shot).trimEnd();
    let text = excerpt;
    if (append && current) {
      const alreadyAdded = current === excerpt || current.endsWith("\n\n" + excerpt);
      text = alreadyAdded ? current : current + "\n\n" + excerpt;
    }
    if (text.length > 24000) { setMessage(t("ideaTooLong")); return false; }
    updateBrief(id, text);
    return session.confirmSaved();
  }
  useLayoutEffect(() => {
    const before = originBeforeMove.current;
    originBeforeMove.current = undefined;
    if (!before || !world.current || !viewport.current) return;
    const after = world.current.getBoundingClientRect();
    viewport.current.scrollLeft += after.left - before.left;
    viewport.current.scrollTop += after.top - before.top;
  }, [graph]);
  function pointOnCanvas(client: CanvasPoint): CanvasPoint | undefined {
    const origin = world.current?.getBoundingClientRect();
    return origin && { x: (client.x - origin.left) / zoom, y: (client.y - origin.top) / zoom };
  }
  function selectCards(ids: ReadonlySet<string>) {
    const ordered = Array.from(ids);
    if (openNode && (ids.size !== 1 || !ids.has(openNode.id))) setOpened(undefined);
    setSelected(ordered.at(-1));
    setMulti(ordered.length > 1 ? ordered : []);
    setEdgeSelection(undefined);
  }
  function selectAllCards() {
    setFolded([]);
    setOpened(undefined);
    selectCards(new Set(session.snapshot().graph.nodes.map(node => node.id)));
  }
  function copyCards(ids = selection) {
    const count = copyCanvasNodes(clipboardScope, session.snapshot().graph, ids, node =>
      node.id === "direction" ? { ...node, title: node.title || t("direction"), text: canvasNodeText(node, shot), directionSource: undefined } : node,
    );
    if (count) setNotice(t("copiedCards", { n: count }));
  }
  function pasteCards(point?: CanvasPoint) {
    const fragment = readCanvasClipboard(clipboardScope);
    const frame = viewport.current?.getBoundingClientRect();
    if (!editable || !fragment || !frame) return;
    const at = point ?? pointOnCanvas(lastPointer.current ?? { x: frame.left + frame.width / 2, y: frame.top + frame.height / 2 });
    if (!at) return;
    const last = recentPaste.current;
    const count = last?.fragment === fragment && Math.hypot(last.point.x - at.x, last.point.y - at.y) < 2 ? last.count + 1 : 0;
    const shift = (count + (point ? 0 : 1)) * 28;
    const inserted = pasteCanvasNodes(session.snapshot().graph, fragment, { x: at.x + shift, y: at.y + shift });
    if (!inserted) {
      setMessage(t("cardCapacity"));
      return;
    }
    recentPaste.current = { fragment, point: at, count };
    originBeforeMove.current = world.current?.getBoundingClientRect();
    session.edit(inserted.graph);
    const insertedIds = new Set(inserted.nodes.map(node => node.id));
    selectCards(insertedIds);
    setPlacedIds(insertedIds);
    setMessage("");
    setNotice(t("pastedCards", { n: inserted.nodes.length }));
  }
  function openCanvasContext(target: Element, client: CanvasPoint) {
    const stage = surface.current?.getBoundingClientRect();
    const point = pointOnCanvas(client);
    if (!stage || !point || (!viewport.current?.contains(target) && !target.closest(".xj-canvas-empty"))) return false;
    const cardId = target.closest<HTMLElement>("[data-canvas-node-id]")?.dataset.canvasNodeId;
    const card = graph.nodes.find(node => node.id === cardId);
    const line = target.closest("[data-canvas-edge]");
    const edge = line && graph.edges.find(item => item.source === line.getAttribute("data-edge-source") &&
      item.target === line.getAttribute("data-edge-target"));
    if (edge) selectEdge(edge, point);
    else if (card && !selection.has(card.id)) selectCards(new Set([card.id]));
    else setEdgeSelection(undefined);
    setMenu(undefined);
    setContextMenu({ at: { x: client.x - stage.left, y: client.y - stage.top }, point, card, edge: edge || undefined });
    return true;
  }
  function closeCanvasContext(restoreFocus = false) {
    setContextMenu(undefined);
    if (restoreFocus) viewport.current?.focus({ preventScroll: true });
  }
  function contextActions(context: CanvasContext): CanvasMenuAction<CanvasCommand>[] {
    const { card, edge } = context;
    if (edge) {
      const source = graph.nodes.find(node => node.id === edge.source);
      const target = graph.nodes.find(node => node.id === edge.target);
      return [
        { id: "source", label: t("focusSource"), icon: <Focus size={15}/>, disabled: !source },
        { id: "target", label: t("focusTarget"), icon: <Focus size={15}/>, disabled: !target },
        { id: "disconnect", label: t("disconnectEdge"), icon: <Unlink2 size={15}/>, shortcut: "Delete", danger: true, disabled: !editable },
      ];
    }
    const copy: CanvasMenuAction<CanvasCommand> = { id: "copy", label: t("copyCards"), icon: <Copy size={15}/>, shortcut: shortcutModifier + "+C", disabled: !selection.size };
    const paste: CanvasMenuAction<CanvasCommand> = { id: "paste", label: t("pasteCards"), icon: <Clipboard size={15}/>, shortcut: shortcutModifier + "+V", disabled: !editable || !readCanvasClipboard(clipboardScope) };
    if (card) return [
      { id: "open", label: t("openCanvasCard"), icon: <ArrowRight size={15}/> },
      copy, paste,
      { id: "group", label: t("group"), icon: <Group size={15}/>, disabled: !editable || selection.size < 2 },
      { id: "remove", label: t("removeCards"), icon: <Trash2 size={15}/>, shortcut: "Delete", danger: true, disabled: !editable || !selection.size },
    ];
    return [
      ...addTools.map(({ kind, action }) => {
        const Icon = icons[kind];
        return { id: kind, label: t(action), icon: <Icon size={15}/>, disabled: !editable };
      }),
      { id: "assets", label: t("newLibraryTool"), icon: <FolderOpen size={15}/>, disabled: !editable },
      ...(selection.size ? [copy] : []), paste,
      { id: "all", label: t("selectAllCards"), icon: <Scan size={15}/>, shortcut: shortcutModifier + "+A", disabled: !graph.nodes.length },
      { id: "shortcuts", label: t("shortcuts"), icon: <Command size={15}/> },
    ];
  }
  function runCanvasCommand(command: CanvasCommand, context: CanvasContext) {
    switch (command) {
      case "text": case "image": case "video": case "blocking":
        placeNew(command, undefined, {}, context.point);
        break;
      case "assets": openAssetShelf(); break;
      case "shortcuts": toggleMenu("shortcuts"); break;
      case "open": if (context.card) openCard(context.card); break;
      case "copy": copyCards(); break;
      case "paste": pasteCards(context.point); break;
      case "all": selectAllCards(); break;
      case "group": groupItems(); break;
      case "remove": removeCards(); break;
      case "disconnect": if (context.edge) disconnect(context.edge); break;
      case "source": case "target": {
        const node = graph.nodes.find(item => item.id === context.edge?.[command]);
        if (node) focusNode(node);
        break;
      }
    }
  }
  function dropLocation(point: CanvasPoint) {
    const hit = document.elementFromPoint(point.x, point.y);
    const bounds = world.current?.getBoundingClientRect();
    if (!hit || !bounds || !surface.current?.contains(hit) ||
      !(viewport.current?.contains(hit) || hit.closest(".xj-canvas-empty"))) return;
    const id = hit.closest<HTMLElement>("[data-canvas-node-id]")?.dataset.canvasNodeId;
    return { x: (point.x - bounds.left) / zoom, y: (point.y - bounds.top) / zoom,
      target: graph.nodes.find(node => node.id === id) };
  }
  function placeNew(kind: CanvasKind, from?: CanvasNode, extra: Partial<CanvasNode> = {}, drop?: CanvasPoint) {
    if (!editable) return;
    const g = session.snapshot().graph;
    if (g.nodes.length >= canvasNodeLimit) {
      setMessage(t("cardCapacity"));
      return;
    }
    setEdgeSelection(undefined);
    setOpened(undefined);
    const view = viewport.current?.getBoundingClientRect(),
      origin = world.current?.getBoundingClientRect();
    const left = g.nodes.length && view && origin ? (view.left - origin.left) / zoom : 0;
    const top = g.nodes.length && view && origin ? (view.top - origin.top) / zoom : 0;
    const node = { ...nodeAt(kind, 0, 0), ...extra };
    const size = nodeSize(node);
    const x = drop ? drop.x - size.width / 2 : from ? from.x + nodeSize(from).width + 68 : left + 72;
    const y = drop ? drop.y - size.height / 2 : openRow(g.nodes, node, x, from ? from.y : top + 66, ratios);
    node.x = pos(x);
    node.y = pos(y);
    let next: CanvasGraph = { ...g, nodes: [...g.nodes, node] };
    if (from) {
      const purpose = roleFor(from, node);
      next = linkNodes(next, from.id, node.id, purpose) ?? next;
    }
    if (drop) originBeforeMove.current = origin;
    session.edit(next);
    setPlacedIds(new Set([node.id]));
    setSelected(node.id);
    setMulti([]);
    setMenu(undefined);
    setMessage("");
    if (!drop || isIdea(node) || (!shot && isGenerator(node))) openCard(node);
    return { node, graph: next };
  }
  function placeImportedMedia(candidate: ImportedCreatorMedia) {
    const existing = session.snapshot().graph.nodes.find(n => n.candidateId === candidate.id);
    if (existing) {
      focusNode(existing);
      return;
    }
    placeNew("candidate", undefined, {
      title: candidate.fileName.slice(0, 120), candidateId: candidate.id, taskId: candidate.taskId, mediaType: candidate.mediaType,
    });
  }
  function removeCards(ids = selection) {
    if (!editable) return;
    const g = session.snapshot().graph;
    const nodes = g.nodes.filter(node => !ids.has(node.id));
    if (nodes.length === g.nodes.length) return;
    const removedGroups = new Set(g.nodes.filter(node => ids.has(node.id)).map(node => node.group));
    const keptGroups = new Set(nodes.map(node => node.group));
    originBeforeMove.current = world.current?.getBoundingClientRect();
    session.edit({
      nodes,
      edges: g.edges.filter(edge => !ids.has(edge.source) && !ids.has(edge.target)),
      groups: g.groups.filter(group => !removedGroups.has(group.id) || keptGroups.has(group.id)),
    });
    selectCards(new Set());
    setMenu(undefined);
  }
  function duplicate(n: CanvasNode) {
    const id = crypto.randomUUID();
    const clone = { ...n, id, chatTaskId: undefined, text: canvasNodeText(n, shot), directionSource: undefined, x: pos(n.x + 60), y: pos(n.y + height + 38) };
    session.edit({
      ...graph,
      nodes: [...graph.nodes, clone],
      edges: [
        ...graph.edges,
        ...graph.edges.filter((e) => e.target === n.id).map((e) => ({ ...e, target: id })),
      ],
    });
    openCard(clone);
  }
  function link(source: string, target: string, purpose: CanvasRole) {
    if (!editable) return;
    const next = linkNodes(session.snapshot().graph, source, target, purpose);
    if (!next) {
      setMessage(t("incompatible"));
      return;
    }
    session.edit(next);
    setEdgeSelection(undefined);
    setMenu(undefined);
    setMessage("");
    selectCards(new Set([target]));
    const node = next.nodes.find(n => n.id === target);
    if (node && target !== expandedId) openCard(node);
  }
  function addAsset(asset: AssetItem, screenPoint?: CanvasPoint, cardId?: string) {
    if (!editable) return;
    const drop = screenPoint && dropLocation(screenPoint);
    if (screenPoint && !drop) return;
    const target = drop ? drop.target : graph.nodes.find(n => n.id === (cardId ?? branchFrom));
    setAssetCache((prev) => ({ ...prev, [asset.id]: asset }));
    if (target?.kind === "asset" && !target.assetId) {
      patchNode(target.id, { assetId: asset.id, versionId: asset.currentVersionId, title: asset.name });
      selectCards(new Set([target.id]));
      setMenu(undefined);
      return;
    }
    const dest = target && (target.kind === "image" || target.kind === "video") ? target : undefined;
    const existing = graph.nodes.find(
      (n) => n.kind === "asset" && n.assetId === asset.id && n.versionId === asset.currentVersionId,
    );
    if (existing && dest) {
      link(
        existing.id,
        dest.id,
        asset.type === "character" ? "identity" : asset.type === "scene" ? "environment" : "appearance",
      );
      return;
    }
    if (existing) {
      openCard(existing);
      return;
    }
    const assetFields = { title: asset.name, assetId: asset.id, versionId: asset.currentVersionId };
    if (!dest) {
      placeNew("asset", undefined, assetFields, drop);
      return;
    }
    const reference = { ...nodeAt("asset", 0, 0), ...assetFields };
    const size = nodeSize(reference);
    reference.x = pos(dest.x - size.width - 80);
    reference.y = pos(openRow(graph.nodes, reference, reference.x, dest.y, ratios));
    let next = { ...graph, nodes: [...graph.nodes, reference] };
    next =
        linkNodes(
          next,
          reference.id,
          dest.id,
          asset.type === "character" ? "identity" : asset.type === "scene" ? "environment" : "appearance",
        ) ?? next;
    if (drop) originBeforeMove.current = world.current?.getBoundingClientRect();
    session.edit(next);
    if (drop || cardId) {
      setMulti([]);
      setSelected(dest.id);
      setMenu(undefined);
      if (drop && dest.id !== expandedId) setOpened(undefined);
      setMessage("");
    } else {
      openCard(dest);
    }
  }
  function linkedInput(marks: StageMark[]) {
    return [
      t("stageText"),
      ...marks.map((m) =>
        t("stageInput", { name: m.name, sx: m.startX, sy: m.startY, ex: m.endX, ey: m.endY }),
      ),
    ].join("\n");
  }
  const epoch = getSessionEpoch();
  const generatorIds = JSON.stringify(shot ? [] : graph.nodes.filter(n => n.kind === "image" || n.kind === "video").map(n => n.id));
  const restoredCommands = useMemo(() => {
    const saved: Record<string, FreeRunCommand> = {};
    for (const id of JSON.parse(generatorIds) as string[]) {
      const value = readFreeRun({ workspaceId, projectId }, id);
      if (value) saved[id] = value;
    }
    return saved;
  }, [generatorIds, workspaceId, projectId]);
  const [changes, setChanges] = useState<Record<string, FreeRunCommand | undefined>>({});
  const commands = { ...restoredCommands, ...changes };
  function rememberRun(node: string, value?: FreeRunCommand) {
    if (getSessionEpoch() !== epoch) return;
    const slot = freeRunSlot(scope, node);
    if (value) writeProductionDraft(slot, node, value);
    else clearProductionDraft(slot);
    setChanges(prior => ({ ...prior, [node]: value }));
  }
  function videoCamera() {
    if (!shot) return "";
    return [
      shot.shotSize?.trim() && t("framingInstruction", { value: shot.shotSize }),
      shot.cameraMove?.trim() && t("movementInstruction", { value: shot.cameraMove }),
      shot.durationMs > 0 && t("durationInstruction", { seconds: shot.durationMs / 1000 }),
    ]
      .filter(Boolean)
      .join(" ");
  }
  function continueFrom(source: CanvasNode, kind: "image" | "video") {
    if (!source.candidateId || !source.mediaType) return;
    if (shot && onOpenProduction) {
      onOpenProduction(shot, {
        nodeId: source.id,
        media: kind,
        prompt: canvasShotPrompt(shot, directionNode, kind, videoCamera()),
        references: [],
        sourceCandidate: { id: source.candidateId, taskId: source.taskId, mediaType: source.mediaType },
      });
      return;
    }
    placeNew(kind, source);
  }
  function prepare(n: CanvasNode, current = graph) {
    const incoming = productionInputs(current, n.id);
    const sources = incoming.map(input => input.node);
    const unbound = sources.find(source => source.kind === "asset" && !source.assetId);
    const blocked = unbound ? t("unboundNamed", { name: nodeName(unbound) })
      : sources.filter(source => source.kind === "candidate").length > 1 ? t("multipleSources")
      : sources.some(source => source.kind === "image" || source.kind === "video") ? t("needsResult") : undefined;
    const draft = productionDraft(
      current,
      n,
      shot,
      linkedInput,
      videoCamera(),
      value => t("preserveInstruction", { value }),
    );
    const notes: string[] = [];
    const references = draft.references.flatMap((ref) => {
      const asset = assetCache[ref.assetId];
      const row = assetRows.find((item) => item.id === ref.assetId);
      if (asset?.type === "voice" || row?.reason === "voice") return [];
      const source = resolveCanvasAsset(ref, asset, assetRows, projectId);
      // A text-only version contributes its written description. Newer artwork needs a separate selection.
      if (asset && !source.visual && source.description && row?.reason !== "permission") {
        notes.push(t(ref.role) + " · " + asset.name + " · " + source.description);
        return [];
      }
      const role = source.artworkKind === "character_expressions" && ref.role === "identity" ? "expression" : ref.role;
      return [{ ...ref, role, versionId: source.versionId, ...(source.sourceAssetId && { sourceAssetId: source.sourceAssetId }) }];
    });
    const prepared = { ...draft, references, prompt: [draft.prompt, ...notes].filter(Boolean).join("\n\n") };
    const inputs: CardInput[] = incoming.map(({ node: source, edge }) => {
      const visual = scopedMedia(source);
      const asset = source.assetId ? resolveCanvasAsset(source, assetCache[source.assetId], assetRows, projectId) : undefined;
      const reference = source.assetId ? references.find(ref => ref.assetId === source.assetId && ref.versionId === asset?.versionId) : undefined;
      return {
        id: source.id, name: source.title || (source.assetId && assetCache[source.assetId]?.name) || nodeName(source),
        role: asset?.artworkKind === "character_expressions" && edge.role === "identity" ? "expression" : edge.role,
        selector: source.candidateId ?? reference?.assetId, versionId: asset?.versionId, versionNo: asset?.versionNo,
        excerpt: source.kind === "text" ? canvasNodeText(source, shot) : asset?.description,
        preserve: source.kind === "text" ? source.preserve : undefined,
        thumbnail: visual?.url && visual.scope.projectId ? { url: visual.url, projectId: visual.scope.projectId, kind: visual.kind } : undefined,
        original: visual?.full && visual.fullKind && visual.scope.projectId ? { url: visual.full, projectId: visual.scope.projectId, kind: visual.fullKind } : undefined,
      };
    });
    return { draft: prepared, blocked, inputs };
  }
  function openCard(n: CanvasNode, view?: CardView) {
    const defaultView = projectId && !isGenerator(n) && n.kind !== "text" ? "discussion" : "content";
    setOpened({ id: n.id, view: view ?? defaultView });
    setSelected(n.id);
    setMulti([]);
    setFolded(list => n.group && list.includes(n.group) ? list.filter(group => group !== n.group) : list);
    setEdgeSelection(undefined);
    setMenu(undefined);
    setHand(false);
    setMessage("");
    if (viewport.current && n.id !== expandedId) {
      const max = Math.min(1.4, (viewport.current.clientWidth - 24) / 288);
      setZoom(current => clamp(current < 0.9 ? 1 : current, 0.4, max));
    }
  }
  function closeCard() {
    const id = openNode?.id;
    setOpened(undefined);
    if (id) requestAnimationFrame(() => viewport.current?.querySelector<HTMLButtonElement>(
      `[data-canvas-node-id="${CSS.escape(id)}"] .xj-canvas-node-head`)?.focus({ preventScroll: true }));
  }
  async function start(n: CanvasNode) {
    if (shot && onOpenProduction) {
      const current = session.snapshot().graph;
      const source = current.nodes.find(item => item.id === n.id);
      if (!source) return;
      const { draft: prepared, blocked } = prepare(source, current);
      if (blocked) { setMessage(blocked); return; }
      if (!prepared.prompt.trim()) {
        openCard(n, "content");
        setMessage(t("needPrompt"));
        return;
      }
      if (!await session.confirmSaved()) { if (mounted.current) setMessage(t("saveToUse")); return; }
      if (!mounted.current) return;
      const latest = session.snapshot().graph;
      const latestNode = latest.nodes.find(item => item.id === n.id);
      if (!latestNode || latest !== current && JSON.stringify(prepare(latestNode, latest).draft) !== JSON.stringify(prepared)) {
        setMessage(t("cardChanged")); return;
      }
      onOpenProduction(shot, prepared);
      return;
    }
    openCard(n, "content");
  }
  async function receiveFreeOutputs(originId: string, files: readonly CanvasOutputFile[]) {
    const { graph: current, status } = session.snapshot();
    const origin = current.nodes.find(node => node.id === originId);
    if (!canManage || !origin || !["ready", "saved", "saving"].includes(status)) return false;
    const nodes = [...current.nodes];
    const edges = [...current.edges];
    for (const file of files) {
      if (nodes.some(node => node.candidateId === file.asset_id)) continue;
      const output: CanvasNode = {
        ...nodeAt("candidate", pos(origin.x + nodeSize(origin).width + 76), origin.y),
        candidateId: file.asset_id, taskId: file.task_id, mediaType: file.media_type,
      };
      output.y = pos(openRow(nodes, output, output.x, output.y, ratios));
      nodes.push(output);
      edges.push({ source: origin.id, target: output.id, role: "output" });
    }
    if (nodes.length !== current.nodes.length) session.edit({ ...current, nodes, edges });
    return session.confirmSaved();
  }
  function roleFor(source: CanvasNode, target: CanvasNode): CanvasRole {
    if (source.kind === "text") return "instruction";
    if (source.kind === "blocking" || source.mediaType === "video") return "motion";
    if (source.mediaType === "image" && target.kind === "video") return "firstFrame";
    const type = source.assetId ? assetCache[source.assetId]?.type : undefined;
    if (type === "costume") return "wardrobe";
    return type === "character" ? "identity" : type === "scene" ? "environment" : "appearance";
  }
  function inputRoles(source: CanvasNode, target: CanvasNode): readonly CanvasRole[] {
    if (source.kind !== "asset") return [roleFor(source, target)];
    return canvasRoles.filter(
      (r) =>
        r !== "motion" &&
        r !== "instruction" &&
        (target.kind === "video" || (r !== "firstFrame" && r !== "lastFrame")),
    );
  }
  function drawWire(e: ReactPointerEvent<HTMLButtonElement>, source: CanvasNode) {
    const pointer = drawing.current;
    const point = pointOnCanvas({ x: e.clientX, y: e.clientY });
    if (!point || !pointer || pointer.id !== source.id) return;
    e.stopPropagation();
    if (!pointer.moved && Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) < 5) return;
    pointer.moved = true;
    const target = wireTarget(e.clientX, e.clientY);
    setWire({ source, ...point, target: target && target.id !== source.id && ["image", "video", "text"].includes(target.kind) ? target.id : undefined });
  }
  function wireTarget(x: number, y: number) {
    const id = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-canvas-node-id]")?.dataset.canvasNodeId;
    return graph.nodes.find(node => node.id === id);
  }
  function finishWire(e: ReactPointerEvent<HTMLButtonElement>, source: CanvasNode) {
    e.stopPropagation();
    const wasDragged = drawing.current?.moved;
    drawing.current = null;
    setWire(undefined);
    if (!wasDragged) return;
    consumedSocketClick.current = true;
    const target = wireTarget(e.clientX, e.clientY);
    if (target) link(source.id, target.id, roleFor(source, target));
  }
  function movingIds(id: string) {
    return selection.has(id) ? selection : new Set([id]);
  }
  function moveNodes(ids: ReadonlySet<string>, dx: number, dy: number, origins: ReadonlyMap<string, CanvasNode> = positions) {
    if (!editable || (!Math.round(dx) && !Math.round(dy))) return;
    const current = session.snapshot().graph;
    originBeforeMove.current = world.current?.getBoundingClientRect();
    session.edit({ ...current, nodes: current.nodes.map(node => {
      const origin = origins.get(node.id) ?? node;
      return ids.has(node.id) ? { ...node, x: pos(origin.x + dx), y: pos(origin.y + dy) } : node;
    }) });
  }
  function showImage(image: CanvasImageSource, trigger: HTMLButtonElement) {
    previewTrigger.current = trigger;
    setPreviewImage(image);
  }
  function closeImage() {
    const trigger = previewTrigger.current;
    setPreviewImage(undefined);
    requestAnimationFrame(() => {
      (trigger?.isConnected ? trigger : viewport.current)?.focus({ preventScroll: true });
    });
  }
  function clickNode(e: ReactMouseEvent<HTMLButtonElement>, node: CanvasNode) {
    const extend = e.shiftKey || e.metaKey || e.ctrlKey;
    if (panning && e.detail !== 0) return;
    if (menu === "connect" && selected) {
      link(selected.id, node.id, roleFor(selected, node));
      return;
    }
    setMenu(undefined);
    if (extend) {
      setOpened(undefined);
      const next = new Set(selection);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      selectCards(next);
    } else if (node.id !== expandedId) openCard(node);
  }
  function pointerStart(e: ReactPointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || (e.button !== 0 && e.button !== 1) || dragRef.current || drawing.current) return;
    const view = e.currentTarget;
    const target = e.target as Element;
    // A portalled artwork viewer shares the React event path with its canvas card.
    if (!view.contains(target)) return;
    if (e.button === 0 && !panning && target.closest("[data-canvas-edge]")) return;
    const card = target.closest<HTMLElement>("[data-canvas-node-id]");
    const handle = target.closest<HTMLButtonElement>(".xj-canvas-node-head, .xj-canvas-subject-open");
    const pan = panning || e.button === 1 || (e.pointerType === "touch" && !card);
    const mode = pan ? "pan" : card ? "move" : "select";
    suppressDragClick.current = false;
    if (mode === "move" && (!handle || !editable)) return;
    const from = mode === "select" ? pointOnCanvas({ x: e.clientX, y: e.clientY }) : undefined;
    if (mode === "select" && !from) return;
    setEdgeSelection(undefined);
    if (mode !== "move") {
      if (e.button === 1) e.preventDefault();
      setMenu(undefined);
      view.focus({ preventScroll: true });
    }
    const captureTarget = handle && mode === "move" ? handle : view;
    captureTarget.setPointerCapture(e.pointerId);
    const nodeId = mode === "move" ? card?.dataset.canvasNodeId : undefined;
    dragRef.current = {
      pointerId: e.pointerId, nodeId, mode, from, extend: e.shiftKey, ids: nodeId ? movingIds(nodeId) : new Set(),
      origins: positions,
      startX: e.clientX, startY: e.clientY, left: view.scrollLeft, top: view.scrollTop, moved: false,
    };
  }
  function pointerMove(e: ReactPointerEvent) {
    const client = { x: e.clientX, y: e.clientY };
    lastPointer.current = client;
    const base = dragRef.current;
    if (!base || base.pointerId !== e.pointerId || !viewport.current) return;
    const dx = e.clientX - base.startX,
      dy = e.clientY - base.startY;
    if (!base.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      base.moved = true;
      if (base.nodeId) {
        if (!selection.has(base.nodeId)) setMulti([]);
        if (base.nodeId !== expandedId) setOpened(undefined);
        setSelected(base.nodeId);
        setMenu(undefined);
        setMessage("");
      }
    }
    if (base.mode === "pan") {
      viewport.current.scrollLeft = base.left - dx;
      viewport.current.scrollTop = base.top - dy;
    } else if (base.mode === "select" && base.from) {
      const to = pointOnCanvas(client);
      if (to) setMarquee({ from: base.from, to });
    } else if (base.mode === "move") setDrag({ ids: base.ids, origins: base.origins, dx: dx / zoom, dy: dy / zoom });
  }
  function pointerEnd(e: ReactPointerEvent, cancel = false) {
    const base = dragRef.current;
    if (!base || base.pointerId !== e.pointerId) return;
    dragRef.current = undefined;
    setDrag(undefined);
    setMarquee(undefined);
    const dx = e.clientX - base.startX,
      dy = e.clientY - base.startY;
    suppressDragClick.current = base.moved || Math.hypot(dx, dy) >= 5;
    if (cancel || base.mode === "pan") return;
    if (base.mode === "move" && suppressDragClick.current) moveNodes(base.ids, dx / zoom, dy / zoom, base.origins);
    if (base.mode !== "select" || !base.from) return;
    const to = pointOnCanvas({ x: e.clientX, y: e.clientY });
    const next = new Set(base.extend ? selection : []);
    if (suppressDragClick.current && to) for (const id of cardsInBox(base.from, to)) next.add(id);
    selectCards(next);
  }
  const unfoldedNodes = useMemo(() => graph.nodes.filter(n => !n.group || !folded.includes(n.group)), [graph.nodes, folded]);
  const { restingNodes, layoutNodes, visibleNodes, positions } = useCanvasPositions(unfoldedNodes, ratios, activeCard, drag);
  const foundCards = menu === "search" ? graph.nodes.filter(n =>
    (nodeName(n) + " " + n.text).toLowerCase().includes(search.trim().toLowerCase())) : [];
  function cardsInBox(from: CanvasPoint, to: CanvasPoint) {
    const left = Math.min(from.x, to.x), right = Math.max(from.x, to.x);
    const top = Math.min(from.y, to.y), bottom = Math.max(from.y, to.y);
    return layoutNodes.filter(node => {
      const size = cardSize(node, ratios, activeCard);
      return node.x < right && node.x + size.width > left && node.y < bottom && node.y + size.height > top;
    }).map(node => node.id);
  }
  const boxPreview = marquee && new Set(cardsInBox(marquee.from, marquee.to));
  const { left: worldLeft, top: worldTop, width: worldW, height: worldH } = contentBounds(restingNodes, ratios);
  function fit(nodes: readonly CanvasNode[] = layoutNodes, includeEditor = true) {
    const el = viewport.current;
    if (!el) return;
    const bounds = contentBounds(nodes, ratios, includeEditor ? activeCard : undefined);
    const view = fitView(el, bounds);
    setZoom(view.zoom);
    requestAnimationFrame(() => {
      const origin = world.current?.getBoundingClientRect();
      if (!origin) return;
      const frame = el.getBoundingClientRect();
      el.scrollBy(origin.left - frame.left + (bounds.left + bounds.width / 2) * view.zoom - el.clientWidth / 2,
        origin.top - frame.top + (bounds.top + bounds.height / 2) * view.zoom - el.clientHeight / 2);
    });
  }
  function arrange() {
    if (!editable) return;
    const current = session.snapshot().graph;
    const nodes = arrangeCanvas(current, ratios);
    if (nodes.some((n, i) => n.x !== current.nodes[i].x || n.y !== current.nodes[i].y))
      session.edit({ ...current, nodes });
    setMenu(undefined);
    setEdgeSelection(undefined);
    setOpened(undefined);
    fit(nodes.filter(n => !n.group || !folded.includes(n.group)), false);
  }
  const loading = state.status === "loading";
  useEffect(() => {
    const view = viewport.current;
    if (!view) return;
    function scaleAtPointer(event: WheelEvent) {
      const surface = world.current;
      if (!(event.ctrlKey || event.metaKey) || !view || !surface) return;
      event.preventDefault();
      const before = surface.getBoundingClientRect();
      const x = (event.clientX - before.left) / zoom,
        y = (event.clientY - before.top) / zoom;
      const next = clamp(zoom * Math.exp(-event.deltaY * 0.008), 0.12, 1.8);
      setZoom(next);
      requestAnimationFrame(() => {
        const after = surface.getBoundingClientRect();
        view.scrollLeft += after.left + x * next - event.clientX;
        view.scrollTop += after.top + y * next - event.clientY;
      });
    }
    view.addEventListener("wheel", scaleAtPointer, { passive: false });
    return () => view.removeEventListener("wheel", scaleAtPointer);
  }, [zoom]);
  const viewKey = JSON.stringify([
    "xj-canvas-studio-view",
    getSessionEpoch(),
    workspaceId,
    projectId,
    boardId,
    shotId,
  ]);
  const initialView = useRef<{ key: string; pending?: ReturnType<typeof openingView> }>(undefined);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (loading || !el) return;
    if (initialView.current?.key !== viewKey) {
      initialView.current = { key: viewKey, pending: openingView(el, session.snapshot().graph.nodes, viewKey) };
    }
    const saved = initialView.current.pending;
    if (!saved) return;
    if (zoom !== saved.zoom) { setZoom(saved.zoom); return; }
    // Apply offsets against the scaled world before the creator can interact with it.
    el.scrollLeft = saved.left;
    el.scrollTop = saved.top;
    initialView.current.pending = undefined;
  }, [loading, session, viewKey, zoom]);
  useEffect(() => {
    const el = viewport.current;
    if (!el || loading) return;
    function save() {
      if (!el) return;
      try {
        const canvasWidth = surface.current?.clientWidth ?? el.clientWidth;
        sessionStorage.setItem(viewKey, JSON.stringify({ zoom, left: el.scrollLeft, top: el.scrollTop, width: canvasWidth }));
      } catch {
        /* View preferences are optional. */
      }
    }
    el.addEventListener("scroll", save, { passive: true });
    const timer = window.setTimeout(save, 250);
    return () => {
      clearTimeout(timer);
      el.removeEventListener("scroll", save);
    };
  }, [loading, viewKey, zoom]);
  useEffect(() => {
    if (shot || menu !== "assign") return;
    const abort = new AbortController();
    void readScopeShots(api, scope, undefined, abort.signal)
      .then((items) => {
        if (!abort.signal.aborted) setFreeShots(items);
      })
      .catch(() => {
        if (!abort.signal.aborted) setMessage(t("error"));
      });
    return () => abort.abort();
  }, [menu, shot, scope, api, t]);
  function groupItems() {
    if (!editable || !selection.size) return;
    const id = crypto.randomUUID(),
      name = t("group") + " " + (graph.groups.length + 1);
    const movedGroups = new Set(graph.nodes.filter(node => selection.has(node.id)).map(node => node.group));
    const remaining = new Set(graph.nodes.filter(node => !selection.has(node.id)).map(node => node.group));
    const groups = graph.groups.filter(group => !movedGroups.has(group.id) || remaining.has(group.id));
    if (groups.length >= canvasGroupLimit) {
      setMessage(t("cardCapacity"));
      return;
    }
    session.edit({
      ...graph,
      groups: [...groups, { id, name }],
      nodes: graph.nodes.map(node => selection.has(node.id) ? { ...node, group: id } : node),
    });
    setMenu(undefined);
  }
  function saveTemplate() {
    const found = multi.length ? new Set(multi) : new Set(graph.nodes.map((n) => n.id));
    const data = {
      format: "xingjing-canvas",
      version: 1,
      graph: {
        nodes: graph.nodes
          .filter((n) => found.has(n.id))
          .map((n) => ({
            ...n,
            text: canvasNodeText(n, shot),
            directionSource: undefined,
            assetId: undefined,
            versionId: undefined,
            candidateId: undefined,
            taskId: undefined,
            kind: n.kind === "candidate" ? "asset" : n.kind,
          })),
        edges: graph.edges.filter((e) => e.role !== "output" && found.has(e.source) && found.has(e.target)),
        groups: graph.groups,
      },
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "xingjing-canvas.json";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMenu(undefined);
  }
  async function applyTemplate(file?: File) {
    if (!file || !editable) return;
    try {
      if (file.size > 1_000_000) throw Error();
      const data = JSON.parse(await file.text()) as { format: string; version: number; graph: CanvasGraph };
      if (
        data.format !== "xingjing-canvas" ||
        data.version !== 1 ||
        !Array.isArray(data.graph?.nodes) ||
        !Array.isArray(data.graph.edges) ||
        data.graph.nodes.length > 200
      )
        throw Error();
      const ids = new Map(data.graph.nodes.map((n) => [n.id, crypto.randomUUID()]));
      const prior = session.snapshot().graph,
        dx = prior.nodes.length ? Math.max(...prior.nodes.map((n) => n.x)) + width + 90 : 0;
      const nodes = data.graph.nodes.map((n) => {
        if (!(n.kind in icons) || !Number.isFinite(n.x) || !Number.isFinite(n.y)) throw Error();
        return {
          ...nodeAt(n.kind === "candidate" ? "asset" : n.kind, pos(n.x + dx), pos(n.y)),
          id: ids.get(n.id)!,
          title: String(n.title ?? "").slice(0, 260),
          text: String(n.text ?? "").slice(0, 24000),
          preserve: typeof n.preserve === "string" ? n.preserve.slice(0, 1600) : undefined,
        };
      });
      let next: CanvasGraph = { ...prior, nodes: [...prior.nodes, ...nodes] };
      for (const edge of data.graph.edges) {
        if (edge.role === "output") continue;
        const source = ids.get(edge.source),
          target = ids.get(edge.target);
        if (!source || !target || !canvasRoles.includes(edge.role)) throw Error();
        const update = linkNodes(next, source, target, edge.role);
        if (!update) throw Error();
        next = update;
      }
      session.edit(next);
      setMenu(undefined);
      if (nodes[0]) focusNode(nodes[0]);
    } catch {
      setMessage(t("badTemplate"));
    }
    if (template.current) template.current.value = "";
  }
  async function assign(target: ShotItem) {
    if (!projectId || assignBusy) return;
    setAssignBusy(true);
    try {
      const fetcher = (await import("@/utils/auth")).createAuthenticatedFetcher({ workspaceId });
      const path =
        "/api/v1/projects/" +
        encodeURIComponent(projectId) +
        "/creative-canvas?" +
        new URLSearchParams({ storyboardId: target.storyboardId, shotId: target.id }).toString();
      const read = await fetcher(path);
      if (!read.ok) throw Error();
      const existing = ((await read.json()) as { data: { revision: number; graph: CanvasGraph | null } })
        .data;
      const base = existing.graph ?? seedCanvas(target);
      const selectedNodes = new Set<string>();
      const pending = selected ? [selected.id] : [];
      while (pending.length) {
        const id = pending.pop()!;
        if (selectedNodes.has(id)) continue;
        selectedNodes.add(id);
        graph.edges.filter((e) => e.target === id).forEach((e) => pending.push(e.source));
      }
      const copies = graph.nodes.filter((n) => selectedNodes.has(n.id));
      if (!copies.length) throw Error();
      const ids = new Map(copies.map((n) => [n.id, crypto.randomUUID()]));
      const dx = Math.max(0, ...base.nodes.map((n) => n.x)) + width + 75;
      const next = {
        ...base,
        nodes: [
          ...base.nodes,
          ...copies.map((n) => ({ ...n, id: ids.get(n.id)!, chatTaskId: undefined, group: undefined, x: pos(n.x + dx) })),
        ],
        edges: [
          ...base.edges,
          ...graph.edges
            .filter((e) => ids.has(e.source) && ids.has(e.target))
            .map((e) => ({ ...e, source: ids.get(e.source)!, target: ids.get(e.target)! })),
        ],
      };
      const response = await fetcher(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: existing.revision, graph: next }),
      });
      if (!response.ok) throw Error();
      const search = new URLSearchParams(location.search);
      search.set("view", "canvas");
      search.set("boardId", target.storyboardId);
      search.delete("storyboardId");
      search.set("shotId", target.id);
      if (target.episodeId) search.set("episodeId", target.episodeId);
      await session.flush();
      window.location.assign(location.pathname + "?" + search.toString());
    } catch {
      setMessage(t("error"));
      setAssignBusy(false);
    }
  }
  const scopedMedia = (n: CanvasNode, useAlternative = false) => {
    if (n.candidateId) {
      const item = media.find((v) => v.id === n.candidateId);
      const full = item?.url || ((n.taskId || item?.taskId) && projectId ? resourcePath(n.candidateId, projectId) : undefined);
      const fullKind = item?.kind ?? n.mediaType ?? "image";
      const url = item?.thumbnail || full;
      if (url) return { url, full, fullKind, kind: item?.thumbnail ? "image" as const : fullKind, scope };
    }
    if (n.assetId) {
      if (assetCache[n.assetId]?.type === "voice" || assetRows.some(row => row.id === n.assetId && row.reason === "voice")) return;
      const result = resolveCanvasAsset(n, assetCache[n.assetId], assetRows, projectId);
      const alternative = useAlternative && !result.visual ? result.alternatives[0] : undefined;
      const visual = result.visual ?? alternative?.visual;
      if (visual) return { ...visual, scope: { ...scope, projectId: visual.projectId }, alternateVersion: alternative?.versionNo };
    }
    return undefined;
  };
  const latestOutput = useMemo(() => {
    const byId = new Map(graph.nodes.map(node => [node.id, node]));
    const outputs = new Map<string, CanvasNode>();
    for (const edge of graph.edges) {
      const target = byId.get(edge.target);
      if (edge.role === "output" && target?.candidateId) outputs.set(edge.source, target);
    }
    return outputs;
  }, [graph]);
  const shelfTarget = shelf?.targetId ? graph.nodes.find(node => node.id === shelf.targetId) : undefined;
  const shelfEntries: CanvasShelfEntry[] = shelf ? graph.nodes.flatMap(node => {
    if (node.kind !== "asset" && node.kind !== "candidate") return [];
    const kind = node.kind === "asset" ? (node.assetId && assetCache[node.assetId]?.type) || "asset"
      : node.mediaType ?? media.find(item => item.id === node.candidateId)?.kind ?? "image";
    const image = scopedMedia(node, true);
    return [{ id: node.id, name: nodeName(node), kind, media: image?.url ? {
      url: image.url, kind: image.kind, scope: image.scope,
    } : undefined, alternateVersion: image && "alternateVersion" in image ? image.alternateVersion : undefined }];
  }) : [];
  const selectedAsset = openNode?.assetId
    ? resolveCanvasAsset(openNode, assetCache[openNode.assetId], assetRows, projectId)
    : undefined;
  const selectedLinks = openNode ? graph.edges.filter((edge) => edge.target === openNode.id) : [];
  const outgoingLinks = openNode ? graph.edges.filter(edge => edge.source === openNode.id) : [];
  const promptCard = !!openNode && !!projectId && !directionEditor && (openNode.kind === "text" || isGenerator(openNode));
  const linkedGenerators = openNode?.kind === "text" ? outgoingLinks.flatMap(edge => {
    const target = graph.nodes.find(item => item.id === edge.target);
    return target && (target.kind === "image" || target.kind === "video")
      ? [{ value: target.id, kind: target.kind, name: nodeName(target), node: target }] : [];
  }) : [];
  const destinations = [...linkedGenerators, ...(["image", "video"] as const).filter(kind => !linkedGenerators.some(item => item.kind === kind))
    .map(kind => ({ value: "new:" + kind, name: t(kind === "image" ? "imageNode" : "videoNode"), kind, node: undefined }))];
  const destination = (delivery?.card === openNode?.id && destinations.find(item => item.value === delivery?.target)) || destinations[0];
  const generatorOpen = !shot && openNode && isGenerator(openNode) && cardView === "content";
  const openDraft = openNode && (isGenerator(openNode) || openNode.kind === "text") ? prepare(openNode) : undefined;
  const composer = generatorOpen ? openDraft : undefined;
  const excludedInputs = !shot && openNode && openDraft && isGenerator(openNode)
    ? canvasInputChoice(scope, openNode.id, openDraft.draft).excluded : [];
  const writingInputs = openDraft?.inputs.filter(item => !item.selector || !excludedInputs.includes(item.selector)) ?? [];
  function currentChatTarget(): CanvasChatTarget | undefined {
    const node = openNode;
    if (!node || !editable) return;
    if (node.kind === "candidate" && node.candidateId) {
      const output = media.find(item => item.id === node.candidateId);
      const kind = node.mediaType ?? output?.kind ?? "image";
      return { nodeId: node.id, kind: "candidate", media: kind, expectedOutput: node.candidateId,
        sourceCandidate: { id: node.candidateId, taskId: node.taskId ?? output?.taskId, mediaType: kind } };
    }
    if (node.kind === "asset" && node.assetId && selectedAsset) {
      const asset = assetCache[node.assetId], row = assetRows.find(item => item.id === node.assetId);
      if (asset?.type === "voice" || row?.reason === "voice") return;
      const variant = selectedAsset.visual ? selectedAsset : selectedAsset.alternatives[0];
      const versionId = variant?.versionId ?? selectedAsset.versionId;
      return { nodeId: node.id, kind: "asset", media: "image", assetId: node.assetId, versionId,
        expectedOutput: variant?.visual?.outputId,
        references: variant?.visual && versionId ? [{ assetId: variant.sourceAssetId ?? node.assetId, versionId, role: "appearance" }] : [],
        blocked: row?.reason === "permission" || !variant?.visual && (!asset || row?.reason === "unavailable")
          || !!variant?.visual && !versionId };
    }
    if (isGenerator(node) && openDraft) {
      const draft = openDraft.draft;
      return generatorChatTarget(node, { ...draft, references: draft.references.filter(ref => !excludedInputs.includes(ref.assetId)),
        sourceCandidate: draft.sourceCandidate && !excludedInputs.includes(draft.sourceCandidate.id) ? draft.sourceCandidate : undefined }, !!openDraft.blocked);
    }
  }
  const chatTarget = currentChatTarget();
  function renderChatRun(run: CanvasChatRun, latest: boolean) {
    if (!openNode) return null;
    const id = openNode.id;
    return <CanvasChatOutput api={api} scope={scope} run={run}
      onAccepted={latest && editable ? taskId => {
        const current = session.snapshot().graph.nodes.find(item => item.id === id);
        if (current && current.chatTaskId !== taskId) patchNode(id, { chatTaskId: taskId });
      } : undefined}
      onOutputs={latest && editable ? files => receiveFreeOutputs(id, files) : undefined}/>;
  }
  const resultSources = new Set(openNode && isGenerator(openNode) ? [openNode.id] :
    openNode?.kind === "text" ? outgoingLinks.filter(edge => edge.role === "instruction").map(edge => edge.target) : []);
  const cardResults = graph.edges.filter(edge => resultSources.has(edge.source) && edge.role === "output").flatMap(edge => {
    const n = graph.nodes.find(item => item.id === edge.target);
    if (openNode && isGenerator(openNode) && latestOutput.get(openNode.id)?.id === n?.id) return [];
    const result = n && scopedMedia(n);
    return n?.candidateId && result?.url ? [{ id: n.id, kind: result.full ? n.mediaType ?? result.kind : result.kind, url: result.full ?? result.url }] : [];
  });
  const originEdge = !shot && openNode?.kind === "candidate" && selectedLinks.find(edge => edge.role === "output");
  const originCard = originEdge ? graph.nodes.find(n => n.id === originEdge.source && (n.kind === "image" || n.kind === "video")) : undefined;
  const showDetails = !!openNode && (cardView === "properties" || (cardView === "content" && !promptCard));
  const candidateTask = useCurrentTask(api, scope, !shot && showDetails && openNode?.kind === "candidate" ? openNode.taskId : undefined);
  const recorded = candidateTask.state?.receipt?.productionTrace;
  useLayoutEffect(() => {
    const view = viewport.current, space = world.current, tool = edgeTool.current;
    if (!view || !space || !tool || !edgeAnchor || !selectedEdge) return;
    const position = () => {
      const frame = view.getBoundingClientRect(), origin = space.getBoundingClientRect();
      const x = origin.left + edgeAnchor.x * zoom - frame.left;
      const y = origin.top + edgeAnchor.y * zoom - frame.top;
      const half = tool.offsetWidth / 2, h = tool.offsetHeight;
      tool.style.left = clamp(x, half + 8, view.clientWidth - half - 8) + "px";
      tool.style.top = clamp(y < h + 24 ? y + 14 : y - h - 14, 8, view.clientHeight - h - 8) + "px";
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(view);
    observer.observe(tool);
    view.addEventListener("scroll", position, { passive: true });
    return () => { observer.disconnect(); view.removeEventListener("scroll", position); };
  }, [contextMenu, edgeAnchor, selectedEdge, zoom, worldLeft, worldTop, worldW, worldH]);
  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view || !expandedId) return;
    const card = view.querySelector<HTMLElement>(`[data-canvas-node-id="${CSS.escape(expandedId)}"]`);
    if (!card) return;
    const reveal = () => {
      const width = card.offsetWidth, height = card.offsetHeight;
      const subject = card.querySelector<HTMLElement>(".xj-canvas-subject, .xj-brief-draft");
      const box = card.getBoundingClientRect();
      const area = subject?.getBoundingClientRect();
      const portY = area && area.height && box.height
        ? Math.round((area.top - box.top + area.height / 2) * height / box.height) : undefined;
      setOpenSize(previous => previous?.id === expandedId && previous.width === width && previous.height === height && previous.portY === portY
        ? previous : { id: expandedId, width, height, portY });
      if (dragRef.current?.moved || drawing.current) return;
      const frame = view.getBoundingClientRect();
      const delta = (start: number, end: number, low: number, high: number) =>
        end - start > high - low ? (start + end - low - high) / 2 :
          start < low ? start - low : end > high ? end - high : 0;
      view.scrollBy(delta(box.left, box.right, frame.left + 22, frame.right - 22),
        delta(box.top, box.bottom, frame.top + 16, frame.bottom - 54));
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(view);
    observer.observe(card);
    const subject = card.querySelector(".xj-canvas-subject, .xj-brief-draft");
    if (subject) observer.observe(subject);
    card.querySelector<HTMLElement>(".xj-canvas-node-head")?.focus({ preventScroll: true });
    return () => observer.disconnect();
  }, [expandedId, cardView]);
  const edgeNames = (edge: CanvasEdge) => {
    const from = graph.nodes.find(n => n.id === edge.source), to = graph.nodes.find(n => n.id === edge.target);
    return { from: from ? nodeName(from) : "", to: to ? nodeName(to) : "" };
  };
  const workspace = useRef<HTMLElement>(null);
  const iconButton = (
    key: Parameters<typeof t>[0],
    icon: React.ReactNode,
    fn: () => void,
    disabled = false,
    active?: boolean,
  ) => (
    <button
      type="button"
      className="xj-canvas-icon"
      aria-label={t(key)}
      title={t(key)}
      aria-pressed={active}
      onClick={fn}
      disabled={disabled}
    >
      {icon}
    </button>
  );
  const cardDetails = showDetails && openNode && (
    <section className="xj-card-details" aria-label={t("cardDetails")}>
      {directionEditor}
      {!shot && openNode.kind === "candidate" && openNode.taskId && <div className="xj-canvas-result-record">
        {recorded && <p>{[recorded.settings.model, recorded.settings.aspect_ratio,
          typeof recorded.settings.duration_seconds === "number" && t("seconds", { n: recorded.settings.duration_seconds })].filter(Boolean).join(" · ")}</p>}
        <details key={openNode.id}><summary>{production("productionInputs")}</summary>
          {recorded ? <ProductionInputs preview={{ prompt: recorded.prompt, trace: recorded }} prompt={recorded.prompt} editable={false} onChange={() => undefined}/>
            : <p role="status">{production(candidateTask.state ? "inputsUnavailable" : "loadingInputs")}
              {candidateTask.state?.failed && <button type="button" onClick={candidateTask.retry}>{t("retry")}</button>}</p>}
        </details>
      </div>}
      {selectedAsset && (
        <div className="xj-canvas-ref-details">
          {selectedAsset.versionNo && (
            <strong>{t("boundVersion", { version: selectedAsset.versionNo })}</strong>
          )}
          {selectedAsset.description && <p>{selectedAsset.description}</p>}
          {selectedAsset.alternatives.map(alternative => (
            <button
              type="button"
              key={alternative.versionId}
              disabled={!editable}
              onClick={() => patchNode(openNode.id, { versionId: alternative.versionId })}
            >
              <CanvasMedia
                scope={{ ...scope, projectId: alternative.visual.projectId }}
                url={alternative.visual.url}
                kind={alternative.visual.kind}
                title={t("availableRef", { version: alternative.versionNo })}
              />
              {[alternative.artworkKind && inputText(alternative.artworkKind), t("useRefVersion", { version: alternative.versionNo }),
                alternative.sourceName && inputText("reuseSource", { name: alternative.sourceName })].filter(Boolean).join(" · ")}
            </button>
          ))}
        </div>
      )}
      {!directionEditor && openNode.id === "direction" && shot && openNode.directionSource === "card" && editable &&
        <button type="button" onClick={() => patchNode(openNode.id, { text: shot.prompt ?? "", directionSource: undefined })}>{t("useShotDirection")}</button>}
      {!directionEditor &&
        !(openNode.id === "direction" && shot) &&
        ["text", "image", "video"].includes(openNode.kind) && (
          <div className="xj-canvas-card-fields">
            <label>{t("name")}<input value={openNode.title} placeholder={nodeName(openNode)}
              readOnly={!editable} maxLength={260} onChange={e => patchNode(openNode.id, { title: e.target.value })} /></label>
            {!promptCard && <label>{t("prompt")}
              <textarea placeholder={t("notePlaceholder")} value={openNode.text} maxLength={24000}
                readOnly={!editable} onChange={e => patchNode(openNode.id, { text: e.target.value })} />
            </label>}
          </div>
        )}
      {openNode.kind === "blocking" && (
        <CanvasBlocking
          marks={openNode.marks ?? []}
          onChange={(marks) => patchNode(openNode.id, { marks })}
          editable={editable}
        />
      )}
      {openNode.kind === "asset" &&
        (!openNode.assetId ? (
          <button type="button" disabled={!editable} onClick={() => openAssetShelf(false, openNode.id)}>
            {t("unbound")}
          </button>
        ) : (
          <a
            className="xj-canvas-link"
            href={`/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId ?? "")}/asset-editor/${encodeURIComponent(openNode.assetId)}${scope.episodeId ? "?" + new URLSearchParams({ episodeId: scope.episodeId }).toString() : ""}`}
          >
            {t("origin")}
            <ArrowRight size={14} />
          </a>
        ))}
      {!!selectedLinks.length && <h4 className="xj-canvas-section-title">{t("connected")}</h4>}
      {!!selectedLinks.length && (
        <ul className="xj-canvas-inputs">
          {selectedLinks.map((edge) => {
            const source = graph.nodes.find((n) => n.id === edge.source);
            if (!source) return null;
            const roles = inputRoles(source, openNode);
            return (
              <li key={edge.source}>
                <span>{nodeName(source)}</span>
                {edge.role === "output" || roles.length === 1 ? (
                  <small>{t(edge.role === "output" ? "output" : roles[0])}</small>
                ) : (
                  <select
                    disabled={!editable}
                    aria-label={t("linked")}
                    value={edge.role}
                    onChange={(e) => link(edge.source, edge.target, e.target.value as CanvasRole)}
                  >
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {t(r)}
                      </option>
                    ))}
                  </select>
                )}
                {editable && <button type="button" className="xj-canvas-icon"
                  title={t("disconnectEdge")} aria-label={t("disconnectEdge") + " · " + nodeName(source)}
                  onClick={() => disconnect(edge)}><Unlink2 size={15} /></button>}
              </li>
            );
          })}
        </ul>
      )}
      {!!outgoingLinks.length && <>
        <h4 className="xj-canvas-section-title">{t("outputs")}</h4>
        <ul className="xj-canvas-inputs">{outgoingLinks.map(edge => {
          const target = graph.nodes.find(n => n.id === edge.target);
          return target && <li key={target.id}><ArrowRight size={13} /><span>{nodeName(target)}</span>
            <small>{t(edge.role)}</small>
            {editable && <button type="button" className="xj-canvas-icon" title={t("disconnectEdge")}
              aria-label={t("disconnectEdge") + " · " + nodeName(target)} onClick={() => disconnect(edge)}><Unlink2 size={15} /></button>}
          </li>;
        })}</ul>
      </>}
      <div className="xj-canvas-inspect-actions">
        {originCard && editable && <button type="button" className="xj-canvas-primary" onClick={() => openCard(originCard, "content")}>
          <ArrowLeft size={15}/>{t("editOrigin")} · {nodeName(originCard)}
        </button>}
        {shot && isGenerator(openNode) && !promptCard && (
          <button
            className="xj-canvas-primary"
            type="button"
            disabled={!editable}
            onClick={() => void start(openNode)}
          >
            <Sparkles size={15} />
            {t(openNode.kind === "image" ? "makeImage" : "makeVideo")}
          </button>
        )}
        {openNode.kind === "candidate" && shot && (
          <button
            type="button"
            className="xj-canvas-primary"
            onClick={() => onOpenProduction?.(shot, undefined, openNode.candidateId)}
          >
            {t("openCandidate")}
          </button>
        )}
        {!directionEditor && openNode.id === "direction" && shot && onEditShot && (
          <button
            id={"canvas-direction-edit-" + shot.id}
            type="button"
            onClick={() => onEditShot(shot)}
          >
            {t("inspect")}
          </button>
        )}
        {!shot && (
          <button type="button" disabled={!editable} onClick={() => setMenu("assign")}>
            {t("assign")}
          </button>
        )}
      </div>
      {editable && (
        <div className="xj-canvas-inspect-tools">
          {iconButton("attach", <Link2 size={16} />, () => setMenu("connect"))}
          <button
            type="button"
            className="xj-canvas-icon"
            aria-label={t("fork")}
            title={t("fork")}
            onClick={() => duplicate(openNode)}
          >
            <Copy size={16} />
          </button>
          <button className="xj-canvas-icon" type="button" aria-label={t("remove")} title={t("remove")}
            onClick={() => removeCards(new Set([openNode.id]))}><Trash2 size={16} aria-hidden="true"/></button>
        </div>
      )}
    </section>
  );
  function conversationModes(n: CanvasNode): ComposerMode[] {
    if (!editable || directionEditor) return [];
    const kinds: ("image" | "video")[] = n.kind === "image" || n.kind === "video" ? [n.kind] : n.mediaType === "video" ? ["video"] : ["image", "video"];
    return kinds.map(kind => ({
      kind, title: t(kind === "image" ? "imageNode" : "videoNode"), hint: t(isGenerator(n) ? "returnModeHint" : "connectModeHint"),
    }));
  }
  async function applyCardDirection(source: CanvasNode, text: string, target = destination) {
    if (!editable || !target) return;
    updateBrief(source.id, text);
    if (isGenerator(source)) { await start(source); return; }
    if (!await session.confirmSaved()) { if (mounted.current) setMessage(t("saveToUse")); return; }
    if (!mounted.current) return;
    const current = session.snapshot().graph;
    const saved = current.nodes.find(item => item.id === source.id);
    if (!saved || canvasNodeText(saved, shot).trim() !== text.trim()) { setMessage(t("cardChanged")); return; }
    const targetId = target.node?.id;
    const generator = targetId ? current.nodes.find(item => item.id === targetId &&
      current.edges.some(edge => edge.source === source.id && edge.target === item.id)) : placeNew(target.kind, saved)?.node;
    if (!generator) { setMessage(t("cardChanged")); return; }
    if (shot) await start(generator);
    else { focusNode(generator); openCard(generator); }
  }
  const cardConversation = (cardView === "discussion" || promptCard && !composer && cardView === "content") && projectId && openNode && (
    <CreativeAssistant
      scope={{ workspaceId, projectId }}
      scopeKey={
        shot && openNode.id === "direction"
          ? shot.id
          : ["canvas", shot?.id ?? "free", openNode.id].join(":")
      }
      topic="shot"
      versionKey={shot?.version ?? 1}
      briefEditor={promptCard ? {
        value: canvasNodeText(openNode, shot), onChange: value => updateBrief(openNode.id, value),
        action: openNode.kind === "image" ? "shotImage" : openNode.kind === "video" ? "shotVideo" : "rewriteShotDescription",
        label: t(openNode.kind === "text" ? openNode.id === "direction" ? "direction" : "ideaDraft" : openNode.kind === "image" ? "imageBrief" : "videoBrief"),
        placeholder: openNode.kind === "text" ? t("ideaHint") : openDraft?.draft.prompt || t(openNode.kind === "image" ? "imageHint" : "videoHint"),
        maxLength: 24000, disabled: !editable,
        primary: openNode.kind === "text" && editable && <label className="xj-card-destination">
          <span>{t("useOnCard")}</span><select value={destination?.value} onChange={event => setDelivery({ card: openNode.id, target: event.target.value })}>
            {destinations.map(item => <option key={item.value} value={item.value}>{item.name}</option>)}
          </select>
        </label>,
        primaryLabel: t(openNode.kind === "text" ? "useDirection" : "prepare"),
        onPrimary: editable ? value => applyCardDirection(openNode, value) : undefined,
      } : undefined}
      context={{
        title: [shot?.shotNo, nodeName(openNode)].filter(Boolean).join(" · "),
        prompt: openNode.kind === "image" || openNode.kind === "video"
          ? openDraft?.draft.prompt
          : openNode.kind === "blocking" ? linkedInput(openNode.marks ?? [])
            : canvasNodeText(openNode, shot) || selectedAsset?.description || (openNode.kind === "asset" ? nodeName(openNode) : shot?.prompt),
        canvasTarget: chatTarget,
        workingPrompt: canvasNodeText(openNode, shot),
        medium: chatTarget?.media ?? (openNode.kind === "video" ? "video" : openNode.kind === "image" ? "image" : undefined),
        cardBrief: cardWritingBrief(openNode, writingInputs),
        ...(shot ? { shotSource: { board: shot.storyboardId, shot: shot.id, version: shot.version } } : {}),
      }}
      linkedMedia={chatSources(writingInputs, t)}
      cardHost={{
        label: t("chat") + " · " + nodeName(openNode),
        placeholder: t(chatTarget ? chatTarget.media === "video" ? "chatEditVideo" : chatTarget.expectedOutput ? "chatEditImage" : "chatMakeImage"
          : isIdea(openNode) ? "discussIdea" : "discussCard"),
        renderRun: renderChatRun,
        modes: conversationModes(openNode),
        onMode: (kind, text) => {
          if (promptCard) return applyCardDirection(openNode, text, destinations.find(item => item.kind === kind));
          else placeNew(kind, openNode, text ? { text } : {});
        },
        skills: (openNode.kind === "image" ? canvasSkills.image : openNode.kind === "video" ? canvasSkills.video : [...canvasSkills.image, ...canvasSkills.video])
          .map(s => ({ id: s.title, title: t(s.title), hint: t(s.hint), instruction: t(s.ask), reference: skillReference(s) })),
        results: cardResults.length > 0 ? <section className="xj-chat-gallery" aria-label={t("cardWorks", { n: cardResults.length })}>
          <h4>{t("cardWorks", { n: cardResults.length })}</h4>
          <div>{cardResults.map((item, i) => <figure key={item.id}><CanvasMedia scope={scope} kind={item.kind} url={item.url}
            title={t("resultNumber", { n: i + 1 })} controls={item.kind === "video"}/></figure>)}</div>
        </section> : undefined,
        appendLabel: isIdea(openNode) ? t("appendReply") : undefined,
        onAppend: isIdea(openNode) && editable ? text => saveReply(openNode.id, text, true) : undefined,
        applyLabel: isIdea(openNode) ? t("replaceIdea") : undefined,
      }}
      onShotApplied={onRefresh}
      writingAction={shot && openNode.id === "direction" ? "rewriteShotDescription" : undefined}
      onClose={() => openCard(openNode, "content")}
      canApply={(proposal) =>
        editable &&
        ["text", "image", "video"].includes(openNode.kind) &&
        !!(proposal.replacementText || proposal.prompt)
      }
      onApply={
        editable
          ? (proposal) => {
              const value = proposal.replacementText || proposal.prompt;
              return saveReply(openNode.id, value || "", false);
            }
          : undefined
      }
    />
  );
  function paletteTool({ kind, label, action }: (typeof addTools)[number]) {
    const Icon = icons[kind];
    return <CanvasPaletteItem key={kind} label={t(label)} hint={t(action)} disabled={!editable}
      onChoose={point => {
        const drop = point && dropLocation(point);
        if (!point || drop) placeNew(kind, undefined, {}, drop);
      }}><Icon size={18} aria-hidden="true"/><span>{t(label)}</span></CanvasPaletteItem>;
  }

  return (
    <section
      className="xj-creation-canvas"
      ref={workspace}
      aria-label={t(shot ? "canvas" : "free")}
      data-canvas-kind={shot ? "shot" : "free"}
      onCopy={e => {
        const target = e.target as Element;
        if (!surface.current?.contains(target) || target.closest(textFields) || !selection.size) return;
        e.preventDefault();
        copyCards();
        e.clipboardData.setData("text/plain", graph.nodes.filter(node => selection.has(node.id)).map(nodeName).join("\n"));
      }}
      onPaste={e => {
        const target = e.target as Element;
        if (!editable || !surface.current?.contains(target) || target.closest(textFields) || !readCanvasClipboard(clipboardScope)) return;
        e.preventDefault();
        pasteCards();
      }}
      onKeyDownCapture={e => {
        const target = e.target as Element;
        if (!workspace.current?.contains(target) || e.nativeEvent.isComposing ||
          target.closest("dialog, .xj-creative-panel, .xj-card-skills, .xj-card-reference-picker, .xj-canvas-context")) return;
        if (e.key === "Escape" && !target.closest("select")) {
          if (shelf && target.closest(".xj-canvas-shelf")) { e.preventDefault(); closeAssetShelf(); return; }
          if (wire) { drawing.current = null; setWire(undefined); }
          else if (menu) { setMenu(undefined); setBranchFrom(undefined); }
          else if (shelf) { e.preventDefault(); closeAssetShelf(); return; }
          else if (selectedEdge) setEdgeSelection(undefined);
          else if (openNode && !directionEditor) { e.preventDefault(); closeCard(); return; }
          else if (!target.closest("input, textarea, [contenteditable]") && selection.size) selectCards(new Set());
          else return;
          e.preventDefault();
          viewport.current?.focus({ preventScroll: true });
          return;
        }
        if (target.closest(textFields) || !surface.current?.contains(target)) return;
        if (e.code === "Space" && target === viewport.current && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          setSpacePan(true);
          return;
        }
        if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
          const bounds = target.getBoundingClientRect();
          if (openCanvasContext(target, { x: bounds.left + 24, y: bounds.top + 24 })) e.preventDefault();
          return;
        }
        if ((e.metaKey || e.ctrlKey) && !e.altKey) {
          const key = e.key.toLowerCase();
          if (key === "a") selectAllCards();
          else if (key === "c" && selection.size) copyCards();
          else if (key === "v" && editable && readCanvasClipboard(clipboardScope) && !e.repeat) pasteCards();
          else if (editable && (key === "z" || key === "y")) {
            if (key === "y" || e.shiftKey) session.redo(); else session.undo();
            setEdgeSelection(undefined);
          } else return;
          e.preventDefault();
          return;
        }
        if (editable && (e.key === "Delete" || e.key === "Backspace") && (selectedEdge || selection.size)) {
          e.preventDefault();
          if (selectedEdge) disconnect(selectedEdge);
          else removeCards();
        }
      }}
    >
      <div className="xj-canvas-caption">
        <div>
          {onBack && iconButton("back", <ArrowLeft size={16} />, onBack)}
          <span className="xj-canvas-title-icon"><Layers size={16} /></span>
          <strong className="xj-canvas-scope-name">{shot?.shotNo ?? [projectName, t("sharedCanvas")].filter(Boolean).join(" · ")}</strong>
          <span className="xj-canvas-count">{t("itemsCount", { n: graph.nodes.length })}</span>
          {!shot && canManage && <div className="xj-canvas-shot-receipt" aria-live="polite">
            {graph.nodes.map(n => {
              const command = commands[n.id];
              if (!command || command.collected || (generatorOpen && n.id === openNode.id) || !isGenerator(n)) return null;
              return <CanvasRunStatus key={n.id + command.key} scope={scope} command={command}
                onUpdate={value => rememberRun(n.id, value)} onOutputs={files => receiveFreeOutputs(n.id, files)}
                onOpen={() => {
                  openCard(n, "content");
                }}/>;
            })}
          </div>}
          {shot && <div className="xj-canvas-shot-receipt" aria-live="polite">
            {work && <button type="button" onClick={() => onOpenProduction?.(shot)}
              title={t("showReceipt")} className="xj-canvas-receipt-link">
              {workMedium && t(workMedium) + " · "}{production(work)}
            </button>}
            {!!awaitingReview.length && <button type="button" className="xj-canvas-review-link"
              onClick={() => onOpenProduction?.(shot, undefined, awaitingReview.at(-1)?.id)}>
              <ImageIcon size={14} aria-hidden="true" />{t("reviewCandidates", { n: awaitingReview.length })}
            </button>}
          </div>}
        </div>
        <div>
          {state.status !== "ready" && (
            <span role="status" data-status={state.status}>
              {t(state.status)}
            </span>
          )}
          {(state.status === "offline" || state.status === "error") && (
            <button type="button" onClick={() => void session.load()}>
              {t("retry")}
            </button>
          )}
          {state.status === "conflict" && (
            <>
              <button type="button" onClick={() => session.resolve(false)}>
                {t("loadShared")}
              </button>
              <button type="button" onClick={() => session.resolve(true)}>
                {t("keepLocal")}
              </button>
            </>
          )}
          <button type="button" className="xj-canvas-bar-action" disabled={!editable || graph.nodes.length < 2}
            onClick={arrange} title={t("arrange")}><Scan size={15} /><span>{t("arrange")}</span></button>
          {iconButton("options", <SlidersHorizontal size={16} />, () => toggleMenu("options"))}
        </div>
      </div>
      <div className="xj-canvas-body">
        {shelf && <CanvasAssetShelf key={JSON.stringify(shelf)} id={shelfId} scope={scope} api={api}
          entries={shelfEntries} selected={selection} subjects={shelf.subjects} target={shelfTarget && nodeName(shelfTarget)}
          placed={new Set(graph.nodes.filter(n => n.assetId).map(n => JSON.stringify([n.assetId, n.versionId ?? null])))}
          onClose={closeAssetShelf} onChooseAsset={(asset, point) => {
            if (point && !dropLocation(point)) return;
            addAsset(asset, point, shelfTarget?.id);
            if (surface.current?.offsetLeft === 0) setShelf(undefined);
          }} onFocusCard={id => {
            const node = graph.nodes.find(n => n.id === id);
            if (!node) return;
            setOpened(undefined);
            focusNode(node);
            if (surface.current?.offsetLeft === 0) setShelf(undefined);
            viewport.current?.focus({ preventScroll: true });
          }}/>}
      <div className="xj-canvas-stage" ref={surface} onContextMenu={e => {
        const target = e.target as Element;
        if (target.closest(textFields + ", a")) return;
        if (openCanvasContext(target, { x: e.clientX, y: e.clientY })) e.preventDefault();
      }}>
        <CanvasToolDock>
          <div className="xj-canvas-dock-group">
            {addTools.filter(tool => tool.kind !== "blocking").map(paletteTool)}
            {onOpenAudio && <button type="button" onClick={onOpenAudio} title={t("audioTool")}>
              <AudioLines size={18} aria-hidden="true"/><span>{t("audioTool")}</span>
            </button>}
            {onOpenTimeline && <button type="button" onClick={onOpenTimeline} title={t("timelineTool")}>
              <Timeline size={18} aria-hidden="true"/><span>{t("timelineTool")}</span>
            </button>}
          </div>
          <div className="xj-canvas-dock-group">
            <button type="button" disabled={!editable} aria-expanded={shelf?.subjects === true} aria-controls={shelf ? shelfId : undefined}
              onClick={() => toggleAssetShelf(true)} title={t("subjects")}>
              <Box size={18} aria-hidden="true"/><span>{t("subjects")}</span>
            </button>
            {addTools.filter(tool => tool.kind === "blocking").map(paletteTool)}
          </div>
          <div className="xj-canvas-dock-group">
            <button type="button" disabled={!graph.nodes.length} aria-expanded={menu === "search"} onClick={() => toggleMenu("search")} title={t("cardList")}>
              <Search size={18} aria-hidden="true"/><span>{t("cardList")}</span>
            </button>
            <button type="button" disabled={!editable} aria-expanded={shelf?.subjects === false} aria-controls={shelf ? shelfId : undefined}
              onClick={() => toggleAssetShelf()} title={t("newLibraryTool")}>
              <FolderOpen size={18} aria-hidden="true"/><span>{t("newLibraryTool")}</span>
            </button>
            {projectId && canImportMedia && <button type="button" disabled={!editable || graph.nodes.length >= canvasNodeLimit}
              aria-expanded={menu === "upload"} onClick={() => toggleMenu("upload")} title={t("upload")}>
              <Upload size={18} aria-hidden="true"/><span>{t("upload")}</span>
            </button>}
          </div>
        </CanvasToolDock>
        <div className="xj-canvas-rail">
          <button type="button" className="xj-canvas-icon" aria-label={t("select")} title={t("marqueeHint")} aria-pressed={!panning}
            onClick={() => { setHand(false); viewport.current?.focus({ preventScroll: true }); }}><MousePointer2 aria-hidden="true"/></button>
          <button type="button" className="xj-canvas-icon" aria-label={t("hand")} title={t("hand")} aria-pressed={panning}
            onClick={() => { setHand(true); setEdgeSelection(undefined); viewport.current?.focus({ preventScroll: true }); }}><Hand aria-hidden="true"/></button>
          {iconButton("undo", <Undo2 />, () => session.undo(), !editable || !state.canUndo)}
          {iconButton("redo", <Redo2 />, () => session.redo(), !editable || !state.canRedo)}
          {iconButton("minimapToggle", <MapIcon />, () => setShowMinimap(shown => !shown), !visibleNodes.length, showMinimap && !!visibleNodes.length)}
          {iconButton("shortcuts", <Command />, () => toggleMenu("shortcuts"), false, menu === "shortcuts")}
        </div>
        <div
          className="xj-canvas-viewport"
          ref={viewport}
          tabIndex={-1}
          data-pan={panning}
          data-editable={editable}
          data-selecting={!!marquee}
          onPointerDown={pointerStart}
          onPointerMove={pointerMove}
          onPointerLeave={() => { if (!dragRef.current) lastPointer.current = undefined; }}
          onPointerUp={e => pointerEnd(e)}
          onPointerCancel={e => pointerEnd(e, true)}
          onLostPointerCapture={e => pointerEnd(e, true)}
          onAuxClick={e => { if (e.button === 1) e.preventDefault(); }}
          onClickCapture={e => {
            if (e.currentTarget.contains(e.target as Node) && e.detail && suppressDragClick.current) {
              suppressDragClick.current = false;
              e.preventDefault();
              e.stopPropagation();
            }
          }}
        >
          <div
            style={{
              width: worldW * zoom + panMargin * 2,
              height: worldH * zoom + panMargin * 2,
              minWidth: `calc(100% + ${panMargin * 2}px)`,
              minHeight: `calc(100% + ${panMargin * 2}px)`,
              position: "relative",
            }}
          >
            <div
              className="xj-canvas-world"
              ref={world}
              style={{
                width: worldW,
                height: worldH,
                left: `calc(max(0px, 50% - ${(worldW * zoom) / 2}px) + ${-worldLeft * zoom}px)`,
                top: `calc(max(${panMargin}px, 50% - ${(worldH * zoom) / 2}px) + ${-worldTop * zoom}px)`,
                transform: `scale(${zoom})`,
              }}
            >
              <CanvasConnections width={worldW} height={worldH} edges={graph.edges} positions={positions}
                ratios={ratios} openCard={activeCard} selected={selectedEdge} selectedNodes={selection} draft={wire}
                hand={panning} nodeName={nodeName} onSelect={selectEdge} />
              {marquee && <div className="xj-canvas-marquee" aria-hidden="true" style={{
                left: Math.min(marquee.from.x, marquee.to.x), top: Math.min(marquee.from.y, marquee.to.y),
                width: Math.abs(marquee.from.x - marquee.to.x), height: Math.abs(marquee.from.y - marquee.to.y),
              }}/>}
              {visibleNodes.map((n) => {
                const Icon = n.kind === "candidate" && n.mediaType !== "video" ? ImageIcon : icons[n.kind];
                const generator = isGenerator(n);
                const subjectNode = generator ? latestOutput.get(n.id) ?? n : n;
                const visual = scopedMedia(subjectNode, true);
                const name = nodeName(n);
                const alternate = visual && "alternateVersion" in visual ? visual.alternateVersion : undefined;
                const referenceLabel = alternate === undefined ? undefined : t("availableRef", { version: alternate });
                const asset = n.assetId ? assetCache[n.assetId] : undefined;
                const reference = n.assetId ? resolveCanvasAsset(n, asset, assetRows, projectId) : undefined;
                const voice = asset?.type === "voice" && asset.versions.find(v => v.id === reference?.versionId);
                const owner = asset?.projectId ?? projectId;
                const audioUrl = voice && (voice.mediaUrl || (voice.generatedAssetId && owner && resourcePath(voice.generatedAssetId, owner)));
                const subjectMedia: CardMedia | undefined = audioUrl && owner
                  ? { url: audioUrl, kind: "audio", scope: { ...scope, projectId: owner } } : visual;
                const expanded = n.id === expandedId;
                const showSubject = !expanded || !!subjectMedia ||
                  (!promptCard && !directionEditor && (!showDetails || n.kind === "candidate"));
                const size = nodeSize(n);
                const inputs = graph.edges.filter(edge => edge.target === n.id);
                const linkedText = generator && inputs.map(edge => positions.get(edge.source) ?? graph.nodes.find(node => node.id === edge.source))
                  .find(node => node?.kind === "text");
                const description =
                  canvasNodeText(n, shot) || reference?.description ||
                  (linkedText && (linkedText.id === "direction" && shot ? canvasShotPrompt(shot, linkedText, n.kind === "video" ? "video" : "image", videoCamera()) : linkedText.text));
                const empty = n.kind === "asset" ? n.title || t("unbound") : n.kind === "candidate"
                  ? t("missing") : t(n.kind === "text" ? "writeNote" : "addBrief");
                return (
                  <div
                    key={n.id}
                    className="xj-canvas-node"
                    data-kind={n.kind}
                    data-canvas-node-id={n.id}
                    data-dragging={drag?.ids.has(n.id) || undefined}
                    data-selected={selection.has(n.id)}
                    data-preview-selection={boxPreview?.has(n.id) || undefined}
                    data-placed={placedIds?.has(n.id) || undefined}
                    data-wire-target={wire?.target === n.id || undefined}
                    data-wire-related={selectedEdge && (selectedEdge.source === n.id || selectedEdge.target === n.id) || undefined}
                    data-composing={expanded ? true : undefined}
                    data-card-view={expanded ? cardView : undefined}
                    style={{ left: n.x, top: n.y, ...(expanded ? {
                      "--card-zoom": zoom,
                      "--subject-height": Math.max(155, size.height - (n.kind === "candidate" ? 88 : generator ? 78 : 44)) + "px",
                      "--port-y": activeCard?.portY == null ? undefined : activeCard.portY + "px",
                    } : size) }}
                  >
                    <button
                      type="button"
                      className="xj-canvas-node-head"
                      aria-label={name + " · " + t("move")}
                      aria-pressed={selection.has(n.id)}
                      title={t("move")}
                      onKeyDown={(e) => {
                        if (!editable) return;
                        const offset: Record<string, [number, number]> = {
                          ArrowLeft: [-20, 0],
                          ArrowRight: [20, 0],
                          ArrowUp: [0, -20],
                          ArrowDown: [0, 20],
                        };
                        const delta = offset[e.key];
                        if (delta) {
                          e.preventDefault();
                          moveNodes(movingIds(n.id), delta[0], delta[1]);
                        }
                      }}
                      onClick={e => clickNode(e, n)}
                    >
                      <i className="xj-canvas-kind-icon"><Icon size={15} /></i>
                      <span>{name}</span>
                      {referenceLabel && <small className="xj-canvas-reference-version">{referenceLabel}</small>}
                      <GripHorizontal size={14} />
                    </button>
                    {expanded && !directionEditor && <div className="xj-card-head-actions">
                      {!promptCard && projectId && <button className="xj-card-view-switch" type="button"
                        onClick={() => openCard(n, cardView === "discussion" ? "content" : "discussion")}>
                        {cardView === "discussion" ? <FileText size={14}/> : <MessageCircle size={14}/>}
                        {t(cardView === "discussion" ? "cardDetails" : "chat")}</button>}
                      {promptCard && <button type="button" aria-label={t("cardProperties")} title={t("cardProperties")}
                        aria-pressed={cardView === "properties"} onClick={() => cardView === "properties" ? openCard(n) : openCard(n, "properties")}><Ellipsis size={17}/></button>}
                      <button type="button" aria-label={t(generator ? "collapseGenerator" : "collapseCard")} title={t("collapseCard")} onClick={closeCard}><ChevronUp size={17}/></button>
                    </div>}
                    {showSubject && <CanvasCardSubject node={n} media={subjectMedia} title={name} text={description || undefined}
                      empty={empty} expanded={expanded} openLabel={projectId ? t("openCardChat", { name }) : t("openCanvasCard") + " · " + name}
                      onOpen={e => clickNode(e, n)} onRatio={ratio => {
                        const key = n.candidateId ?? n.id;
                        if (Number.isFinite(ratio) && ratio > 0) setRatios(prior => prior[key] === ratio ? prior : { ...prior, [key]: ratio });
                      }}/>}
                    {expanded ? <>
                      {cardView === "properties" ? <div className="xj-card-properties-heading">
                        <button type="button" onClick={() => openCard(n)}><ArrowLeft size={14}/>{t("backToCard")}</button><span>{t("cardProperties")}</span>
                      </div> : null}
                      {cardDetails}
                      {cardConversation}
                      {openDraft && !composer && cardView !== "properties" && !directionEditor &&
                        <CanvasCardBrief scope={scope} node={n} inputs={writingInputs} editable={editable}
                          previous={shot && shots.find(item => item.storyboardId === shot.storyboardId && item.sequenceNo === shot.sequenceNo - 1)}
                          onChange={preserve => patchNode(n.id, { preserve })} onOpen={id => {
                            const source = graph.nodes.find(item => item.id === id);
                            if (source) openCard(source);
                          }}/>}
                      {composer && <CanvasFreeGeneration key={n.id} api={api} scope={scope} node={n} title={name} draft={composer.draft}
                        referenceTarget={shot && { episodeId: shot.episodeId, boardId: shot.storyboardId }}
                      renderChatRun={renderChatRun} draftForBrief={text => prepare({ ...n, text }, session.snapshot().graph).draft}
                      editable={editable} blocked={composer.blocked} inputs={composer.inputs} command={commands[n.id]}
                      results={cardResults} confirmSaved={() => session.confirmSaved()}
                      onAddReference={asset => addAsset(asset, undefined, n.id)}
                      onOpenInput={id => { const source = graph.nodes.find(item => item.id === id); if (source) openCard(source); }}
                      onUpdate={value => rememberRun(n.id, value)} onReset={() => rememberRun(n.id)}
                      onEdit={patch => patchNode(n.id, patch)} onOutputs={files => receiveFreeOutputs(n.id, files)}/>}
                    </> : null}
                    {n.chatTaskId && !(expanded && (cardConversation || composer)) && !graph.nodes.some(item => item.taskId === n.chatTaskId && item.candidateId) &&
                      <CanvasChatOutput api={api} scope={scope} compact
                        run={{ taskId: n.chatTaskId, media: n.mediaType ?? (n.kind === "video" ? "video" : "image") }}
                        onOutputs={editable ? files => receiveFreeOutputs(n.id, files) : undefined}/>}
                    {generator && !expanded && <div className="xj-canvas-generation-foot">
                      <span><GitFork size={13} aria-hidden="true" />{inputs.length ? t("inputsCount", { n: inputs.length })
                        : t(n.text.trim() ? "cardPromptOnly" : "noInputs")}</span>
                      {editable && <button type="button" onClick={() => { selectCards(new Set([n.id])); void start(n); }}>
                        {t(shot ? "prepare" : "editGenerator")}<ArrowRight size={13} /></button>}
                    </div>}
                    {n.kind === "candidate" && n.candidateId && editable && (
                      <div className="xj-canvas-continuations">
                        <button
                          type="button"
                          onClick={() => continueFrom(n, n.mediaType === "video" ? "video" : "image")}
                        >
                          <Sparkles size={14} />
                          {t(n.mediaType === "video" ? "extendVideo" : "variation")}
                        </button>
                        {n.mediaType !== "video" && (
                          <button type="button" onClick={() => continueFrom(n, "video")}>
                            <Video size={14} />
                            {t("newVideo")}
                          </button>
                        )}
                      </div>
                    )}
                    {(["image", "video", "text"].includes(n.kind) || inputs.length > 0) && (
                      <span className="xj-canvas-inlet" aria-hidden="true" />
                    )}
                    {editable && (
                      <button
                        type="button"
                        className="xj-canvas-socket"
                        onPointerDown={(e) => {
                          if (!e.isPrimary || e.button !== 0 || dragRef.current) return;
                          e.stopPropagation();
                          setEdgeSelection(undefined);
                          suppressDragClick.current = false;
                          consumedSocketClick.current = false;
                          drawing.current = { id: n.id, x: e.clientX, y: e.clientY, moved: false };
                          e.currentTarget.setPointerCapture(e.pointerId);
                        }}
                        onPointerMove={(e) => drawWire(e, n)}
                        onPointerUp={(e) => finishWire(e, n)}
                        onPointerCancel={() => {
                          drawing.current = null;
                          setWire(undefined);
                        }}
                        aria-label={t("next") + " · " + name}
                        title={t("dragWire")}
                        onClick={() => {
                          if (consumedSocketClick.current) {
                            consumedSocketClick.current = false;
                            return;
                          }
                          selectCards(new Set([n.id]));
                          setEdgeSelection(undefined);
                          setOpened(undefined);
                          setBranchFrom(n.id);
                          setMessage("");
                          setMenu("add");
                        }}
                      >
                        <Plus size={12} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        {!!selection.size && !selectedEdge && <div className="xj-canvas-selection" role="group" aria-label={t("selectionTools")}>
          <span><Layers size={14} aria-hidden="true"/>{t("selectedCards", { n: selection.size })}</span>
          {selection.size === 1 && selected && expandedId !== selected.id &&
            <button className="xj-canvas-selection-open" type="button" onClick={() => openCard(selected)}>
              {t("openCanvasCard")}<ArrowRight size={14} aria-hidden="true"/>
            </button>}
          {iconButton("copyCards", <Copy size={15}/>, () => copyCards())}
          {selection.size > 1 && editable && iconButton("group", <Group size={15}/>, groupItems)}
          <button type="button" className="xj-canvas-icon" aria-label={t("close")} title={t("close")}
            onClick={() => { selectCards(new Set()); viewport.current?.focus({ preventScroll: true }); }}><X size={14} aria-hidden="true"/></button>
        </div>}
        {contextMenu && <CanvasContextMenu at={contextMenu.at} label={t("canvasContext")} actions={contextActions(contextMenu)}
          onClose={closeCanvasContext} onAction={command => runCanvasCommand(command, contextMenu)}/>}
        {!graph.nodes.length && state.status !== "loading" && state.status !== "error" && (
          <div className="xj-canvas-empty">
            <Layers size={26} />
            <h3>{t("empty")}</h3>
            {editable && (
              <div>
                <button type="button" onClick={() => placeNew("text")}><FileText size={15} />{t("addNote")}</button>
                <button type="button" onClick={() => placeNew("image")}>
                  <ImageIcon size={15} />
                  {t("makeImage")}
                </button>
                <button type="button" onClick={() => placeNew("video")}>
                  <Video size={15} />
                  {t("makeVideo")}
                </button>
                <button type="button" onClick={() => openAssetShelf()}>
                  <Box size={15} />
                  {t("addAsset")}
                </button>
              </div>
            )}
          </div>
        )}
        {menu && (
          <div
            className="xj-canvas-pop xj-dropdown-panel" data-menu={menu}
            role="region"
            aria-label={t(
              menu === "connect"
                ? "attach"
                : menu === "assign"
                  ? "chooseShot"
                  : menu === "search"
                    ? "cardList"
                    : menu === "scene"
                    ? "shots"
                    : menu,
            )}
          >
            <header>
              <strong>
                {t(
                  menu === "connect"
                    ? "target"
                    : menu === "assign"
                      ? "chooseShot"
                      : menu === "search"
                        ? "cardList"
                        : menu === "scene"
                        ? "shots"
                        : menu,
                )}
              </strong>
              {iconButton("close", <X size={14} />, () => setMenu(undefined))}
            </header>
            {menu === "upload" && projectId && canImportMedia && <div className="xj-canvas-upload-tool">
              <p>{t(shot ? "uploadShotHint" : "uploadFreeHint")}</p>
              <CreatorMediaImport scope={{ workspaceId, projectId }} shot={shot} onImported={placeImportedMedia}
                onRefresh={shot ? onRefresh : undefined} disabled={!editable || graph.nodes.length >= canvasNodeLimit}/>
            </div>}
            {menu === "add" && (
              <div className="xj-canvas-menu-list">
                {(["text", "image", "video", "blocking"] as const).map((kind) => {
                  const Icon = icons[kind];
                  const label = t(kind === "image" ? branchFrom ? "newImage" : "imageNode" :
                    kind === "video" ? branchFrom ? "newVideo" : "videoNode" : kind);
                  return (
                    <CanvasPaletteItem key={kind} label={label} onChoose={point => {
                      const drop = point && dropLocation(point);
                      if (point && !drop) return;
                      placeNew(kind, branchFrom && ["image", "video"].includes(kind)
                        ? graph.nodes.find(node => node.id === branchFrom) : undefined, {}, drop);
                    }}>
                      <Icon size={16} />
                      {label}
                    </CanvasPaletteItem>
                  );
                })}
                {branchFrom && <button type="button" onClick={() => setMenu("connect")}><Link2 size={16} />{t("attach")}</button>}
                <button type="button" onClick={() => openAssetShelf(false, branchFrom)}>
                  <Box size={16} />
                  {t("addAsset")}
                </button>
              </div>
            )}
            {menu === "search" && (
              <>
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label={t("search")}
                  placeholder={t("search")}
                />
                <div className="xj-canvas-menu-list">
                  {!foundCards.length && <p>{t("noMatchingCards")}</p>}
                  {foundCards.map(n => {
                    const Icon = n.kind === "candidate" && n.mediaType === "image" ? ImageIcon : icons[n.kind];
                    return <button type="button" key={n.id} aria-current={n.id === selectedId} onClick={() => {
                      focusNode(positions.get(n.id) ?? n);
                      viewport.current?.focus({ preventScroll: true });
                    }}>
                      <Icon size={16} aria-hidden="true"/><span>{nodeName(n)}</span>
                    </button>;
                  })}
                </div>
              </>
            )}
            {menu === "connect" && selected && (
              <>
                <div className="xj-canvas-menu-list">
                  {graph.nodes
                    .filter((n) => n.id !== selected.id && ["text", "image", "video"].includes(n.kind))
                    .map((n) => (
                      <button
                        type="button"
                        key={n.id}
                        onClick={() => link(selected.id, n.id, roleFor(selected, n))}
                      >
                        <Link2 size={14} />
                        {nodeName(n)}
                      </button>
                    ))}
                </div>
              </>
            )}
            {menu === "options" && (
              <div className="xj-canvas-menu-list">
                <button
                  type="button"
                  disabled={!editable || selection.size < 2}
                  onClick={groupItems}
                >
                  <Group size={16} />
                  {t("group")}
                </button>
                <button type="button" disabled={!graph.nodes.length} onClick={saveTemplate}>
                  <Copy size={16} />
                  {t("template")}
                </button>
                <button type="button" disabled={!editable} onClick={() => template.current?.click()}>
                  <Upload size={16} />
                  {t("importTemplate")}
                </button>
              </div>
            )}
            {menu === "shortcuts" && <dl className="xj-canvas-shortcuts">
              {[
                [t("doubleClick"), t("openCanvasCard")],
                [t("marqueeHint"), t("select")],
                [t("shiftClick"), t("extendSelection")],
                [shortcutModifier + "+A", t("selectAllCards")],
                [shortcutModifier + "+C / " + shortcutModifier + "+V", t("copyCards") + " / " + t("pasteCards")],
                ["Space", t("spacePan")],
                [t("rightClick"), t("canvasContext")],
              ].map(([key, action]) => <div key={key}><dt>{key}</dt><dd>{action}</dd></div>)}
            </dl>}
            {menu === "assign" && (
              <div className="xj-canvas-menu-list">
                {freeShots.length ? (
                  freeShots.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      disabled={assignBusy}
                      onClick={() => void assign(item)}
                    >
                      <Film size={15} />
                      {item.shotNo} · {(item.prompt ?? "").slice(0, 30)}
                    </button>
                  ))
                ) : (
                  <p>{t("noShots")}</p>
                )}
              </div>
            )}
            {menu === "scene" && (
              <div className="xj-canvas-menu-list">
                {shots.map((item) => (
                  <button type="button" key={item.id} onClick={() => onFocusShot?.(item)}>
                    <Film size={15} />
                    {item.shotNo} · {(item.prompt ?? "").slice(0, 45)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {graph.groups.length > 0 && (
          <div className="xj-canvas-groups">
            {graph.groups.map((group) => (
              <button
                key={group.id}
                type="button"
                aria-expanded={!folded.includes(group.id)}
                onClick={() =>
                  setFolded((ids) =>
                    ids.includes(group.id) ? ids.filter((k) => k !== group.id) : [...ids, group.id],
                  )
                }
              >
                <Group size={12} />
                {group.name}
              </button>
            ))}
          </div>
        )}
        {showMinimap && !!visibleNodes.length && <CanvasMinimap nodes={visibleNodes} ratios={ratios} openCard={activeCard}
          selected={selection} viewport={viewport} world={world} zoom={zoom}/>}
        <div className="xj-canvas-zoom">
          {iconButton("zoomOut", <Minus size={14} />, () => setZoom((z) => clamp(z - 0.1, 0.12, 1.8)), zoom <= 0.12)}
          <span>{Math.round(zoom * 100)}%</span>
          {iconButton("zoomIn", <Plus size={14} />, () => setZoom((z) => clamp(z + 0.1, 0.12, 1.8)), zoom >= 1.8)}
          <button
            type="button"
            className="xj-canvas-icon"
            aria-label={t("fit")}
            title={t("fit")}
            onClick={() => fit()}
          >
            <Focus size={15} />
          </button>
          <button
            type="button"
            className="xj-canvas-icon"
            aria-label={t("preview")}
            title={t("preview")}
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
              else void workspace.current?.requestFullscreen?.().catch(() => undefined);
            }}
          >
            <Maximize size={14} />
          </button>
        </div>
        {selectedEdge && !contextMenu && <div ref={edgeTool} className="xj-canvas-connection-tool" role="group" aria-label={t("connections")}>
          <Link2 size={16} aria-hidden="true" />
          <span><strong><span>{edgeNames(selectedEdge).from}</span><ArrowRight size={13} /><span>{edgeNames(selectedEdge).to}</span></strong>
            <small>{t(selectedEdge.role)}</small></span>
          {editable && <button type="button" aria-keyshortcuts="Delete Backspace" onClick={() => disconnect(selectedEdge)}>
            <Unlink2 size={15} />{t("disconnectEdge")}</button>}
          {iconButton("close", <X size={14} />, () => setEdgeSelection(undefined))}
        </div>}
        {!selectedEdge && !message && removedEdge?.graph === graph && <div className="xj-canvas-message xj-canvas-undone" role="status">
          <span>{t("disconnected", edgeNames(removedEdge.edge))}</span>
          {editable && state.canUndo && <button type="button" onClick={() => { session.undo(); setRemovedEdge(undefined); }}>{t("undo")}</button>}
          {iconButton("close", <X size={14} />, () => setRemovedEdge(undefined))}
        </div>}
        {message && (
          <div className="xj-canvas-message" role="alert">
            {message}
            <button type="button" aria-label={t("close")} onClick={() => setMessage("")}>
              <X size={13} />
            </button>
          </div>
        )}
        {notice && !message && <div className="xj-canvas-notice" role="status">{notice}</div>}
        <input
          type="file"
          ref={template}
          accept=".json,application/json"
          hidden
          onChange={(e) => void applyTemplate(e.target.files?.[0])}
        />
      </div>
      </div>
      {!!availableMedia.length && (
        <div className="xj-canvas-results">
          <strong>{t("gallery")}</strong>
          {availableMedia.map((item) => {
            const thumbnail = item.thumbnail || item.url;
            const source = item.url || thumbnail;
            const title = t(item.selected ? "adopted" : "imageResult");
            return (
              <div key={item.id} className="xj-canvas-result">
                <button type="button" onClick={() => shot && onOpenProduction?.(shot, undefined, item.id)}>
                  {thumbnail && (
                    <CanvasMedia
                      scope={scope}
                      url={thumbnail}
                      title={t(item.kind)}
                      kind={item.thumbnail ? "image" : item.kind}
                    />
                  )}
                  {t(item.selected ? "adopted" : "candidate")}
                </button>
                {item.kind === "image" && source && (
                  <button type="button" aria-haspopup="dialog"
                    aria-label={t("inspectImage", { name: title })}
                    onClick={event => showImage({ url: source, title, scope }, event.currentTarget)}>
                    <ZoomIn size={14} aria-hidden="true"/>{production("zoom")}
                  </button>
                )}
                {editable && (
                  <button
                    type="button"
                    aria-label={t("placeResult")}
                    onClick={() =>
                      placeNew("candidate", undefined, {
                        candidateId: item.id,
                        taskId: item.taskId,
                        mediaType: item.kind,
                      })
                    }
                  >
                    <Plus size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {shot && !!shots.length && (
        <footer className="xj-canvas-strip">
          <button
            type="button"
            title={t("shots")}
            aria-label={t("shots")}
            onClick={() => toggleMenu("scene")}
          >
            <Layers size={16} />
          </button>
          <div>
            {shots.map((item) => {
              const { cover: visual, pending } = shotVisuals(item);
              const phase = shotWorkStatus(item);
              const note = phase && phase !== "unsubmitted" ? production(phase) : pending ? production("sceneCandidate") : "";
              return (
                <button
                  type="button"
                  key={item.id}
                  aria-current={item.id === shot.id ? "true" : undefined}
                  onClick={() => onFocusShot?.(item)}
                  title={[item.shotNo, note, item.prompt].filter(Boolean).join(" · ")}
                >
                  {visual?.source ? (
                    <CanvasMedia
                      scope={scope}
                      url={visual.poster || visual.source}
                      title={item.shotNo}
                      kind={visual.poster !== visual.source ? "image" : (visual.mediaType ?? "image")}
                    />
                  ) : (
                    <Film size={14} />
                  )}
                  <span>{item.shotNo}</span>
                  {note && <small>{note}</small>}
                </button>
              );
            })}
          </div>
        </footer>
      )}

      {previewImage && <CanvasImagePreview image={previewImage} onClose={closeImage}/>}
    </section>
  );
}
