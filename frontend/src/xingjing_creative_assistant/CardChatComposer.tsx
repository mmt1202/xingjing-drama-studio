import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { ArrowUp, Check, ChevronDown, ChevronRight, Clapperboard, Image, MessageCircle, Plus, Search, SlidersHorizontal, Square, WandSparkles, X } from "lucide-react";
import { AiModelFields, compatibleSelection, modelsFor, selectionForModel } from "@/xingjing_ai/AiModelFields";
import type { useActionAiOptions } from "@/xingjing_ai/AiActionSettings";
import { useAiTranslation } from "@/xingjing_ai/i18n";
import { choiceTarget, inheritedSelection, readActionChoice, type AiSelection } from "@/xingjing_ai/overrides";
import { useAiSettings } from "@/xingjing_ai/use-ai-settings";
import type { CreativeReference, CreativeScope, LinkedChatMedia } from "./api";
import { useCreativeText } from "./i18n";

export type ComposerSkill = { id: string; title: string; hint: string; instruction: string; reference?: "image" | "video" };
export type ComposerMode = { kind: "image" | "video"; title: string; hint: string };
type Menu = "mode" | "skills" | "model" | "attach";
type ModelChoice = ReturnType<typeof useActionAiOptions>;

type Props = {
  scope: CreativeScope; kind: string; choice: ModelChoice; composer: RefObject<HTMLTextAreaElement | null>;
  text: string; placeholder: string; onText: (value: string) => void; canCompose: boolean; readOnly: boolean;
  modes?: ComposerMode[]; skills?: ComposerSkill[]; skillId?: string; onSkill: (id?: string) => void;
  onMode?: (kind: ComposerMode["kind"], text: string) => void;
  requiredReference?: "image" | "video";
  references: CreativeReference[]; onAttach: (files: File[]) => void; onRemove: (id: string) => void;
  linked?: readonly LinkedChatMedia[]; onLink: (item: LinkedChatMedia) => void;
  sending: boolean; canStop: boolean; onStop: () => void; onSend: (message: string) => void;
  onOptimize?: (message: string) => void;
  canOptimize?: boolean;
};

