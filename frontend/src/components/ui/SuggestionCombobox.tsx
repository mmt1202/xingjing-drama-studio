import { useMemo, useState, type CSSProperties, type FocusEventHandler } from "react";
import {
  Combobox,
  ComboboxButton,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
} from "@headlessui/react";
import { Check, ChevronDown, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ICON_BTN_CLS, INPUT_CLS } from "./darkroom-tokens";

export interface SuggestionComboboxProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly string[];
  placeholder?: string;
  name?: string;
  disabled?: boolean;
  inputClassName?: string;
  inputStyle?: CSSProperties;
  onBlur?: FocusEventHandler<HTMLInputElement>;
  "aria-label"?: string;
  /** 显示清除按钮（在 value 非空时）。aria-label 通过 clearAriaLabel 提供。 */
  clearable?: boolean;
  clearAriaLabel?: string;
}

export function SuggestionCombobox({
  id,
  value,
  onChange,
  options,
  placeholder,
  name,
  disabled,
  inputClassName = INPUT_CLS,
  inputStyle,
  onBlur,
  "aria-label": ariaLabel,
  clearable,
  clearAriaLabel,
}: SuggestionComboboxProps) {
  const { t } = useTranslation("dashboard");
  const [query, setQuery] = useState("");
  const clearLabel = clearAriaLabel ?? t("clear_input");

  const filtered = useMemo(() => {
    if (query === "") return options;
    const q = query.toLowerCase();
    return options.filter((o) => o.toLowerCase().includes(q));
  }, [options, query]);

  const showClear = clearable && !!value;
  const rightPadding = showClear ? "pr-14" : "pr-8";

  return (
    <Combobox
      value={value}
      onChange={(v) => {
        onChange(v ?? "");
        setQuery("");
      }}
      immediate
      disabled={disabled}
      onClose={() => setQuery("")}
    >
      <div className="relative">
        <ComboboxInput
          id={id}
          name={name}
          aria-label={ariaLabel}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          className={`${inputClassName} ${rightPadding}`}
          style={inputStyle}
          onBlur={onBlur}
          displayValue={(v: string | null) => v ?? ""}
          onChange={(e) => {
            const next = e.target.value;
            setQuery(next);
            onChange(next);
          }}
        />

        {showClear && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              onChange("");
            }}
            className={`absolute right-8 top-1/2 -translate-y-1/2 ${ICON_BTN_CLS}`}
            aria-label={clearLabel}
            disabled={disabled}
            tabIndex={-1}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}

        <ComboboxButton
          className={`group absolute right-2 top-1/2 -translate-y-1/2 ${ICON_BTN_CLS}`}
          aria-label={t("toggle_options")}
        >
          <ChevronDown className="h-4 w-4 transition-transform group-aria-expanded:rotate-180" aria-hidden="true" />
        </ComboboxButton>

        {filtered.length > 0 && (
          <ComboboxOptions
            anchor={{ to: "bottom start", gap: 5, padding: 8 }}
            modal={false}
            className="xj-dropdown-panel z-50 w-[var(--input-width)] max-h-60 overflow-auto p-1 focus:outline-none"
          >
            {filtered.map((option) => (
              <ComboboxOption
                key={option}
                value={option}
                className="xj-dropdown-option flex cursor-pointer select-none items-center justify-between gap-2 px-2.5 py-1.5 text-[13px]"
              >
                {({ selected }) => <>
                  <span className="min-w-0 break-words">{option}</span>
                  {selected && <Check size={14} className="shrink-0" aria-hidden="true" />}
                </>}
              </ComboboxOption>
            ))}
          </ComboboxOptions>
        )}
      </div>
    </Combobox>
  );
}
