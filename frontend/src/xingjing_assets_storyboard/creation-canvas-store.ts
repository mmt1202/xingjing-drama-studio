import { createAuthenticatedFetcher, getSessionEpoch } from "@/utils/auth";
import type { CanvasGraph } from "./creation-canvas-model";
import type { WorkspaceProjectScope } from "./contracts";

interface Document {
  revision: number;
  graph: CanvasGraph | null;
}
type Status = "loading" | "ready" | "saving" | "saved" | "offline" | "conflict" | "error";
interface Snapshot {
  graph: CanvasGraph;
  status: Status;
  canUndo: boolean;
  canRedo: boolean;
}
interface Draft {
  revision: number;
  graph: CanvasGraph;
}

function sameGraph(a: CanvasGraph, b: CanvasGraph | null) {
  if (!b) return false;
  function serialize(graph: CanvasGraph) {
    return JSON.stringify(graph, (key, value: unknown) => {
      if (key === "marks" && Array.isArray(value) && !value.length) return undefined;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
      }
      return value;
    });
  }
  return serialize(a) === serialize(b);
}

const sessions = new Map<string, CanvasSession>();
export function sessionForCanvas(
  scope: WorkspaceProjectScope,
  boardId: string,
  shotId: string,
  initial: CanvasGraph,
) {
  const key = JSON.stringify([getSessionEpoch(), scope.workspaceId, scope.projectId, boardId, shotId]);
  const existing = sessions.get(key);
  if (existing) return existing;
  const session = new CanvasSession(scope, boardId, shotId, initial);
  for (const [id, item] of sessions) {
    if (sessions.size < 16) break;
    if (item.idle) sessions.delete(id);
  }
  sessions.set(key, session);
  return session;
}

export class CanvasSession {
  private readonly url: string;
  private readonly storageKey: string;
  private readonly fetcher: typeof fetch;
  private readonly listeners = new Set<() => void>();
  private current: Snapshot;
  private revision = 0;
  private dirty = false;
  private loading = false;
  private loaded = false;
  private writing = false;
  private inFlight?: Promise<void>;
  private history: CanvasGraph[] = [];
  private future: CanvasGraph[] = [];
  private timer?: number;
  private shared?: Document;
  private initial: CanvasGraph;

