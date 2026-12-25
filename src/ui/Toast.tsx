import { memo } from "react";

export interface ToastMessage {
  id: number;
  text: string;
}

export const ToastHost = memo(function ToastHost({
  toasts,
  placement = "default",
}: {
  toasts: ToastMessage[];
  placement?: "default" | "player";
}) {
  if (toasts.length === 0) return null;
  return (
    <div
      className={
        placement === "player" ? "toast-host toast-host-player" : "toast-host"
      }
      role="status"
      aria-live="polite"
      data-testid="toast-host"
    >
      {toasts.map((toast) => (
        <div key={toast.id} className="toast-pill">
          {toast.text}
        </div>
      ))}
    </div>
  );
});
