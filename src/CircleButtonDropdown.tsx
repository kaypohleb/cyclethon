import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export type CircleButtonOption<T> = {
  value: T;
  label: ReactNode;
  title?: string;
  disabled?: boolean;
};

export type CircleButtonDropdownProps<T> = {
  /** Optional uppercase caption rendered next to the trigger (e.g. "Cyclethon"). */
  caption?: ReactNode;
  options: CircleButtonOption<T>[];
  /** Currently selected value. `null` for none selected. */
  value: T | null;
  onChange: (value: T) => void;
  /** Custom equality between option values. Defaults to `Object.is`. */
  isEqual?: (a: T, b: T) => boolean;
  /** Rendered inside the trigger when nothing is selected. */
  placeholder?: ReactNode;
  /** Accessible name for the trigger / listbox. */
  ariaLabel?: string;
  /** Native title attribute for the trigger. */
  triggerTitle?: string;
  /** Disable the entire control. */
  disabled?: boolean;
};

/**
 * A small dropdown whose trigger and options are styled as circular pill
 * buttons (reusing `.route3d__Btn`). The panel stays anchored to the trigger
 * and closes on outside click or Escape.
 */
export function CircleButtonDropdown<T>({
  caption,
  options,
  value,
  onChange,
  isEqual = Object.is,
  placeholder,
  ariaLabel,
  triggerTitle,
  disabled,
}: CircleButtonDropdownProps<T>) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (!wrapRef.current?.contains(ev.target as Node)) setOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selected =
    value != null ? options.find((o) => isEqual(o.value, value)) ?? null : null;

  return (
    <div className="route3d__dropdown" ref={wrapRef}>
      {caption ? (
        <span className="route3d__dropdownCaption">{caption}</span>
      ) : null}
      <button
        type="button"
        className={`route3d__Btn route3d__dropdownTrigger${
          open ? " route3d__dropdownTrigger--open" : ""
        }${selected ? " route3d__Btn--active" : ""}`}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={ariaLabel}
        title={triggerTitle}
        disabled={disabled}
      >
        <span className="route3d__dropdownTriggerLabel">
          {selected?.label ?? placeholder ?? "—"}
        </span>
        <span className="route3d__dropdownChevron" aria-hidden>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path
              d="M2 3.5l3 3 3-3"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </button>
      {open ? (
        <div
          id={panelId}
          className="route3d__dropdownPanel"
          role="listbox"
          aria-label={ariaLabel}
        >
          {options.map((o, i) => {
            const active = value != null && isEqual(o.value, value);
            return (
              <button
                key={i}
                type="button"
                role="option"
                aria-selected={active}
                disabled={o.disabled}
                title={o.title}
                className={`route3d__Btn${active ? " route3d__Btn--active" : ""}`}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
              >
                {o.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export default CircleButtonDropdown;
