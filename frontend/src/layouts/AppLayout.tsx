import React, { Suspense, useState, useEffect } from "react";
import { Outlet } from "react-router-dom";
import { Navbar } from "../components/common/Navbar";
import { Sidebar } from "../components/common/Sidebar";
import { MobileNavigation } from "../components/common/MobileNavigation";
import { CommandPalette } from "../components/common/CommandPalette";
import { Toaster } from "sonner";
import { useEscapeKey } from "../hooks/useEscapeKey";

export const AppLayout: React.FC = () => {
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(window.innerWidth >= 1024);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 1024);

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 1024);
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEscapeKey(() => setIsSidebarOpen(false), isSidebarOpen && isMobile);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setIsSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <div className="min-h-screen bg-[#F6F7F9] text-[#111827] flex flex-col font-sans">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-3 focus:py-2 focus:rounded-md focus:bg-[#0B1F4A] focus:text-white focus:text-xs focus:font-semibold"
      >
        Skip to main content
      </a>
      <Toaster
        position="top-right"
        theme="light"
        richColors
        toastOptions={{
          style: {
            background: "#FFFFFF",
            border: "1px solid rgba(17, 24, 39, 0.1)",
            color: "#111827",
          },
        }}
      />

      <Navbar
        onOpenSearch={() => setIsSearchOpen(true)}
        onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
      />

      {isSidebarOpen && (
        <div
          className="hidden"
          onClick={() => setIsSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <div className="flex flex-1 overflow-hidden">
        <Sidebar
          isOpen={isSidebarOpen}
          onClose={() => {
            if (window.innerWidth < 1024) {
              setIsSidebarOpen(false);
            }
          }}
        />

        <main
          id="main-content"
          className="flex-1 min-w-0 px-3.5 pt-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] sm:px-6 lg:px-8 lg:py-6 overflow-y-auto overflow-x-hidden max-w-[1600px] mx-auto w-full"
        >
          <Suspense
            fallback={
              <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="Loading page content">
                <div className="h-7 w-48 rounded-xl bg-gray-200/70" />
                <div className="h-32 w-full rounded-2xl bg-white border border-gray-200/70" />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </main>
      </div>

      <MobileNavigation onOpenSearch={() => setIsSearchOpen(true)} />

      <CommandPalette
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
      />
    </div>
  );
};
