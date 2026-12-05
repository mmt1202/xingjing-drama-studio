export const drawingActions = {
  reference: { action: "generateReferenceImage", briefAction: "characterReference", prepare: "prepareReference", confirm: "confirmReference" },
  sheet: { action: "generateTurnaround", briefAction: "turnaround", prepare: "prepareSheet", confirm: "confirmSheet" },
  expressions: { action: "generateExpressions", briefAction: "characterExpressions", prepare: "prepareExpressions", confirm: "confirmExpressions" },
} as const;

export type DrawingStage = keyof typeof drawingActions;
export const drawingStages: DrawingStage[] = ["reference", "sheet", "expressions"];

export const turnaroundViews = {
  front: "full-body front view", side: "full-body side profile", backView: "full-body back view",
  threeQuarter: "three-quarter view", closeUp: "face close-up", costume: "costume detail",
} as const;
export type DrawingView = keyof typeof turnaroundViews;
export const basicViews: DrawingView[] = ["front", "side", "backView"];
export const allViews = Object.keys(turnaroundViews) as DrawingView[];

export interface LayoutDraft { selected: DrawingView[]; customViews: string; direction: string; expressions?: string }
export function isLayoutDraft(value: unknown): value is LayoutDraft {
  if (!value || typeof value !== "object") return false;
  const layout = value as Partial<LayoutDraft>;
  return Array.isArray(layout.selected) && layout.selected.every(view => typeof view === "string" && Object.hasOwn(turnaroundViews, view))
    && typeof layout.customViews === "string" && layout.customViews.length <= 500
    && typeof layout.direction === "string" && layout.direction.length <= 8000
    && (layout.expressions === undefined || typeof layout.expressions === "string");
}

export function characterArtworkSource(projectId: string, outputId: string) {
  return `/api/v1/generation-assets/${encodeURIComponent(outputId)}/content?projectId=${encodeURIComponent(projectId)}`;
}
