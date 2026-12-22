import React, { useState, useEffect } from "react";
import { Outlet } from "react-router-dom";
import { Navbar } from "../components/common/Navbar";
import { Sidebar } from "../components/common/Sidebar";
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
          className="fixed inset-0 top-[61px] z-20 bg-[#111827]/40 backdrop-blur-[2px] lg:hidden transition-opacity duration-200 ease-snappy"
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

        <main id="main-content" className="flex-1 min-w-0 px-4 py-6 sm:px-6 lg:px-8 overflow-y-auto overflow-x-hidden max-w-[1600px] mx-auto w-full">
          <Outlet />
        </main>
      </div>

      <CommandPalette
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
      />
    </div>
  );
};
