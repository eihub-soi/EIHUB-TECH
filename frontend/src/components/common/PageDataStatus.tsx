import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface PageErrorBannerProps {
  error: string | null | undefined;
  onRetry?: () => void;
  isRetrying?: boolean;
  className?: string;
}

export const PageErrorBanner: React.FC<PageErrorBannerProps> = ({
  error,
  onRetry,
  isRetrying = false,
  className = "",
}) => {
  if (!error) return null;
  return (
    <div
      role="alert"
      className={`bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs text-red-700 ${className}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
        <span className="truncate sm:whitespace-normal">{error}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={isRetrying}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-red-300 text-red-700 hover:bg-red-100 font-medium shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? "animate-spin" : ""}`} />
          Retry
        </button>
      )}
    </div>
  );
};

export const PageLoadingSkeleton: React.FC<{ rows?: number }> = ({ rows = 5 }) => (
  <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3 animate-pulse" aria-busy="true" aria-label="Loading data">
    {Array.from({ length: rows }).map((_, i) => (
      <div key={i} className="flex items-center justify-between gap-4 py-2 border-b border-gray-100 last:border-b-0">
        <div className="space-y-1.5 flex-1">
          <div className="h-3.5 bg-gray-200 rounded w-1/3" />
          <div className="h-2.5 bg-gray-100 rounded w-1/2" />
        </div>
        <div className="h-6 bg-gray-200 rounded w-20" />
      </div>
    ))}
  </div>
);
