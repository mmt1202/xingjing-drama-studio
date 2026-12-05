import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AssetsStoryboardApiError } from "./api";
import type { AssetsStoryboardPort, PageResult, SessionContext, ShotItem, WorkspaceProjectScope } from "./contracts";
import type { StoryboardView } from "./StoryboardWorkspace";
import { useAuthStore } from "@/stores/auth-store";

export const SHOTS_PER_PAGE = 10;
export const SHOT_PAGE_SIZES = [10, 20, 40, 80];
type Position = { boardId?: string; offset: number; size: number };
function readPosition(key: string, preferred?: string): Position {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (saved && typeof saved === "object" && "boardId" in saved && typeof saved.boardId === "string" &&
        (!preferred || preferred === saved.boardId) && "offset" in saved && typeof saved.offset === "number" &&
        Number.isSafeInteger(saved.offset) && saved.offset >= 0) {
      const size = "size" in saved && typeof saved.size === "number" && SHOT_PAGE_SIZES.includes(saved.size) ? saved.size : SHOTS_PER_PAGE;
      return { boardId: saved.boardId, offset: Math.floor(saved.offset / size) * size, size };
    }
  } catch { /* A private browser session can still page in memory. */ }
  return { boardId: preferred, offset: 0, size: SHOTS_PER_PAGE };
}
function remember(key: string, position: Position) {
  try { sessionStorage.setItem(key, JSON.stringify(position)); } catch { /* Storage is optional. */ }
}

