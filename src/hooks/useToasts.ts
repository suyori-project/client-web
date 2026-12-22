import { useCallback, useRef, useState } from "react";
import type { ToastMessage } from "../ui/Toast.tsx";

export function useToasts() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const seq = useRef(0);

  const pushToast = useCallback((text: string) => {
    const id = ++seq.current;
    setToasts((prev) => [...prev.slice(-2), { id, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3000);
  }, []);

  return { toasts, pushToast };
}
