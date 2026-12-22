import { useEffect, type ReactNode } from "react";
import { XIcon } from "./Icons.tsx";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  size?: "default" | "wide" | "sm";
  frosted?: boolean;
  ariaLabel: string;
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}

export function Modal({
  open,
  onClose,
  title,
  size = "default",
  frosted = false,
  ariaLabel,
  header,
  footer,
  children,
}: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const classes = [
    "modal-surface",
    size === "wide" ? "modal-surface-wide" : "",
    size === "sm" ? "modal-surface-sm" : "",
    frosted ? "modal-surface-frosted" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={classes}>
        <div className="modal-drag-handle" aria-hidden="true" />
        {header ?? (
          <div className="modal-header">
            <h2 className="modal-title">{title}</h2>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close"
              onClick={onClose}
            >
              <XIcon size={18} />
            </button>
          </div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}
