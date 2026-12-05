export interface GenerationService {
  readonly capability: string;
  readonly available: boolean;
  readonly canViewBilling: boolean;
  readonly canManageBilling: boolean;
  readonly acceptsReferences: boolean;
  readonly model?: string;
  readonly modelId?: string;
  readonly supportsRegionEdit?: boolean;
  readonly maxInputs?: number;
  readonly estimatedMinor?: number;
  readonly successfulOutputMinor?: number | null;
  readonly currency?: string;
  readonly videoOptions?: {
    readonly durations: readonly number[];
    readonly resolutions: readonly string[];
    readonly aspectRatios: readonly string[];
    readonly defaultDuration: number;
    readonly defaultResolution: string;
    readonly defaultAspectRatio: string;
    readonly audioSwitch: boolean;
  };
}

export interface GenerationQuote {
  readonly currency: string;
  readonly estimatedMinor: number;
  readonly successfulOutputMinor: number | null;
}

export function generationQuote(service?: GenerationService): GenerationQuote | undefined {
  if (!service?.available || !service.currency || service.estimatedMinor == null) return undefined;
  return { currency: service.currency, estimatedMinor: service.estimatedMinor, successfulOutputMinor: service.successfulOutputMinor ?? null };
}

export function generationServicesPath(projectId: string, mediaType: "image" | "video", capabilities: readonly string[], model?: string) {
  const query = new URLSearchParams({ projectId, mediaType });
  for (const capability of capabilities) query.append("capability", capability);
  if (model) query.set("model", model);
  return `/generation-services?${query}`;
}
