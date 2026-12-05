import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";
import type { AssetItem, AssetListQuery, AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";
import { readReviewAssets } from "./asset-review";

function readSelection(key: string): string[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    return Array.isArray(stored) ? [...new Set(stored.filter((id): id is string => typeof id === "string"))] : [];
  } catch { return []; }
}

export function useAssetLibrarySelection(api: AssetsStoryboardPort, scope: WorkspaceProjectScope, query: AssetListQuery, key: string) {
  const [ids] = useState(() => readSelection(key));
  const [selected, updateSelected] = useState<readonly AssetItem[]>([]);
  const [ready, setReady] = useState(!ids.length);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const restore = useRef<AbortController | null>(null);
  const pending = useRef(ids.length > 0);
  useEffect(() => {
    if (!pending.current) return;
    const controller = new AbortController();
    restore.current = controller;
    const wanted = new Set(ids);
    void readReviewAssets(api, scope, query, controller.signal).then((items) => {
      if (controller.signal.aborted) return;
      updateSelected(items.filter((asset) => wanted.has(asset.id)));
      pending.current = false; setReady(true);
    }).catch(() => {
      if (controller.signal.aborted) return;
      pending.current = false; setRestoreFailed(true); setReady(true);
    });
    return () => controller.abort();
  }, [api, scope, query, ids]);
  useEffect(() => {
    if (!ready) return;
    try { sessionStorage.setItem(key, JSON.stringify(selected.map((asset) => asset.id))); } catch { /* Selection works without storage. */ }
  }, [selected, ready, key]);
  const setSelected = useCallback((value: SetStateAction<readonly AssetItem[]>) => {
    restore.current?.abort(); pending.current = false;
    setReady(true); setRestoreFailed(false); updateSelected(value);
  }, []);
  return { selected, setSelected, restoring: !ready, restoreFailed };
}
