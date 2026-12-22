import React from "react";

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error ? error.message : "An unexpected error occurred.";
    return { hasError: true, errorMessage: message };
  }

  componentDidCatch(error: unknown): void {
    if (import.meta.env.DEV) {
      console.error("[ErrorBoundary]", error);
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="min-h-screen bg-[#F6F7F9] text-[#111827] flex items-center justify-center p-6"
          role="alert"
        >
          <div className="max-w-md w-full bg-white rounded-xl border border-[#111827]/10 shadow-sm p-6 text-center space-y-4">
            <div className="w-11 h-11 rounded-full bg-[#FEF2F2] text-[#B91C1C] flex items-center justify-center mx-auto font-bold text-lg">
              !
            </div>
            <div className="space-y-1.5">
              <h1 className="text-base font-semibold text-[#0B1F4A]">
                Something went wrong
              </h1>
              <p className="text-xs text-[#4B5565] leading-relaxed">
                A display error occurred while loading this page. Your saved data is safe.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-4 py-2 rounded-lg bg-[#0B1F4A] text-white text-xs font-medium hover:bg-[#132F6E] transition-colors"
              >
                Reload Page
              </button>
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, errorMessage: "" });
                  window.location.href = "/";
                }}
                className="px-4 py-2 rounded-lg bg-[#F6F7F9] border border-[#111827]/10 text-[#111827] text-xs font-medium hover:bg-[#ECEFF3] transition-colors"
              >
                Go Home
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
