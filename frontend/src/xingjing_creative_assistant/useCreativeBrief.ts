import { useCallback, useSyncExternalStore } from "react";
import { getSessionEpoch } from "@/utils/auth";
import type { CreativeScope } from "./api";

const drafts = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();

/** Editors for the same asset or card share the working draft within this browser tab. */
export function useCreativeBrief(scope: CreativeScope | undefined, targetKey: string, initialValue = ""): [string, (value: string) => void, (() => string) | undefined] {
  const key = "xingjing:creative-brief:" + JSON.stringify([getSessionEpoch(), scope?.workspaceId, scope?.projectId, targetKey]);
  const subscribe = useCallback((notify: () => void) => {
    const group = listeners.get(key) ?? new Set();
    group.add(notify);
    listeners.set(key, group);
    return () => { group.delete(notify); if (!group.size) listeners.delete(key); };
  }, [key]);
  const read = useCallback(() => {
    const draft = drafts.get(key);
    if (draft !== undefined) return draft;
    try { return sessionStorage.getItem(key) ?? initialValue; } catch { return initialValue; }
  }, [key, initialValue]);
  const change = useCallback((value: string) => {
    drafts.set(key, value);
    try { sessionStorage.setItem(key, value); } catch { /* The in-memory draft remains available. */ }
    listeners.get(key)?.forEach(notify => notify());
  }, [key]);
  const reset = useCallback(() => {
    drafts.delete(key);
    try { sessionStorage.removeItem(key); } catch { /* The in-memory draft is already cleared. */ }
    listeners.get(key)?.forEach(notify => notify());
    return initialValue;
  }, [key, initialValue]);
  const value = useSyncExternalStore(subscribe, read, () => initialValue);
  return [value, change, value !== initialValue ? reset : undefined];
}
