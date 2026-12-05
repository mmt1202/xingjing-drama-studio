import type { MouseEventHandler } from "react";
import { CanvasBlockingPreview } from "./CanvasBlocking";
import { CanvasMedia } from "./CanvasLibrary";
import type { WorkspaceProjectScope } from "./contracts";
import type { CanvasNode } from "./creation-canvas-model";

type MediaKind = "image" | "video" | "audio";
export interface CardMedia {
  url: string;
  kind: MediaKind;
  full?: string;
  fullKind?: MediaKind;
  scope: WorkspaceProjectScope;
}

export function CanvasCardSubject({ node, media, title, text, empty, expanded, openLabel, onOpen, onRatio }: {
  node: CanvasNode;
  media?: CardMedia;
  title: string;
  text?: string;
  empty: string;
  expanded: boolean;
  openLabel: string;
  onOpen: MouseEventHandler<HTMLButtonElement>;
  onRatio: (ratio: number) => void;
}) {
  const showOriginal = expanded && media?.full && media.full !== media.url;
  return <div className="xj-canvas-subject" data-subject={media ? media.fullKind ?? media.kind : node.kind === "blocking" ? "stage" : "text"}>
    {media ? <>
      <CanvasMedia scope={media.scope} url={media.url} kind={media.kind} title={title}
        controls={expanded && media.kind !== "image"} onAspectRatio={onRatio}/>
      {showOriginal && <div className="xj-canvas-original">
        <CanvasMedia scope={media.scope} url={media.full!} kind={media.fullKind ?? media.kind}
          title={title} controls={media.fullKind === "video" || media.fullKind === "audio"}/>
      </div>}
    </> : node.kind === "blocking" ? <CanvasBlockingPreview marks={node.marks ?? []}/> :
      <div className={text ? "xj-canvas-excerpt" : "xj-canvas-node-empty"}><span>{text || empty}</span></div>}
    {!expanded && <button type="button" className="xj-canvas-subject-open" aria-label={openLabel} onClick={onOpen}/>}
  </div>;
}
