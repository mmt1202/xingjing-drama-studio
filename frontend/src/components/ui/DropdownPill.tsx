import type { ReactNode } from "react";
import { Listbox, ListboxButton, ListboxOption, ListboxOptions } from "@headlessui/react";
import { Check, ChevronDown } from "lucide-react";

interface DropdownPillProps<T extends string> {
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
  label?: string;
  className?: string;
  renderOption?: (value: T) => ReactNode;
  disabled?: boolean;
}

export function DropdownPill<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
  renderOption,
  disabled,
}: DropdownPillProps<T>) {
  const display = (option: T) => renderOption ? renderOption(option) : option;

  return (
    <Listbox value={value} onChange={onChange} disabled={disabled}>
      <div className={className}>
        <ListboxButton className="xj-dropdown-trigger group inline-flex items-center gap-1.5 border px-2.5 py-0.5 text-xs transition-colors">
          {label && <span className="text-text-3">{label}</span>}
          <span>{display(value)}</span>
          {!disabled && <ChevronDown className="size-3 transition-transform group-aria-expanded:rotate-180" aria-hidden="true" />}
        </ListboxButton>
        <ListboxOptions
          anchor={{ to: "bottom start", gap: 5, padding: 8 }}
          modal={false}
          className="xj-dropdown-panel z-50 max-h-[min(22rem,55dvh)] min-w-[max(8.75rem,var(--button-width))] overflow-y-auto p-1 text-xs focus:outline-none"
        >
          {options.map((option) => (
            <ListboxOption key={option} value={option} className="xj-dropdown-option flex items-center gap-2 px-2.5 py-1.5 cursor-pointer">
              <span className="flex-1">{display(option)}</span>
              {option === value && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
            </ListboxOption>
          ))}
        </ListboxOptions>
      </div>
    </Listbox>
  );
}
