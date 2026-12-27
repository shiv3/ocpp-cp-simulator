import { useTranslation } from "react-i18next";
import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { FILTER_INPUT_CLASS } from "./filterStyles";

export interface ComboboxOption {
  value: string;
  /** Muted mono text at the right of the option (a version, a location). */
  hint?: string;
  /** Tailwind `bg-*` class of a small dot before the value (a status). */
  dot?: string;
}

/** Options shown at once; typing narrows a longer list. */
const MAX_OPTIONS = 100;

export interface ComboboxProps {
  id: string;
  /** The text in the box; the owner keeps it (the list's filters are URL state). */
  value: string;
  onChange: (value: string) => void;
  options: ComboboxOption[];
  placeholder: string;
  "aria-label": string;
  className?: string;
}

/**
 * A text box with a list of suggestions, for the filters that take free text
 * but have a known set of good values. Typing narrows the list and reports
 * the text at once (the list below it filters live), picking an option sets
 * the text. A native `<datalist>` was not enough: it cannot show a status dot
 * or a hint, and its look and behavior differ per browser.
 */
const Combobox: React.FC<ComboboxProps> = ({
  id,
  value,
  onChange,
  options,
  placeholder,
  "aria-label": ariaLabel,
  className,
}) => {
  const { t } = useTranslation();
  const listId = `${useId()}-${id}-listbox`;
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // The chevron asks for every option, whatever the box holds.
  const [showAll, setShowAll] = useState(false);
  // Index into the rows (the Clear row first when shown); -1 = none active.
  // Focus stays in the input, the active row is named by aria-activedescendant.
  const [active, setActive] = useState(-1);

  // pointerdown rather than blur: a click on an option must land before the
  // list goes away, and Safari does not focus a button on click.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const matching = useMemo(() => {
    const everything =
      showAll || value === "" || options.some((o) => o.value === value);
    if (everything) return options;
    const needle = value.toLowerCase();
    return options.filter((o) => o.value.toLowerCase().includes(needle));
  }, [options, value, showAll]);
  const visible = useMemo(() => matching.slice(0, MAX_OPTIONS), [matching]);
  const more = matching.length - visible.length;

  const hasClear = value !== "";
  const rowCount = visible.length + (hasClear ? 1 : 0);
  const optionId = (index: number) => `${listId}-opt-${index}`;
  // Rows can shrink under the active index (typing, options changing).
  const activeIndex = open && active < rowCount ? active : -1;

  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
    setShowAll(false);
    setActive(-1);
  };

  const pickRow = (index: number) =>
    pick(
      hasClear
        ? index === 0
          ? ""
          : visible[index - 1].value
        : visible[index].value,
    );

  const moveTo = (index: number) => {
    setActive(index);
    document
      .getElementById(optionId(index))
      ?.scrollIntoView?.({ block: "nearest" });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && open) {
      // Ours while the list is open: the side panel's Esc must not also fire.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setActive(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (open && activeIndex >= 0) pickRow(activeIndex);
      else if (open && visible.length > 0) pick(visible[0].value);
    } else if (event.key === "Tab") {
      setOpen(false);
      setActive(-1);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) setOpen(true);
      else if (rowCount > 0)
        moveTo(activeIndex + 1 >= rowCount ? 0 : activeIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) setOpen(true);
      else if (rowCount > 0)
        moveTo(activeIndex <= 0 ? rowCount - 1 : activeIndex - 1);
    } else if (
      (event.key === "Home" || event.key === "End") &&
      open &&
      activeIndex >= 0
    ) {
      // With an active row they move through the list; otherwise they keep
      // moving the text cursor.
      event.preventDefault();
      moveTo(event.key === "Home" ? 0 : rowCount - 1);
    }
  };

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <input
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={
          activeIndex >= 0 ? optionId(activeIndex) : undefined
        }
        aria-autocomplete="list"
        autoComplete="off"
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          setShowAll(false);
          setActive(-1);
          setOpen(true);
        }}
        onFocus={() => {
          setShowAll(false);
          setActive(-1);
          setOpen(true);
        }}
        onKeyDown={handleKeyDown}
        className={cn(FILTER_INPUT_CLASS, "w-full pr-8")}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("consoleShared.combobox.showOptions")}
        onClick={() => {
          if (open && showAll) {
            setOpen(false);
          } else {
            setShowAll(true);
            setActive(-1);
            setOpen(true);
          }
        }}
        className="absolute inset-y-0 right-0 flex w-7 items-center justify-center text-cx-faint hover:text-cx-fg2"
      >
        <ChevronDown className="h-4 w-4" />
      </button>
      {open && (
        <div
          role="listbox"
          id={listId}
          aria-label={ariaLabel}
          className="absolute left-0 top-full z-20 mt-1 max-h-72 min-w-full overflow-auto rounded-[9px] border border-cx-border-strong bg-cx-card p-1 text-[13px] shadow-[0_10px_28px_rgba(0,0,0,0.22)]"
        >
          {hasClear && (
            <OptionButton
              id={optionId(0)}
              active={activeIndex === 0}
              onSelect={() => pick("")}
            >
              <span className="text-cx-muted">
                {t("consoleShared.combobox.clear")}
              </span>
            </OptionButton>
          )}
          {visible.map((option, i) => (
            <OptionButton
              key={option.value}
              id={optionId(i + (hasClear ? 1 : 0))}
              active={activeIndex === i + (hasClear ? 1 : 0)}
              selected={option.value === value}
              onSelect={() => pick(option.value)}
            >
              {option.dot && (
                <span
                  className={cn("h-2 w-2 shrink-0 rounded-full", option.dot)}
                />
              )}
              <span className="whitespace-nowrap text-cx-fg2">
                {option.value}
              </span>
              {option.hint && (
                <span className="ml-auto pl-3 font-mono text-[11px] text-cx-faint">
                  {option.hint}
                </span>
              )}
            </OptionButton>
          ))}
          {more > 0 && (
            <p className="px-2.5 py-1.5 text-xs text-cx-faint">
              {t("consoleShared.combobox.more", { more })}
            </p>
          )}
          {visible.length === 0 && (
            <div className="px-2 py-1.5 text-cx-faint">
              {t("consoleShared.combobox.noMatch")}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const OptionButton: React.FC<{
  id: string;
  /** The row aria-activedescendant points at. */
  active: boolean;
  /** The row holds the current value. */
  selected?: boolean;
  onSelect: () => void;
  children: React.ReactNode;
}> = ({ id, active, selected, onSelect, children }) => (
  <button
    id={id}
    type="button"
    tabIndex={-1}
    role="option"
    aria-selected={active}
    onClick={onSelect}
    className={cn(
      "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-cx-sub",
      (selected || active) && "bg-cx-sub",
    )}
  >
    {children}
  </button>
);

export default Combobox;
