import type { ShotItem } from "@/xingjing_assets_storyboard/contracts";
import { CreativeAssistant } from "./CreativeAssistant";
import type { AppliedShot, CreativeScope } from "./api";
import { useCreativeText } from "./i18n";

export function ShotWritingAssistant({ scope, shot, initialInstruction, onClose, onSaved }: {
  scope: CreativeScope; shot: ShotItem; initialInstruction?: string; onClose: () => void; onSaved?: (saved: AppliedShot) => void;
}) {
  const { t } = useCreativeText();
  return <CreativeAssistant inline scope={scope} scopeKey={shot.id} topic="shot" writingAction="rewriteShotDescription"
    initialInstruction={initialInstruction} versionKey={shot.version} onClose={onClose} onShotApplied={onSaved}
    context={{ title: t("shotName", { shot: shot.shotNo }), storyboardId: shot.storyboardId, targetId: shot.id,
      boardVersion: shot.version, prompt: shot.prompt, frozen: shot.status === "frozen" }}/>;
}
