import { useEffect, useEffectEvent, useState, type ComponentProps } from "react";
import { getSessionEpoch } from "@/utils/auth";
import { CreativeAssistant } from "@/xingjing_creative_assistant/CreativeAssistant";
import { CreativeError, type CreativePreview } from "@/xingjing_creative_assistant/api";
import { useCreativeBrief } from "@/xingjing_creative_assistant/useCreativeBrief";
import { clearProductionDraft, readProductionDraft } from "./draft-state";
import { useBoardText } from "./board-studio-i18n";
import { useShotProductionText } from "./shot-production-i18n";
import { useShotMediaText } from "./shot-media-i18n";

type AssistantProps = ComponentProps<typeof CreativeAssistant>;
type Props = Omit<AssistantProps, "briefEditor" | "onPrepare" | "topic"> & {
  media: "image" | "video";
  draftKey: string;
  initialPrompt?: string;
  legacyDraft?: { shotId: string; version: number; operation?: string; sourceId?: string };
  canEditBrief: boolean;
  reviewReady: boolean;
  loadDefault: (signal: AbortSignal) => Promise<CreativePreview>;
  onPrepare: NonNullable<AssistantProps["onPrepare"]>;
};

export function InlineShotProduction({ media, draftKey, initialPrompt, legacyDraft, canEditBrief, reviewReady,
  loadDefault, onPrepare, ...panel }: Props) {
  const { t } = useShotMediaText();
  const { t: board } = useBoardText();
  const { t: product } = useShotProductionText();
  const { scope, versionKey } = panel;
  const [defaultReview, setDefaultReview] = useState<{ key: string | number; prompt?: string; failed?: boolean }>();
  const [retry, setRetry] = useState(0);
  const [dismissedLegacy, setDismissedLegacy] = useState<string>();
  const reviewDefault = useEffectEvent((signal: AbortSignal) => loadDefault(signal));
  const needsDefault = initialPrompt === undefined && !!panel.context.prompt?.trim() && reviewReady;
  useEffect(() => {
    if (!needsDefault) return;
    const controller = new AbortController();
    void reviewDefault(controller.signal).then(review => {
      if (!controller.signal.aborted) setDefaultReview({ key: versionKey, prompt: review.prompt });
    }).catch(() => {
      if (!controller.signal.aborted) setDefaultReview({ key: versionKey, failed: true });
    });
    return () => controller.abort();
  }, [needsDefault, versionKey, retry]);
  const current = defaultReview?.key === versionKey ? defaultReview : undefined;
  const base = initialPrompt ?? current?.prompt ?? panel.context.prompt ?? "";
  const epoch = getSessionEpoch();
  const legacySlot = legacyDraft && { epoch, key: JSON.stringify(["shot-media-composer", epoch,
    scope.workspaceId, scope.projectId, legacyDraft.shotId, media, legacyDraft.operation, legacyDraft.sourceId, initialPrompt]) };
  const legacy = legacySlot && dismissedLegacy !== legacySlot.key && readProductionDraft(legacySlot,
    (value): value is string => typeof value === "string");
  const restored = legacy && legacy.sourceVersion === String(legacyDraft?.version) ? legacy.value : undefined;
  const [stored, setDirection, resetDirection] = useCreativeBrief(scope, draftKey, base);
  const direction = !resetDirection && restored !== undefined ? restored : stored;
  function discardLegacy() {
    if (legacySlot && restored !== undefined) {
      clearProductionDraft(legacySlot);
      setDismissedLegacy(legacySlot.key);
    }
  }
  return <div className="xj-inline-shot-production">
    {needsDefault && current?.failed && <p role="status">{t("reviewFailed")} <button type="button" onClick={() => setRetry(value => value + 1)}>{board("refresh")}</button></p>}
    <CreativeAssistant {...panel} topic="shot" studioProduction="ready"
      context={{ ...panel.context, workingPrompt: direction }}
      briefEditor={{ value: direction, onChange: value => { discardLegacy(); setDirection(value); },
        onReset: direction !== base ? () => { discardLegacy(); return resetDirection?.() ?? base; } : undefined,
        action: media === "image" ? "shotImage" : "shotVideo",
        label: t("editPrompt"), compact: true, summary: direction === base ? panel.context.prompt : undefined,
        maxLength: 100000, disabled: !canEditBrief, prepareDisabled: !reviewReady,
        prepareLabel: product(media === "image" ? "reviewImageBrief" : "reviewVideoBrief") }}
      onPrepare={(proposal, references, revised) => {
        if (revised?.approvedPrompt.trim()) return onPrepare(proposal, references, revised);
        const effective = proposal?.prompt.trim();
        if (!effective || revised) throw new CreativeError("CREATIVE_INPUT_INVALID", 422);
        const inherit = initialPrompt === undefined && effective === base.trim();
        return onPrepare(proposal, references, inherit ? undefined : { approvedPrompt: effective });
      }}/>
  </div>;
}
