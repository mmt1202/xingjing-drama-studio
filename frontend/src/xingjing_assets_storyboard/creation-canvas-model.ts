import type { ShotItem } from "./contracts";

export const canvasRoles = [
  "identity",
  "wardrobe",
  "environment",
  "appearance",
  "composition",
  "motion",
  "firstFrame",
  "lastFrame",
  "instruction",
] as const;
export type CanvasRole = (typeof canvasRoles)[number];
export type CanvasKind = "text" | "asset" | "image" | "video" | "candidate" | "blocking";
export interface StageMark {
  id: string;
  name: string;
  kind: "actor" | "prop" | "camera";
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}
export interface CanvasNode {
  id: string;
  kind: CanvasKind;
  x: number;
  y: number;
  title: string;
  text: string;
  directionSource?: "card";
  preserve?: string;
  assetId?: string;
  versionId?: string;
  candidateId?: string;
  taskId?: string;
  chatTaskId?: string;
  mediaType?: "image" | "video";
  aspectRatio?: "9:16" | "16:9" | "1:1";
  duration?: number;
  group?: string;
  marks?: StageMark[];
}
export interface CanvasEdge {
  source: string;
  target: string;
  role: CanvasRole | "output";
}
export interface CanvasGraph {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  groups: { id: string; name: string }[];
}
export interface CanvasProductionDraft {
  nodeId?: string;
  media: "image" | "video";
  prompt: string;
  references: readonly { assetId: string; versionId?: string; sourceAssetId?: string; role: string }[];
  sourceCandidate?: { id: string; taskId?: string; mediaType: "image" | "video" };
  candidateId?: string;
}

export function nodeAt(kind: CanvasKind, x: number, y: number, title = ""): CanvasNode {
  return { id: crypto.randomUUID(), kind, x, y, title, text: "" };
}

/** Existing shot canvases contain a snapshot of the original description. Follow the shot until the card is edited. */
export function canvasNodeText(node: CanvasNode, shot?: ShotItem): string {
  return node.id === "direction" && shot && node.directionSource !== "card" ? shot.prompt ?? "" : node.text;
}
export function canvasShotPrompt(shot: ShotItem | undefined, node: CanvasNode | undefined, media: "image" | "video", camera = "") {
  if (!shot) return "";
  const description = (node ? canvasNodeText(node, shot) : shot.prompt)?.trim();
  const planned = node?.directionSource !== "card" ? shot.productionDirections?.[media]?.trim() : undefined;
  if (!description && !planned) return "";
  return [...new Set([description, planned, media === "video" && !planned && camera].filter(Boolean))].join("\n\n");
}
export function candidateMedia(shot?: ShotItem) {
  const media = new Map<
    string,
    {
      id: string;
      kind: "image" | "video";
      url?: string;
      thumbnail?: string;
      taskId?: string;
      selected: boolean;
    }
  >();
  for (const item of shot?.generatedCandidates ?? []) {
    media.set(item.id, {
      id: item.id,
      kind: item.mediaType,
      url: item.mediaUrl,
      taskId: item.taskId,
      selected: false,
    });
  }
  for (const item of shot?.candidates ?? []) {
    const prior = media.get(item.id);
    media.set(item.id, {
      id: item.id,
      kind: item.mediaType ?? prior?.kind ?? "image",
      url: item.mediaUrl ?? prior?.url,
      thumbnail: item.thumbnailUrl,
      selected: item.selected,
      taskId: prior?.taskId,
    });
  }
  return Array.from(media.values());
}

export function seedCanvas(shot?: ShotItem): CanvasGraph {
  if (!shot) return { nodes: [], edges: [], groups: [] };
  const direction: CanvasNode = {
    id: "direction",
    kind: "text",
    x: 36,
    y: 38,
    title: "",
    text: shot.prompt ?? "",
  };
  const production: CanvasNode = { id: "image", kind: "image", x: 414, y: 146, title: "", text: "" };
  const references = [
    ...new Map(shot.assetReferences.map((ref) => [JSON.stringify([ref.id, ref.versionId]), ref])).values(),
  ];
  const refs = references.map(
    (ref, i): CanvasNode => ({
      id: "ref-" + i,
      kind: "asset",
      assetId: ref.id,
      versionId: ref.versionId,
      title: ref.name,
      text: "",
      x: 36 + (i % 2) * 174,
      y: 260 + Math.floor(i / 2) * 175,
    }),
  );
  const outputs = candidateMedia(shot).map(
    (item, i): CanvasNode => ({
      id: "output:" + item.id,
      kind: "candidate",
      candidateId: item.id,
      taskId: item.taskId,
      mediaType: item.kind,
      x: 716 + (i % 2) * 354,
      y: 52 + Math.floor(i / 2) * 490,
      title: "",
      text: "",
    }),
  );
  return {
    nodes: [direction, production, ...refs, ...outputs],
    groups: [],
    edges: [
      { source: direction.id, target: production.id, role: "instruction" },
      ...refs.map(
        (n, i): CanvasEdge => ({
          source: n.id,
          target: production.id,
          role:
            references[i]?.type === "character"
              ? "identity"
              : references[i]?.type === "scene"
                ? "environment"
                : "appearance",
        }),
      ),
    ],
  };
}

