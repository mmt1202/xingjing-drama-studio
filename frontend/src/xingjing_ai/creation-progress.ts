const stages = ["context", "excerpt", "description", "references", "research", "planning", "search", "read", "connecting", "thinking", "finalOnly"] as const;
export type CreationStep = { stage: typeof stages[number]; detail: string };

export function readCreationStep(data: unknown): CreationStep | undefined {
  if (!data || typeof data !== "object" || !("stage" in data)) return;
  const stage = stages.find(value => value === data.stage);
  if (stage) return { stage, detail: "detail" in data && typeof data.detail === "string" ? data.detail : "" };
}

export function appendCreationStep(steps: CreationStep[] = [], step: CreationStep): CreationStep[] {
  const previous = steps.at(-1);
  if (previous?.stage === step.stage && previous.detail === step.detail) return steps;
  if (previous?.stage === "planning" && step.stage === "planning") return [...steps.slice(0, -1), step];
  return [...steps, step];
}
