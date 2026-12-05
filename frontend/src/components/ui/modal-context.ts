import { createContext } from "react";

export const ModalDepth = createContext(0);

export function frontModal(dialog: HTMLElement | null): boolean {
  if (!dialog) return false;
  let front: HTMLElement | undefined;
  for (const candidate of document.querySelectorAll<HTMLElement>("[data-xj-modal-depth]")) {
    if (!front || Number(candidate.dataset.xjModalDepth) >= Number(front.dataset.xjModalDepth)) front = candidate;
  }
  return dialog === front;
}
