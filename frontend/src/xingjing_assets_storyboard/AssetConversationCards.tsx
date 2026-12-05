import { useId, useState, type ReactNode } from "react";
import { BookOpen, BookmarkCheck, Check, FilePenLine, Pencil, Save, Sparkles } from "lucide-react";
import type { ProfileChangeCard } from "@/xingjing_creative_assistant/api";
import { profileDetails, profileLabel, useAssetProfileTranslation } from "./asset-profile-i18n";
import { useAssetEditorTranslation } from "./editor-i18n";
import type { AssetItem } from "./contracts";

export type ProfileCardKind = "profile" | "prompt";

export function FullTextField({ label, value, onChange, disabled, maxLength, placeholder }: {
  label: string; value: string; onChange: (value: string) => void; disabled?: boolean; maxLength?: number; placeholder?: string;
}) {
  const id = useId();
  return <div className="xj-full-field">
    <label htmlFor={id}>{label}</label>
    <div className="xj-full-field-text">
      <span aria-hidden="true">{(value || placeholder || "") + "\u200b"}</span>
      <textarea id={id} rows={1} value={value} maxLength={maxLength} placeholder={placeholder} disabled={disabled}
        onChange={event => onChange(event.target.value)}/>
    </div>
  </div>;
}

export function ProfileCardFrame({ title, kind, status, edit, children, actions }: {
  title: string; kind: ProfileCardKind; status?: string; edit?: ReactNode; children: ReactNode; actions?: ReactNode;
}) {
  const Icon = kind === "prompt" ? FilePenLine : BookOpen;
  return <section className="xj-asset-chat-card" aria-label={title}>
    <header><span className="xj-asset-card-icon"><Icon size={16} aria-hidden="true"/></span><h3>{title}</h3>{status && <small>{status}</small>}{edit}</header>
    <div className="xj-asset-card-content">{children}</div>
    {actions && <footer>{actions}</footer>}
  </section>;
}

export function SavedAssetCards({ asset, onEdit, artwork }: {
  asset: AssetItem; onEdit: (kind: ProfileCardKind) => void; artwork?: ReactNode;
}) {
  const { t } = useAssetEditorTranslation();
  const { t: profile } = useAssetProfileTranslation();
  const brief = typeof asset.metadata.productionBrief === "string" ? asset.metadata.productionBrief : "";
  const details = profileDetails[asset.type].filter(key => typeof asset.metadata[key] === "string" && asset.metadata[key].trim());
  const version = asset.versions.find(item => item.id === asset.currentVersionId)?.versionNo;
  return <section className="xj-asset-saved" aria-label={t("savedCards")}>
    <header><BookmarkCheck size={18} aria-hidden="true"/><h2>{t("savedCards")}</h2>{version && <small>{t("version", { number: version })}</small>}</header>
    <article>
      <div className="xj-saved-card-head"><h3><BookOpen size={15} aria-hidden="true"/>{t(asset.type + "Title")}</h3>
        <button type="button" onClick={() => onEdit("profile")}><Pencil size={13}/>{t("editProfileCard")}</button></div>
      <strong>{asset.name}</strong>{asset.description && <p>{asset.description}</p>}
      {details.length > 0 && <dl>{details.map(key => <div key={key}><dt>{profile(profileLabel(asset.type, key))}</dt><dd>{String(asset.metadata[key])}</dd></div>)}</dl>}
    </article>
    <article>
      <div className="xj-saved-card-head"><h3><FilePenLine size={15} aria-hidden="true"/>{t("productionBrief")}</h3>
        <button type="button" onClick={() => onEdit("prompt")}><Pencil size={13}/>{t(brief ? "editBriefCard" : "writeBrief")}</button></div>
      {brief ? <p className="xj-saved-brief">{brief}</p> : <small>{t("noSavedPrompt")}</small>}
    </article>
    {artwork}
  </section>;
}

export function SuggestedProfileCard({ card, asset, current, disabled, onSave }: {
  card: ProfileChangeCard; asset: AssetItem; current: Record<string, string>; disabled: boolean;
  onSave: (changes: Record<string, string>) => Promise<boolean>;
}) {
  const { t } = useAssetEditorTranslation();
  const { t: field } = useAssetProfileTranslation();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [savedHere, setSavedHere] = useState(false);
  const allowed: readonly string[] = ["name", "description", ...profileDetails[asset.type]];
  const changes = card.changes.filter(item => allowed.includes(item.field));
  if (!changes.length) return null;
  function published(key: string) {
    return key === "name" ? asset.name : key === "description" ? asset.description ?? "" : asset.metadata[key] ?? "";
  }
  const values = Object.fromEntries(changes.map(item => [item.field, (edits[item.field] ?? item.value).trim()]));
  const publishedAlready = savedHere || changes.every(item => published(item.field) === values[item.field]);
  const older = card.revision !== asset.version;
  const changed = changes.some(item => current[item.field] !== item.before && current[item.field] !== values[item.field]);
  const locked = disabled || publishedAlready || changed;
  const label = (key: string) => key === "name" ? t(asset.type + "Name") : key === "description" ? t(asset.type + "Brief") : field(profileLabel(asset.type, key));
  return <ProfileCardFrame kind="profile" title={t("profileSuggestion")} status={publishedAlready ? t("savedCards") : changed ? undefined : t("pendingCard")}
    actions={publishedAlready ? <span role="status"><Check size={14}/>{t("savedProfileCard")}</span> : changed
      ? <span role="status">{t(older ? "versionSuggestion" : "cardChanged")}</span>
      : <button type="button" className="xj-lib-primary" disabled={locked || values.name === ""}
        onClick={() => { void onSave(values).then(saved => { if (saved) setSavedHere(true); }); }}><Save size={14}/>{t("confirmProfile")}</button>}>
    {changes.map(item => <div key={item.field}>
      {publishedAlready || changed ? <><strong>{label(item.field)}</strong><p>{edits[item.field] ?? item.value}</p></>
        : <FullTextField label={label(item.field)} value={edits[item.field] ?? item.value} maxLength={item.field === "name" ? 256 : 4000}
          disabled={locked} onChange={value => setEdits(previous => ({ ...previous, [item.field]: value }))}/>}
      {item.before && <details><summary>{t("fieldBefore")}</summary><p>{item.before}</p></details>}
    </div>)}
  </ProfileCardFrame>;
}

export function AssetChatHeading({ name }: { name: string }) {
  const { t } = useAssetEditorTranslation();
  return <header className="xj-asset-chat-head"><span><Sparkles size={18} aria-hidden="true"/></span>
    <h2>{t("conversation")}</h2><small>{name}</small></header>;
}
