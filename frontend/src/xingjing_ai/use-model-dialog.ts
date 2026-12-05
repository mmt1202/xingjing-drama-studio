import { useEffect, useEffectEvent, useRef } from "react";

export function useModelDialog(open: boolean, onDismiss: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const dismiss = useEffectEvent(onDismiss);
  useEffect(() => {
    const element = ref.current;
    if (!open || !element) return;
    const opener = document.activeElement;
    const onBackdrop = (event: MouseEvent) => { if (event.target === element) dismiss(); };
    const onCancel = (event: Event) => { event.preventDefault(); dismiss(); };
    const onKey = (event: KeyboardEvent) => {
      // The innermost native dialog owns focus and Escape inside the creative assistant.
      if (event.key === "Tab" || event.key === "Escape") event.stopPropagation();
    };
    element.addEventListener("click", onBackdrop);
    element.addEventListener("cancel", onCancel);
    element.addEventListener("keydown", onKey);
    element.showModal();
    return () => {
      element.removeEventListener("click", onBackdrop);
      element.removeEventListener("cancel", onCancel);
      element.removeEventListener("keydown", onKey);
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);
  return ref;
}
