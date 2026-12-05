import { useEffect } from "react";

export function useEscapeClose(onClose: () => void, enabled = true, isFront?: () => boolean) {
  useEffect(() => {
    if (!enabled) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || (isFront && !isFront())) return;
      if (isFront) e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, enabled, isFront]);
}
