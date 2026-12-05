import { useEffect, useId, useRef, useState } from "react";
import { Aperture, Check, Images, Palette, X } from "lucide-react";
import { STYLE_TEMPLATES } from "@/data/style-templates";
import { AssetsStoryboardApiError } from "./api";
import type { AssetsStoryboardPort, DirectionChoices, ProjectArtDirection, WorkspaceProjectScope } from "./contracts";
import { useProductionText } from "./production-i18n";
import "./art-direction.css";

const worlds = ["period", "historical", "fantasy", "future", "today"] as const;
const filters = ["lookAll", "lookLive", "lookDraw", "lookModel"] as const;
const looks = [
  { id: "film", group: "lookLive", art: "live_cinema" },
  { id: "ink", group: "lookDraw", art: "anim_ink_wushan" },
  { id: "cg", group: "lookModel", art: "anim_3d_cg" },
  { id: "cel", group: "lookDraw", art: "anim_90s_retro" },
  { id: "comic", group: "lookDraw", art: "anim_kr_webtoon" },
  { id: "noir", group: "lookLive", art: "live_kurosawa" },
  { id: "clay", group: "lookModel", art: "anim_clay" },
  { id: "paper", group: "lookDraw", art: "anim_ink_papercut" },
  { id: "felt", group: "lookModel", art: "anim_felt" },
] as const;
const samples = new Map(STYLE_TEMPLATES.map(({ id, thumbnail }) => [id, thumbnail]));
const worldText: Record<string, string> = {
  period: "worldPeriod",
  historical: "worldHistorical",
  fantasy: "worldFantasy",
  future: "worldFuture",
  today: "worldToday",
};
const legacyLook = { period: "film", historical: "", fantasy: "", future: "", today: "" } as const;
type Translator = ReturnType<typeof useProductionText>["t"];

function selections(value: ProjectArtDirection, t: Translator): DirectionChoices {
  const design = value.design;
  if (
    design &&
    typeof design.notes === "string" &&
    (design.look === "" || looks.some((l) => l.id === design.look)) &&
    (design.world === "" || worlds.some((w) => w === design.world))
  )
    return design;
  const match = worlds.find((w) => ["zh", "en", "vi"].some((lng) => t(w + "Text", { lng }) === value.style));
  return match ? { world: match, look: legacyLook[match], notes: "" } : { world: "", look: "", notes: value.style };
}

function summary(choices: DirectionChoices, t: Translator) {
  return (
    [choices.world, choices.look]
      .filter(Boolean)
      .map((key) => t(key))
      .join(" · ") || t(choices.notes.trim() ? "customDirection" : "byStory")
  );
}

export function artDirectionTitle(value: ProjectArtDirection, t: Translator) {
  return summary(selections(value, t), t);
}

export function useArtDirection(api: AssetsStoryboardPort, scope: WorkspaceProjectScope, enabled: boolean) {
  const [value, setValue] = useState<ProjectArtDirection>();
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled || !api.readArtStyle) return;
    const controller = new AbortController();
    void api.readArtStyle(scope, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) {
          setValue(result);
          setFailed(false);
        }
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [api, scope, enabled, revision]);
  return { value, failed, setValue, reload: () => setRevision((n) => n + 1) };
}

export function ArtDirectionSummary({
  value,
  failed,
  edit,
  reload,
}: {
  value?: ProjectArtDirection;
  failed: boolean;
  edit?: () => void;
  reload: () => void;
}) {
  const { t } = useProductionText();
  const choice = value && selections(value, t);
  const look = looks.find((l) => l.id === choice?.look);
  return (
    <section className="xj-art-banner" aria-label={t("style")}>
      <div className="xj-art-cover" aria-hidden="true">
        {look ? <img src={samples.get(look.art)} alt="" /> : <Palette size={30} />}
      </div>
      <div className="xj-art-current">
        <h2>{t("style")}</h2>
        <strong>{choice ? summary(choice, t) : t(failed ? "styleError" : "loadingStyle")}</strong>
        <p>{choice?.notes.trim() || t("artWhen")}</p>
      </div>
      {failed && (
        <button type="button" className="xj-lib-btn" onClick={reload}>
          {t("retry")}
        </button>
      )}
      {edit && value && (
        <button type="button" className="xj-art-switch" onClick={edit}>
          <Images size={16} />
          {t("switchArt")}
        </button>
      )}
    </section>
  );
}