export function CardChatComposer(props: Props) {
  const { scope, choice, kind, composer, text, skills = [], modes = [], references, canCompose } = props;
  const { t } = useCreativeText();
  const { t: ai } = useAiTranslation();
  const profile = useAiSettings(scope.workspaceId, scope.projectId);
  const resolved = profile.data?.tasks[kind];
  const model = (choice.value.model ? profile.models.find(item => item.id === choice.value.model)?.label : resolved?.model?.label) ?? ai("chooseModel");
  const [menu, setMenu] = useState<Menu>();
  const [search, setSearch] = useState("");
  const root = useRef<HTMLFormElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const target = choiceTarget(choice.key);
  const saving = !!profile.savingChoices?.has(JSON.stringify([kind, target]));
  const skill = skills.find(s => s.id === props.skillId);
  const message = [skill?.instruction, text.trim()].filter(Boolean).join("\n\n");
  const canPickSkill = !props.readOnly && !props.sending;
  const required = skill?.reference ?? props.requiredReference;
  const missing = required && !references.some(ref => ref.kind === required) ? required : undefined;
  const tooLong = message.length > 6000;
  const canSend = canCompose && !saving && !missing && !tooLong && Boolean(message);
  const matching = skills.filter(s => (s.title + " " + s.hint).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));

  function toggle(next: Menu, trigger: HTMLButtonElement) {
    opener.current = trigger;
    setSearch("");
    setMenu(current => current === next ? undefined : next);
  }
  function close() {
    setMenu(undefined);
    opener.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!menu) return;
    const form = root.current;
    if (menu === "skills") searchField.current?.focus({ preventScroll: true });
    const onOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setMenu(undefined);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault(); event.stopPropagation(); close();
    };
    form?.addEventListener("keydown", onEscape);
    document.addEventListener("pointerdown", onOutside);
    return () => { form?.removeEventListener("keydown", onEscape); document.removeEventListener("pointerdown", onOutside); };
  }, [menu]);
  function send() {
    if (!canSend) return;
    setMenu(undefined);
    props.onSend(message);
  }
  return <form ref={root} className="xj-chat-box" onSubmit={event => { event.preventDefault(); send(); }}>
    {menu && <div className="xj-chat-menu xj-dropdown-panel" id={menuId} role="group" aria-label={t(menu === "mode" ? "creationMode" : menu === "skills" ? "composerSkills" : menu === "attach" ? "selectMedia" : "cardModel")}>
      {menu === "attach" && <>
        <strong>{t("fromConnections")}</strong>
        {props.linked?.map(item => <button type="button" className="xj-chat-option xj-dropdown-option" key={item.key}
          disabled={!canCompose || references.length >= 4 || references.some(ref => ref.linkedKey === item.key)}
          onClick={() => { close(); props.onLink(item); }}>
          {item.kind === "video" ? <Clapperboard size={16}/> : <Image size={16}/>}
          <span>{item.name}<small>{item.detail}</small></span>
          {references.some(ref => ref.linkedKey === item.key) && <Check size={14}/>}
        </button>)}
        <button type="button" className="xj-chat-option xj-dropdown-option" disabled={!canCompose || references.length >= 4}
          onClick={() => { close(); filePicker.current?.click(); }}><Plus size={16}/><span>{t("uploadFromDevice")}</span></button>
      </>}
      {menu === "mode" && <>
        <strong>{t("creationMode")}</strong>
        <button type="button" className="xj-chat-option xj-dropdown-option" aria-pressed="true" onClick={close}><MessageCircle size={16}/><span>{t("cardChat")}</span><Check size={15}/></button>
        {modes.map(mode => <button type="button" key={mode.kind} className="xj-chat-option xj-dropdown-option" disabled={!canCompose}
          onClick={() => { setMenu(undefined); props.onMode?.(mode.kind, text.trim()); }}>
          {mode.kind === "image" ? <Image size={16}/> : <Clapperboard size={16}/>}<span>{mode.title}<small>{mode.hint}</small></span><ChevronRight size={14}/>
        </button>)}
        {references.length > 0 && <p>{t("mediaStayInChat")}</p>}
      </>}
      {menu === "skills" && <>
        <label className="xj-chat-search"><Search size={14}/><input ref={searchField} aria-label={t("searchSkills")} placeholder={t("searchSkills")}
          value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault();
            root.current?.querySelector<HTMLButtonElement>(".xj-chat-option")?.focus(); } }}/></label>
        {matching.map(s => <button type="button" key={s.id} className="xj-chat-option xj-dropdown-option" aria-pressed={s.id === skill?.id}
          onClick={() => { props.onSkill(s.id); setMenu(undefined); composer.current?.focus({ preventScroll: true }); }}>
          <WandSparkles size={15}/><span>{s.title}<small>{s.hint}</small></span>{s.id === skill?.id && <Check size={14}/>}
        </button>)}
        {!matching.length && <p role="status">{t("emptySkills")}</p>}
      </>}
      {menu === "model" && <CardModelMenu profile={profile} kind={kind} choice={choice} onDone={close}/>}
    </div>}
    {(skill || references.length > 0) && <div className="xj-chat-attached">
      {skill && <button type="button" disabled={!canPickSkill} aria-label={t("removeSkill") + " · " + skill.title} onClick={() => props.onSkill(undefined)}>
        <WandSparkles size={13}/>{skill.title}<X size={12}/></button>}
      {references.map(ref => <button type="button" key={ref.id} disabled={!canCompose} aria-label={t("remove", { name: ref.fileName })} onClick={() => props.onRemove(ref.id)}>
        {ref.kind === "image" ? <Image size={14}/> : <Clapperboard size={14}/>}<span>{ref.fileName}</span><X size={12}/></button>)}
    </div>}
    <div className="xj-chat-writing">
      <button type="button" className="xj-chat-attach" title={t("selectMedia")} aria-label={t("selectMedia")}
        aria-expanded={props.linked?.length ? menu === "attach" : undefined} aria-controls={menu === "attach" ? menuId : undefined}
        disabled={!canCompose || references.length >= 4} onClick={event => props.linked?.length ? toggle("attach", event.currentTarget) : filePicker.current?.click()}><Plus size={19}/></button>
      <input ref={filePicker} type="file" multiple hidden aria-label={t("uploadFromDevice")} accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm"
        disabled={!canCompose || references.length >= 4} onChange={e => { const files = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; if (files.length) props.onAttach(files); }}/>
      <textarea ref={composer} aria-label={t("message")} placeholder={skill?.instruction ?? props.placeholder} rows={3} maxLength={6000}
        readOnly={props.readOnly} value={text} onFocus={() => setMenu(undefined)} onChange={e => props.onText(e.target.value)} onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          const beforeCursor = e.currentTarget.value.slice(0, e.currentTarget.selectionStart);
          if (e.key === "/" && (!beforeCursor || /\s$/.test(beforeCursor)) && skills.length && canPickSkill) {
            e.preventDefault(); opener.current = root.current?.querySelector<HTMLButtonElement>('[data-tool="skills"]') ?? null; setSearch(""); setMenu("skills");
          } else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
        }}/>
    </div>
    {(missing || tooLong) && <p className="xj-chat-hint" role="status">{t(tooLong ? "tooLong" : missing === "image" ? "skillNeedsImage" : "skillNeedsVideo")}</p>}
    <div className="xj-chat-tools">
      {modes.length ? <button type="button" className="xj-chat-mode xj-dropdown-trigger" aria-label={t("creationMode") + " · " + t("cardChat")} aria-expanded={menu === "mode"}
        aria-controls={menu === "mode" ? menuId : undefined} onClick={e => toggle("mode", e.currentTarget)}><MessageCircle size={14}/>{t("cardChat")}<ChevronDown size={12}/></button>
        : !props.onOptimize && <span className="xj-chat-current"><MessageCircle size={14}/>{t("cardChat")}</span>}
      {props.onOptimize && <button type="button" className="xj-brief-optimize" disabled={!canCompose || saving || !!missing || tooLong || (!message && !props.canOptimize)}
        onClick={() => { setMenu(undefined); props.onOptimize?.(message); }}><WandSparkles size={15}/>{t("optimizeBrief")}</button>}
      {skills.length > 0 && <button type="button" className="xj-dropdown-trigger" data-tool="skills" disabled={!canPickSkill} aria-expanded={menu === "skills"}
        aria-controls={menu === "skills" ? menuId : undefined} onClick={e => toggle("skills", e.currentTarget)}><WandSparkles size={14}/>{t("composerSkills")}</button>}
      <button type="button" className="xj-chat-model xj-dropdown-trigger" title={t("cardModel") + " · " + model} aria-label={t("cardModel") + " · " + model}
        disabled={!canCompose || saving} aria-expanded={menu === "model"} aria-controls={menu === "model" ? menuId : undefined}
        onClick={e => toggle("model", e.currentTarget)}><span>{model}</span><ChevronDown size={12}/></button>
      {props.sending ? <button type="button" className="xj-chat-send" aria-label={t("stopReply")} title={t("stopReply")} disabled={!props.canStop} onClick={props.onStop}><Square size={14}/></button>
        : <button type="submit" className="xj-chat-send" aria-label={t("send")} title={t("send")} disabled={!canSend}><ArrowUp size={18}/></button>}
    </div>
  </form>;
}

