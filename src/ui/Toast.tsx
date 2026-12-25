import { memo } from "react";

export interface ToastMessage {
  id: number;
  text: string;
}

export const ToastHost = memo(function ToastHost({
  toasts,
}: {
  toasts: ToastMessage[];
}) {
  if (toasts.length === 0) return null;
  return (
    <div
      className="toast-host"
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