export function useShotCollection(api: AssetsStoryboardPort, scope: WorkspaceProjectScope, view: StoryboardView, initialBoardId?: string, initialShotId?: string, freeCanvas = false) {
  const { workspaceId, projectId, episodeId } = scope;
  const epoch = useAuthStore(state => state.sessionEpoch);
  const stableScope = useMemo(() => ({ workspaceId, projectId, episodeId }), [workspaceId, projectId, episodeId]);
  const storageKey = "shot-list:" + JSON.stringify([epoch, workspaceId, projectId, episodeId]);
  const initial = useMemo(() => readPosition(storageKey, initialBoardId), [storageKey, initialBoardId]);
  const [position, setPosition] = useState<{ storageKey: string; initial: Position; value: Position }>();
  const desired = position?.storageKey === storageKey && position.initial === initial ? position.value : initial;
  const studio = view === "storyboard";
  const paged = view === "list" || view === "batch";
  const offset = paged ? desired.offset : 0;
  const locateShot = freeCanvas || (studio && initialBoardId) ? undefined : initialShotId;
  const requestKey = JSON.stringify([storageKey, view, desired.boardId, offset, desired.size, locateShot, freeCanvas]);
  const linkKey = JSON.stringify([storageKey, initialBoardId, locateShot]);
  const resolvedLink = useRef("");
  const [focus, setFocus] = useState<{ navigation: string; id: string; open: boolean }>();
  const active = useRef<AbortController | null>(null);
  const [response, setResponse] = useState<{ key: string; scope: string; view: StoryboardView; page: PageResult<ShotItem>; context: SessionContext; contextOnly?: boolean }>();
  const [failure, setFailure] = useState<{ key: string; cause: unknown }>();
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (view === "smart") return;
    active.current?.abort();
    const abort = new AbortController();
    active.current = abort;
    setLoading(true); setFailure(undefined);
    try {
      const context = await api.getSessionContext(stableScope, abort.signal);
      if (!context.permissions.includes("shot.view")) throw new AssetsStoryboardApiError(403, "PERMISSION_DENIED", "PERMISSION_DENIED");
      if (freeCanvas) {
        if (abort.signal.aborted) return;
        setResponse(previous => {
          const sameBoard = previous?.scope === storageKey && previous.view === view && previous.page.shotList?.boardId === desired.boardId;
          return { key: requestKey, scope: storageKey, view, context, contextOnly: true,
            page: sameBoard ? previous.page : { items: [], nextToken: null } };
        });
        return;
      }
      const locate = !!locateShot && (studio || (paged && resolvedLink.current !== linkKey));
      let targetBoard = desired.boardId;
      if (locate && !initialBoardId) {
        const found = await api.listShots(stableScope, { search: locateShot, pageSize: 100, omitHistory: studio }, abort.signal);
        targetBoard = found.items.find(item => item.id === locateShot)?.storyboardId ?? desired.boardId;
      }
      const query = { browseStoryboard: true, storyboardId: targetBoard, pageSize: paged ? desired.size : 100, includeQualityPolicy: true, omitHistory: studio };
      let page = await api.listShots(stableScope, { ...query, pageToken: String(offset) }, abort.signal);
      if (locate && !abort.signal.aborted) {
        const index = page.shotList?.order.indexOf(locateShot) ?? -1;
        if (studio && page.shotList && (index < 0 || page.shotList.requestedBoardUnavailable)) {
          throw new AssetsStoryboardApiError(404, "SHOT_NOT_FOUND", "SHOT_NOT_FOUND");
        }
        resolvedLink.current = linkKey;
        if (paged && index >= 0 && page.shotList?.boardId) {
          const boardId = page.shotList.boardId;
          try { sessionStorage.setItem("storyboard-focus:" + JSON.stringify([context.user.id, workspaceId, projectId, boardId]), locateShot); } catch { /* Optional persistence. */ }
          const targetOffset = Math.floor(index / desired.size) * desired.size;
          if (targetOffset !== offset || targetBoard !== desired.boardId) {
            setPosition({ storageKey, initial, value: { boardId, offset: targetOffset, size: desired.size } });
            return;
          }
        }
      }
      if (!paged && page.nextToken) {
        const items = [...page.items], seen = new Set<string>();
        let token = page.nextToken;
        while (token && !abort.signal.aborted) {
          if (seen.has(token)) throw new Error("INVALID_PAGE_TOKEN");
          seen.add(token);
          const more = await api.listShots(stableScope, { ...query, storyboardId: page.shotList?.boardId ?? desired.boardId, pageToken: token }, abort.signal);
          if (!more.items.length || more.collectionVersion !== page.collectionVersion) throw new Error("VERSION_CONFLICT");
          items.push(...more.items); token = more.nextToken ?? "";
        }
        page = { ...page, items, nextToken: null };
      }
      if (abort.signal.aborted) return;
      const boardId = page.shotList?.boardId ?? page.items[0]?.storyboardId;
      if (boardId) remember(storageKey, { boardId, offset: paged ? page.shotList?.offset ?? offset : desired.offset, size: desired.size });
      setResponse({ key: requestKey, scope: storageKey, view, page, context });
    } catch (cause) {
      if (!abort.signal.aborted) {
        setFailure({ key: requestKey, cause });
        if (!studio || (cause instanceof AssetsStoryboardApiError && cause.status !== null && [401, 403, 404].includes(cause.status))) setResponse(undefined);
      }
    } finally { if (!abort.signal.aborted) setLoading(false); }
  }, [api, stableScope, view, desired.boardId, desired.offset, desired.size, paged, studio, freeCanvas, offset, requestKey, storageKey, initial, initialBoardId, locateShot, linkKey, workspaceId, projectId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => {
      window.clearTimeout(timer);
      active.current?.abort();
    };
  }, [load]);
  const displayedBoard = response?.page.shotList?.boardId ?? response?.page.items[0]?.storyboardId;
  const sameStudioBoard = studio && (freeCanvas || !response?.contextOnly) && response?.view === view && response.scope === storageKey && !!initialBoardId && displayedBoard === initialBoardId;
  const result = response?.key === requestKey || sameStudioBoard ? response : undefined;
  const page = result?.page;
  const boardId = page?.shotList?.boardId ?? page?.items[0]?.storyboardId ?? (freeCanvas ? desired.boardId : undefined);
  const focusKey = boardId && result?.context ? "storyboard-focus:" + JSON.stringify([result.context.user.id, workspaceId, projectId, boardId]) : undefined;
  const focusNavigation = JSON.stringify([linkKey, focusKey]);
  const initialFocus = useMemo(() => {
    if (initialShotId) return initialShotId;
    try { return focusKey ? localStorage.getItem(focusKey) ?? sessionStorage.getItem(focusKey) ?? undefined : undefined; }
    catch { return undefined; }
  }, [initialShotId, focusKey]);
  const initialDetailOpen = useMemo(() => {
    if (initialShotId) return true;
    if (!initialFocus || !focusKey) return false;
    try { return sessionStorage.getItem(focusKey + ":detail") === "open"; }
    catch { return false; }
  }, [initialFocus, initialShotId, focusKey]);
  function focusShot(id: string, open = true) {
    setFocus({ navigation: focusNavigation, id, open });
    try {
      if (focusKey) {
        sessionStorage.setItem(focusKey, id);
        localStorage.setItem(focusKey, id);
        sessionStorage.setItem(focusKey + ":detail", open ? "open" : "closed");
      }
    } catch { /* Session storage is optional. */ }
  }
  function visit(board: string | undefined, next: number, size = desired.size) {
    const value = { boardId: board, offset: next, size };
    remember(storageKey, value);
    setPosition({ storageKey, initial, value });
  }
  const linkUnavailable = studio && !freeCanvas && !!initialShotId && page?.shotList &&
    (page.shotList.requestedBoardUnavailable || !page.shotList.order.includes(initialShotId));
  return { context: result?.context, page, boardId, load, loading, focusShot,
    focusedShotId: studio && initialShotId ? initialShotId : focus?.navigation === focusNavigation ? focus.id : initialFocus,
    focusedShotDetailOpen: focus?.navigation === focusNavigation ? focus.open : initialDetailOpen,
    error: failure?.key === requestKey ? failure.cause : linkUnavailable ? new AssetsStoryboardApiError(404, "SHOT_NOT_FOUND", "SHOT_NOT_FOUND") : undefined,
    total: page?.total ?? page?.items.length ?? 0, offset: page?.shotList?.offset ?? offset,
    order: page?.shotList?.order ?? page?.items.map(item => item.id) ?? [],
    pageSize: desired.size, changePageSize: (size: number, keepShot?: string) => {
      const index = keepShot ? page?.shotList?.order.indexOf(keepShot) ?? -1 : -1;
      if (SHOT_PAGE_SIZES.includes(size)) visit(boardId, Math.floor((index >= 0 ? index : offset) / size) * size, size);
    }, chooseBoard: (board: string) => visit(board, 0), turnPage: (next: number) => visit(boardId, next) };
}