export function linkNodes(
  graph: CanvasGraph,
  source: string,
  target: string,
  role: CanvasRole,
): CanvasGraph | null {
  const targetNode = graph.nodes.find((n) => n.id === target);
  if (
    source === target ||
    !targetNode ||
    !["image", "video", "text"].includes(targetNode.kind) ||
    !graph.nodes.some((n) => n.id === source)
  )
    return null;
  const edges = graph.edges.filter((e) => e.source !== source || e.target !== target);
  const reached = new Set<string>();
  const pending = [target];
  while (pending.length) {
    const next = pending.pop()!;
    if (next === source) return null;
    if (reached.has(next)) continue;
    reached.add(next);
    for (const edge of edges) if (edge.source === next) pending.push(edge.target);
  }
  return { ...graph, edges: [...edges, { source, target, role }] };
}

/** Notes can collect other inputs. A generation card supplies a result only when it is unambiguous. */
export function productionInputs(graph: CanvasGraph, targetId: string) {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const incoming = new Map<string, CanvasEdge[]>(), results = new Map<string, CanvasNode[]>();
  for (const edge of graph.edges) {
    if (edge.role === "output") {
      const candidate = nodes.get(edge.target);
      if (candidate?.candidateId) results.set(edge.source, [...(results.get(edge.source) ?? []), candidate]);
    } else incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge]);
  }
  const connected: { edge: CanvasEdge; node: CanvasNode }[] = [];
  const pending = [targetId], seen = new Set([targetId]);
  for (let i = 0; i < pending.length; i++) {
    for (const edge of incoming.get(pending[i]) ?? []) {
      let node = nodes.get(edge.source);
      if (!node) continue;
      const outputs = results.get(node.id);
      if ((node.kind === "image" || node.kind === "video") && outputs?.length === 1) node = outputs[0];
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      connected.push({ edge, node });
      if (node.kind === "text") pending.push(node.id);
    }
  }
  return connected;
}

export function productionDraft(
  graph: CanvasGraph,
  target: CanvasNode,
  shot: ShotItem | undefined,
  blockingText: (marks: StageMark[]) => string,
  videoCamera?: string,
  preservationText?: (value: string) => string,
): CanvasProductionDraft {
  const inputs = productionInputs(graph, target.id);
  const media = target.kind === "video" ? "video" : "image";
  const notes = inputs.flatMap(({ node }) =>
    node?.kind === "blocking"
      ? [blockingText(node.marks ?? [])]
      : node?.kind === "text"
        ? [node.id === "direction" && shot ? canvasShotPrompt(shot, node, media, videoCamera) : node.text.trim()]
        : [],
  );
  const references = inputs.flatMap(({ node, edge }) =>
    node?.assetId ? [{ assetId: node.assetId, versionId: node.versionId, role: edge.role }] : [],
  );
  const base = inputs.find(({ node }) => node?.candidateId)?.node;
  const keep = [target, ...inputs.filter(({ node }) => node.kind === "text").map(({ node }) => node)]
    .map(node => node.preserve?.trim()).filter((value): value is string => !!value);
  const constraints = [...new Set(keep)].map(value => preservationText ? preservationText(value) : value);
  const own = canvasNodeText(target, shot).trim();
  const paragraphs = "\n\n" + own + "\n\n";
  const inherited = [...new Set([...notes, ...constraints])].filter(note => note && !paragraphs.includes("\n\n" + note + "\n\n"));
  const prompt = [own, ...inherited].filter(Boolean).join("\n\n");
  return {
    nodeId: target.id,
    media,
    prompt,
    references,
    sourceCandidate:
      base?.candidateId && base.mediaType
        ? { id: base.candidateId, taskId: base.taskId, mediaType: base.mediaType }
        : undefined,
  };
}
