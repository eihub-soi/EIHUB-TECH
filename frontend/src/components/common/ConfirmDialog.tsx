import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";

export interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "primary" | "danger";
  requireInput?: boolean;
  inputLabel?: string;
  inputPlaceholder?: string;
  defaultInputValue?: string;
  isSubmitting?: boolean;
  onCancel: () => void;
  onConfirm: (inputValue?: string) => void;
}

/**
 * Native top-layer modal dialog replacing blocking window.confirm / window.prompt calls.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "primary",
  requireInput = false,
  inputLabel = "Details",
  inputPlaceholder = "Enter details...",
  defaultInputValue = "",
  isSubmitting = false,
  onCancel,
  onConfirm,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputId = useId();
  const titleId = useId();
  const [inputValue, setInputValue] = useState(defaultInputValue);

  useEscapeKey(() => {
    if (!isSubmitting) onCancel();
  }, isOpen);

  useEffect(() => {
    setInputValue(defaultInputValue);
  }, [defaultInputValue, isOpen]);

  useDialogFocusTrap(isOpen, dialogRef);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen && !dialog.open) {
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const canConfirm = !requireInput || inputValue.trim().length > 0;

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!isSubmitting) onCancel();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && !isSubmitting) {
          onCancel();
        }
      }}
      className="w-[calc(100vw-2rem)] max-w-md mx-auto rounded-2xl border border-[#111827]/10 bg-white p-0 shadow-dialog"
    >
      <div className="p-4 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                variant === "danger"
                  ? "bg-red-50 text-[#DC2626] border-red-200"
                  : "bg-[#EFF6FF] text-[#1D4ED8] border-blue-200"
              }`}
            >
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 id={titleId} className="text-base font-semibold text-[#111827] leading-snug">
                {title}
              </h2>
              <p className="mt-1 text-sm text-[#4B5565] leading-relaxed">{description}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            aria-label="Close dialog"
            className="rounded-lg p-1.5 text-[#4B5565] hover:bg-[#ECEFF3] hover:text-[#111827] transition-colors disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {requireInput && (
          <div className="space-y-1.5 pt-1">
            <label htmlFor={inputId} className="block text-xs font-medium text-[#111827]">
              {inputLabel}
            </label>
            <textarea
              id={inputId}
              rows={3}
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder={inputPlaceholder}
              autoFocus
              className="w-full rounded-lg border border-[#111827]/15 bg-[#F6F7F9] px-3 py-2 text-sm text-[#111827] placeholder:text-[#4B5565] focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#111827]/8">
          <button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            className="rounded-lg border border-[#111827]/12 bg-white px-4 py-2 text-sm font-medium text-[#4B5565] hover:bg-[#ECEFF3] hover:text-[#111827] transition-colors disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={isSubmitting || !canConfirm}
            onClick={() => onConfirm(requireInput ? inputValue.trim() : undefined)}
            className={`rounded-lg px-4 py-2 text-sm font-semibold text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
              variant === "danger"
                ? "bg-[#DC2626] hover:bg-red-700"
                : "bg-[#0B1F4A] hover:bg-[#163570]"
            }`}
          >
            {isSubmitting ? "Processing..." : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
};
