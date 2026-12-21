import { useEffect, useRef } from "react";
import { registerEscapeHandler } from "../utils/escapeManager";

export const useEscapeKey = (onClose: () => void, isOpen: boolean) => {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    const unregister = registerEscapeHandler(() => onCloseRef.current());
    return unregister;
  }, [isOpen]);
};
