import { RefObject, useLayoutEffect } from "react";

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

const IGNORED_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "NOSCRIPT", "TEMPLATE"]);

interface InertEntry {
  count: number;
  hadInert: boolean;
}

const inertRefCounts = new WeakMap<HTMLElement, InertEntry>();
const activeDialogStack: HTMLElement[] = [];

function acquireBackgroundInert(dialogEl: HTMLElement): () => void {
  const acquired: HTMLElement[] = [];
  let curr: HTMLElement | null = dialogEl;

  while (curr && curr !== document.body) {
    const parent: HTMLElement | null = curr.parentElement;
    if (!parent) break;
    for (const child of Array.from(parent.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (child === curr) continue;
      if (IGNORED_TAGS.has(child.tagName)) continue;
      // Never inert toast notifications or dialogs opened above this dialog
      if (child.hasAttribute("data-sonner-toaster")) continue;
      const idx = activeDialogStack.indexOf(child);
      const selfIdx = activeDialogStack.indexOf(dialogEl);
      if (idx !== -1 && idx > selfIdx) continue;

      const existing = inertRefCounts.get(child);
      if (existing) {
        existing.count += 1;
      } else {
        const hadInert = child.hasAttribute("inert") || child.inert === true;
        inertRefCounts.set(child, { count: 1, hadInert });
        if (!hadInert) {
          child.inert = true;
          child.setAttribute("inert", "");
        }
      }
      acquired.push(child);
    }
    curr = parent;
  }

  return () => {
    for (const el of acquired) {
      const entry = inertRefCounts.get(el);
      if (!entry) continue;
      entry.count -= 1;
      if (entry.count <= 0) {
        inertRefCounts.delete(el);
        if (!entry.hadInert) {
          el.inert = false;
          el.removeAttribute("inert");
        }
      }
    }
  };
}

/**
 * Moves focus into an open dialog, traps Tab / Shift+Tab inside the topmost active dialog,
 * marks background sibling subtrees (including underlying dialogs) inert via ref-counting,
 * and restores focus to the triggering element when the dialog closes.
 */
export const useDialogFocusTrap = (
  isOpen: boolean,
  containerRef: RefObject<HTMLElement | null>,
) => {
  useLayoutEffect(() => {
    if (!isOpen) return;
    const container = containerRef.current;
    if (!container) return;

    const previousActive = document.activeElement as HTMLElement | null;
    activeDialogStack.push(container);
    const releaseInert = acquireBackgroundInert(container);

    const getFocusable = () =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) =>
          !el.hasAttribute("disabled") &&
          el.getClientRects().length > 0 &&
          getComputedStyle(el).visibility !== "hidden",
      );

    // Move initial focus inside the dialog if not already inside
    if (!container.contains(document.activeElement)) {
      const focusables = getFocusable();
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        container.focus();
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      // Only the topmost open dialog handles Tab / Shift+Tab
      if (activeDialogStack[activeDialogStack.length - 1] !== container) return;

      const focusables = getFocusable();
      if (focusables.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (event.shiftKey) {
        if (!active || active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !container.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const stackIdx = activeDialogStack.lastIndexOf(container);
      if (stackIdx !== -1) activeDialogStack.splice(stackIdx, 1);
      releaseInert();
      if (
        previousActive &&
        previousActive.isConnected &&
        !previousActive.closest("[inert]") &&
        typeof previousActive.focus === "function"
      ) {
        previousActive.focus();
      }
    };
  }, [isOpen, containerRef]);
};
