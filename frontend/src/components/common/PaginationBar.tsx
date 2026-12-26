import React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

interface PaginationBarProps {
  currentPage: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPrev: () => void;
  onNext: () => void;
  onPageSizeChange?: (size: number) => void;
  itemLabel?: string;
}

export const PaginationBar: React.FC<PaginationBarProps> = ({
  currentPage,
  totalPages,
  totalItems,
  pageSize,
  onPrev,
  onNext,
  onPageSizeChange,
  itemLabel = "records",
}) => {
  if (totalItems === 0) return null;

  const start = (currentPage - 1) * pageSize + 1;
  const end = Math.min(currentPage * pageSize, totalItems);

  return (
    <div className="px-4 py-3 border-t border-[#111827]/8 bg-[#F8FAFC] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
      <div className="text-[#4B5565] font-medium tabular-nums">
        Showing <span className="font-semibold text-[#111827]">{start}</span>–
        <span className="font-semibold text-[#111827]">{end}</span> of{" "}
        <span className="font-semibold text-[#111827]">{totalItems}</span> {itemLabel}
      </div>

      <div className="flex items-center flex-wrap justify-between sm:justify-end gap-2">
        {onPageSizeChange && (
          <label className="inline-flex items-center gap-1.5 text-[#4B5565] mr-1">
            <span>Rows:</span>
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="px-2 py-1 rounded-md bg-white border border-[#111827]/12 text-[#111827] font-semibold text-xs"
            >
              {[10, 25, 50, 100].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
        )}
        <span className="text-[#4B5565] font-mono tabular-nums mr-1">
          Page <span className="font-semibold text-[#111827]">{currentPage}</span> of{" "}
          <span className="font-semibold text-[#111827]">{totalPages}</span>
        </span>
        <button
          type="button"
          onClick={onPrev}
          disabled={currentPage <= 1}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#111827]/12 text-[#111827] font-semibold hover:bg-[#ECEFF3] disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Previous</span>
        </button>
        <button
          type="button"
          onClick={onNext}
          disabled={currentPage >= totalPages}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#111827]/12 text-[#111827] font-semibold hover:bg-[#ECEFF3] disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
        >
          <span>Next</span>
          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
