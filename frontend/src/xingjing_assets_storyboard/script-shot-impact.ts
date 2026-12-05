import type { ShotItem } from "./contracts";

/** The script parser records code point offsets and trims each paragraph. */
function sourceLines(text: string) {
  const result: { start: number; end: number; text: string }[] = [];
  let offset = 0;
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    const raw = match[0];
    if (!raw) break;
    const value = raw.trim();
    const start = offset + Array.from(raw.slice(0, raw.length - raw.trimStart().length)).length;
    if (value) result.push({ start, end: start + Array.from(value).length, text: value });
    offset += Array.from(raw).length;
  }
  return result;
}
type Change = { manual: boolean; replacement?: string };

/** Align unchanged lines first. Uncertain alignment is always left for review. */
function changedLines(old: string[], next: string[]) {
  let lo = 0, oldHi = old.length, newHi = next.length;
  while (lo < oldHi && lo < newHi && old[lo] === next[lo]) lo++;
  while (lo < oldHi && lo < newHi && old[oldHi - 1] === next[newHi - 1]) { oldHi--; newHi--; }
  const a = old.slice(lo, oldHi), b = next.slice(lo, newHi);
  const changes = new Map<number, Change>();
  const height = a.length + 1, width = b.length + 1;
  if (height * width > 600_000) {
    a.forEach((_, index) => changes.set(lo + index, { manual: true }));
    return changes;
  }
  const lengths = new Uint32Array(height * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    const k = i * width + j;
    lengths[k] = a[i] === b[j] ? 1 + lengths[k + width + 1] : Math.max(lengths[k + width], lengths[k + 1]);
  }
  const preserved: [number, number][] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { preserved.push([i++, j++]); continue; }
    if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) i++;
    else j++;
  }
  preserved.push([a.length, b.length]);
  const remaining = new Set(b);
  let from = 0, to = 0;
  for (const [endA, endB] of preserved) {
    const replacement = endA === from + 1 && endB === to + 1 ? b[to] : undefined;
    for (let k = from; k < endA; k++) changes.set(lo + k, { manual: remaining.has(a[k]), replacement });
    from = endA + 1; to = endB + 1;
  }
  return changes;
}

function speechParts(text: string) {
  const match = /^([^:：\n]{1,60})\s*[:：]\s*(.+)$/u.exec(text);
  return match ? { speaker: match[1].trim(), content: match[2].trim() } : undefined;
}

export function findShotChanges(shots: ShotItem[], version: string, before: string, after: string) {
  const old = sourceLines(before);
  const next = sourceLines(after);
  const changed = changedLines(old.map(l => l.text), next.map(l => l.text));
  if (!changed.size && old.length === next.length) return [];
  const byStart = new Map(old.map((line, index) => [line.start, { ...line, index }]));
  return shots.flatMap(shot => {
    if (shot.sourceContext && shot.sourceContext.scriptVersionId !== version) return [];
    const anchors = shot.sourceAnchors ?? [];
    const unknown = !shot.sourceContext || !anchors.length || anchors.some(anchor => {
      const original = byStart.get(anchor.start);
      return original?.text !== anchor.text || original.end !== anchor.end || (anchor.heading && byStart.get(anchor.heading.start)?.text !== anchor.heading.text);
    });
    const hits = anchors.flatMap(anchor => {
      const change = changed.get(byStart.get(anchor.start)?.index ?? -1);
      return change ? [{ anchor, change }] : [];
    });
    const heading = anchors.find(anchor => anchor.heading && changed.has(byStart.get(anchor.heading.start)?.index ?? -1));
    if (!unknown && !hits.length && !heading) return [];
    const spoken = hits.find(hit => hit.anchor.kind !== "action");
    const oldWords = spoken && speechParts(spoken.anchor.text);
    const newWords = spoken?.change.replacement && speechParts(spoken.change.replacement);
    const dialogue = (shot.dialogue ?? "").split(/\r\n|\r|\n/);
    const matching = dialogue.flatMap((line, index) => spoken &&
      (line.trim() === spoken.anchor.text || (oldWords && line.trim() === oldWords.content)) ? [index] : []);
    const line = matching.length === 1 ? matching[0] + 1 : undefined;
    let speech: string | undefined;
    let replacement: string | undefined;
    if (!unknown && !heading && hits.length === 1 && line && oldWords && newWords && !spoken?.change.manual &&
      oldWords.speaker === newWords.speaker && spoken?.change.replacement) {
      replacement = dialogue[line - 1].trim() === spoken.anchor.text ? spoken.change.replacement : newWords.content;
      dialogue[line - 1] = replacement;
      speech = dialogue.join("\n");
    }
    return [{ shot, manual: unknown || hits.some(hit => hit.change.manual), excerpt: hits[0]?.anchor.text ?? heading?.heading?.text,
      line, speech, replacement }];
  });
}
