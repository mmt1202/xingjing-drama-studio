import { AiDefaultsCard } from "./AiDefaults";
import { AiExecutions } from "./AiExecutions";
export { AiScriptCandidates } from "./AiExecutions";

export function ProjectAiCard({ workspaceId, projectId, canManage, canReadHistory, canAdopt }: {
  workspaceId: string; projectId: string; canManage: boolean; canReadHistory: boolean; canAdopt: boolean;
}) {
  return <>
    <AiDefaultsCard workspaceId={workspaceId} projectId={projectId} canManage={canManage} />
    {canReadHistory && <AiExecutions workspaceId={workspaceId} projectId={projectId} canAdopt={canAdopt} />}
  </>;
}
