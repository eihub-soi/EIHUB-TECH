type EscapeHandler = () => void;
const stack: EscapeHandler[] = [];

export const registerEscapeHandler = (handler: EscapeHandler): () => void => {
  stack.push(handler);
  return () => {
    const index = stack.indexOf(handler);
    if (index !== -1) {
      stack.splice(index, 1);
    }
  };
};

if (typeof window !== "undefined") {
  window.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      if (e.key === "Escape" && stack.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        const topHandler = stack[stack.length - 1];
        topHandler();
      }
    },
    true,
  );
}