function CardModelMenu({ profile, kind, choice, onDone }: {
  profile: ReturnType<typeof useAiSettings>; kind: string; choice: ModelChoice; onDone: () => void;
}) {
  const { t } = useCreativeText();
  const { t: ai } = useAiTranslation();
  const target = choiceTarget(choice.key);
  const saved = profile.actionChoices?.find(item => item.action === kind && item.target === target)?.options;
  const once = readActionChoice(choice.key);
  const hasOnce = Object.keys(once).length > 0;
  const [remember, setRemember] = useState(!hasOnce);
  const [advanced, setAdvanced] = useState(false);
  const [patch, setPatch] = useState<AiSelection>(hasOnce ? once : saved ?? inheritedSelection);
  const [failed, setFailed] = useState(false);
  const saving = !!profile.savingChoices?.has(JSON.stringify([kind, target]));
  const resolved = profile.data?.tasks[kind];
  const models = modelsFor(kind, profile.models);
  const defaults = resolved && !remember && saved ? { ...resolved, config: { ...resolved.config, ...saved },
    model: models.find(m => m.id === saved.model) ?? resolved.model } : resolved;
  async function apply(next: AiSelection) {
    if (saving) return;
    setFailed(false);
    try {
      if (remember && target) { await profile.saveActionChoice(kind, target, next); choice.setValue(inheritedSelection); }
      else choice.setValue(next);
      onDone();
    } catch { setFailed(true); }
  }
  if (profile.error || !defaults || !profile.data?.enabled) return <div role="status"><p>{ai(profile.error ? "readFailed" : profile.data ? "actionDisabled" : "loading")}</p>
    {profile.error && <button type="button" onClick={() => void profile.load()}>{ai("retry")}</button>}</div>;
  return <>
    <div className="xj-chat-model-head"><strong>{t("cardModel")}</strong>
      <select aria-label={t("modelScope")} value={remember ? "card" : "once"} disabled={saving} onChange={e => {
        const forCard = e.target.value === "card";
        setRemember(forCard);
        setPatch(forCard ? saved ?? inheritedSelection : once);
        setFailed(false);
      }}>
        <option value="card">{t("savedForCard")}</option><option value="once">{ai("thisRun")}</option>
      </select></div>
    <button type="button" disabled={saving} className="xj-chat-option xj-dropdown-option" aria-pressed={!patch.model} onClick={() => void apply(inheritedSelection)}>
      <span>{t("followCard", { model: defaults.model?.label ?? ai("unavailable") })}</span>{!patch.model && <Check size={14}/>}</button>
    {models.map(m => <button type="button" className="xj-chat-option xj-dropdown-option" key={m.id} disabled={saving} aria-pressed={patch.model === m.id}
      onClick={() => void apply(selectionForModel(m.id, defaults, patch, models))}><span>{m.label}</span>{patch.model === m.id && <Check size={14}/>}</button>)}
    <button type="button" className="xj-chat-advanced" aria-expanded={advanced} onClick={() => setAdvanced(v => !v)}>
      <SlidersHorizontal size={14}/>{ai("advancedOptions")}<ChevronDown size={13}/></button>
    {advanced && <div className="xj-chat-settings"><AiModelFields advancedOnly action task={kind} resolved={defaults} models={profile.models} patch={patch} disabled={saving} onChange={setPatch}/>
      <button type="button" disabled={saving || !compatibleSelection(kind, defaults, patch, profile.models)} onClick={() => void apply(patch)}>{ai(remember ? "saveChoice" : "useForAction")}</button></div>}
    {failed && <p role="alert">{ai("saveChoiceFailed")}</p>}
  </>;
}