export function DirectionPicker({
  value,
  api,
  scope,
  onSave,
  onClose,
}: {
  value: ProjectArtDirection;
  api: AssetsStoryboardPort;
  scope: WorkspaceProjectScope;
  onSave: (result: ProjectArtDirection) => void;
  onClose: () => void;
}) {
  const { t } = useProductionText();
  const [base, setBase] = useState(value);
  const [draft, setDraft] = useState<DirectionChoices>(() => ({ ...selections(value, t) }));
  const [filter, setFilter] = useState<(typeof filters)[number]>("lookAll");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const title = useId();
  const notes = useId();
  const look = looks.find((l) => l.id === draft.look);
  const original = selections(base, t);
  const dirty =
    draft.look !== original.look || draft.world !== original.world || draft.notes.trim() !== original.notes.trim();
  const style = [draft.world && t(worldText[draft.world]), look && t(look.id + "Info"), draft.notes.trim()]
    .filter(Boolean)
    .join("\n");
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  function close() {
    if (!lock.current) onClose();
  }
  async function save() {
    if (!api.saveArtStyle || lock.current || !dirty || style.length > 1000) return;
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await api.saveArtStyle(scope, base.style, style, { ...draft, notes: draft.notes.trim() });
      onSave(result);
      onClose();
    } catch (cause) {
      setError(cause instanceof AssetsStoryboardApiError && cause.status === 409 ? "styleChanged" : "styleSaveFailed");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  async function reload() {
    if (!api.readArtStyle || lock.current) return;
    lock.current = true;
    setSaving(true);
    try {
      const result = await api.readArtStyle(scope);
      setBase(result);
      setDraft({ ...selections(result, t) });
      onSave(result);
      setError("");
    } catch {
      setError("styleError");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      className="xj-art-dialog"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className="xj-art-top">
        <div>
          <Palette size={20} />
          <h2 id={title}>{t("chooseArt")}</h2>
        </div>
        <button type="button" className="xj-art-close" aria-label={t("close")} disabled={saving} onClick={close}>
          <X size={20} />
        </button>
      </header>
      <div className="xj-art-body">
        <div className="xj-art-options">
          <fieldset disabled={saving} className="xj-worlds">
            <legend>{t("world")}</legend>
            <p>{t("worldHint")}</p>
            <div>
              {["", ...worlds].map((w) => (
                <button
                  key={w}
                  type="button"
                  aria-pressed={draft.world === w}
                  onClick={() => setDraft({ ...draft, world: w })}
                >
                  {t(w || "scriptWorld")}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset disabled={saving} className="xj-look-field">
            <legend>{t("look")}</legend>
            <p>{t("lookHint")}</p>
            <div className="xj-art-filters">
              {filters.map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                  {t(f)}
                </button>
              ))}
            </div>
            <div className="xj-look-grid">
              {looks
                .filter((l) => filter === "lookAll" || l.group === filter)
                .map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    className="xj-look-tile"
                    aria-pressed={draft.look === l.id}
                    onClick={() => setDraft({ ...draft, look: l.id })}
                  >
                    <img src={samples.get(l.art)} loading="lazy" alt="" />
                    <span>{t(l.id)}</span>
                    {draft.look === l.id && (
                      <i>
                        <Check size={13} aria-hidden="true" />
                      </i>
                    )}
                  </button>
                ))}
            </div>
            <button
              type="button"
              className="xj-art-inherit"
              aria-pressed={!draft.look}
              onClick={() => setDraft({ ...draft, look: "" })}
            >
              {!draft.look && <Check size={14} />}
              {t("resetLook")}
            </button>
          </fieldset>
        </div>
        <aside className="xj-art-proof" aria-label={t("previewLabel")}>
          <figure>
            <div className="xj-art-example">
              {look ? (
                <img src={samples.get(look.art)} alt={t(look.id)} />
              ) : (
                <span>
                  <Aperture size={32} />
                  {t("noLook")}
                </span>
              )}
              {look && <small>{t("previewLabel")}</small>}
            </div>
            <figcaption aria-live="polite">
              <strong>{summary(draft, t)}</strong>
              {look && <p>{t(look.id + "Info")}</p>}
            </figcaption>
          </figure>
          <label htmlFor={notes}>{t("noteLabel")}</label>
          <textarea
            id={notes}
            rows={3}
            maxLength={1000}
            placeholder={t("noteGuide")}
            value={draft.notes}
            disabled={saving}
            onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
          />
          {style.length > 1000 && <p role="alert">{t("tooLong")}</p>}
        </aside>
      </div>
      <footer className="xj-art-footer">
        <div>
          <p>{t("scopeNote")}</p>
          {error && (
            <p role="alert">
              {t(error)}{" "}
              {["styleChanged", "styleError"].includes(error) && (
                <button disabled={saving} type="button" className="xj-lib-textbtn" onClick={() => void reload()}>
                  {t("retry")}
                </button>
              )}
            </p>
          )}
        </div>
        <div>
          <button type="button" className="xj-lib-btn" disabled={saving} onClick={close}>
            {t("cancel")}
          </button>
          <button
            type="button"
            className="xj-lib-primary"
            disabled={saving || !dirty || style.length > 1000 || error === "styleChanged"}
            onClick={() => void save()}
          >
            {t(saving ? "savingStyle" : "applyStyle")}
          </button>
        </div>
      </footer>
    </dialog>
  );
}
