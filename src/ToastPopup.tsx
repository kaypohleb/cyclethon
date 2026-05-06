import { useEffect, useId, useRef, type ReactNode } from "react";

export type PopupProps = {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Optional class on the popup panel. */
  className?: string;
  /** Optional class on the outer wrapper. */
  wrapperClassName?: string;
  /** Accessible label for the popup content. */
  ariaLabel?: string;
  /** When true, Escape will not close the popup. */
  disableEscapeClose?: boolean;
  /** When true, clicking outside will not close the popup. */
  disableOutsideClose?: boolean;
};

/**
 * Generic popup surface with outside-click-to-close.
 * Renders nothing when `open` is false.
 */
export function ToastPopup({
  open,
  onClose,
  children,
  className,
  wrapperClassName,
  ariaLabel,
  disableEscapeClose,
  disableOutsideClose,
}: PopupProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (ev: PointerEvent) => {
      if (disableOutsideClose) return;
      const panel = panelRef.current;
      if (!panel) return;
      if (!panel.contains(ev.target as Node)) onClose();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (disableEscapeClose) return;
      if (ev.key === "Escape") onClose();
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose, disableEscapeClose, disableOutsideClose]);

  if (!open) return null;

  return (
    <div
      className={[wrapperClassName, "toast-popup"].filter(Boolean).join(" ")}
      data-popup-root
    >
      <div
        ref={panelRef}
        className={[className, "toast-popup__panel"].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="false"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : id}
      >
        {ariaLabel ? null : <span id={id} style={{ display: "none" }} />}
        {children}
      </div>
    </div>
  );
}

export default ToastPopup;