  constructor(scope: WorkspaceProjectScope, boardId: string, shotId: string, initial: CanvasGraph) {
    this.initial = initial;
    this.current = { graph: initial, status: "loading", canUndo: false, canRedo: false };
    this.fetcher = createAuthenticatedFetcher({ workspaceId: scope.workspaceId });
    const query = boardId ? "?" + new URLSearchParams({ storyboardId: boardId, shotId }).toString() : "";
    this.url = "/api/v1/projects/" + encodeURIComponent(scope.projectId ?? "") + "/creative-canvas" + query;
    this.storageKey = JSON.stringify([
      "creation-canvas-draft",
      getSessionEpoch(),
      scope.workspaceId,
      scope.projectId,
      boardId,
      shotId,
    ]);
  }
  snapshot = () => this.current;
  get idle() {
    return !this.listeners.size && !this.dirty && !this.writing && !this.loading;
  }
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  private show(status: Status, graph = this.current.graph) {
    this.current = { graph, status, canUndo: this.history.length > 0, canRedo: this.future.length > 0 };
    this.listeners.forEach((notify) => notify());
  }
  private remember() {
    try {
      if (this.dirty)
        localStorage.setItem(
          this.storageKey,
          JSON.stringify({ revision: this.revision, graph: this.current.graph }),
        );
      else localStorage.removeItem(this.storageKey);
    } catch {
      /* Editing remains possible while storage is full. */
    }
  }
  private restore(): Draft | undefined {
    try {
      const value = JSON.parse(localStorage.getItem(this.storageKey) ?? "null") as Partial<Draft> | null;
      if (
        Number.isInteger(value?.revision) &&
        Array.isArray(value?.graph?.nodes) &&
        Array.isArray(value?.graph?.edges) &&
        Array.isArray(value?.graph?.groups)
      )
        return value as Draft;
    } catch {
      /* A previous browser session may have been interrupted during storage. */
    }
    return undefined;
  }
  private async remote(): Promise<Document> {
    const response = await this.fetcher(this.url, { cache: "no-store" });
    if (!response.ok) throw new Error(String(response.status));
    return ((await response.json()) as { data: Document }).data;
  }
  async load() {
    if (this.loading || this.writing) return;
    this.loading = true;
    const draft = this.restore();
    const graphAtStart = this.current.graph;
    try {
      const remote = await this.remote();
      this.loaded = true;
      if (graphAtStart !== this.current.graph && this.dirty) {
        if (remote.revision !== this.revision) {
          this.shared = remote;
          this.show("conflict");
        } else this.schedule();
        return;
      }
      if (draft && !sameGraph(draft.graph, remote.graph)) {
        this.dirty = true;
        this.revision = draft.revision;
        this.shared = remote.revision !== draft.revision ? remote : undefined;
        this.show(this.shared ? "conflict" : "ready", draft.graph);
        if (!this.shared) this.schedule();
      } else {
        this.dirty = false;
        this.revision = remote.revision;
        this.show("ready", remote.graph ?? this.initial);
        this.remember();
      }
    } catch (e) {
      const denied = e instanceof Error && ["401", "403", "404"].includes(e.message);
      if (denied) {
        this.loaded = false;
        this.show("error", { nodes: [], edges: [], groups: [] });
      } else if (draft) {
        this.dirty = true;
        this.revision = draft.revision;
        this.show("offline", draft.graph);
      } else this.show("error");
    } finally {
      this.loading = false;
    }
  }
  edit(next: CanvasGraph) {
    if (this.current.graph === next || this.current.status === "loading" || this.current.status === "error")
      return;
    this.history = [...this.history.slice(-24), this.current.graph];
    this.future = [];
    this.install(next);
  }
  private install(graph: CanvasGraph) {
    this.dirty = true;
    this.show(this.shared ? "conflict" : this.loaded ? "ready" : "offline", graph);
    this.remember();
    if (this.loaded && !this.shared) this.schedule();
  }
  undo() {
    const previous = this.history.pop();
    if (!previous) return;
    this.future.push(this.current.graph);
    this.install(previous);
  }
  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.history.push(this.current.graph);
    this.install(next);
  }
  private schedule() {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), 450);
  }
  flush = () => {
    if (this.inFlight) return this.inFlight;
    const pending = this.write();
    this.inFlight = pending;
    void pending.finally(() => {
      if (this.inFlight === pending) this.inFlight = undefined;
    });
    return pending;
  };
  async confirmSaved() {
    if (this.inFlight) await this.inFlight;
    await this.flush();
    return this.loaded && !this.dirty && !this.shared;
  }
  private async write() {
    if (this.writing || !this.loaded || !this.dirty || this.shared) return;
    const graph = this.current.graph;
    this.writing = true;
    this.show("saving");
    try {
      const response = await this.fetcher(this.url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: this.revision, graph }),
      });
      if (response.status === 409) {
        this.shared = await this.remote();
        this.show("conflict");
        return;
      }
      if (!response.ok) {
        this.show(response.status === 403 || response.status === 422 ? "error" : "offline");
        return;
      }
      const next = ((await response.json()) as { data: Document }).data;
      this.revision = next.revision;
      this.dirty = graph !== this.current.graph;
      this.show(this.dirty ? "ready" : "saved");
      this.remember();
      if (this.dirty) this.schedule();
    } catch {
      this.show("offline");
    } finally {
      this.writing = false;
    }
  }
  resolve(keepMine: boolean) {
    if (!this.shared) return;
    const current = this.shared;
    this.shared = undefined;
    this.revision = current.revision;
    if (keepMine) {
      this.remember();
      void this.flush();
      return;
    }
    this.history = [];
    this.future = [];
    this.dirty = false;
    this.show("saved", current.graph ?? this.initial);
    this.remember();
  }
}
