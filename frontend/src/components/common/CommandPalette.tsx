import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { mockEngine } from "../../services/mockEngine";
import { Boxes, Search, X } from "lucide-react";

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ isOpen, onClose }) => {
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const { role } = useAuth();
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen && !dialog.open) {
      setQuery("");
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const components = mockEngine.getComponents();
  const q = query.trim().toLowerCase();

  const filteredComponents = components.filter(
    (c) =>
      (role !== "student" || c.is_active !== false) &&
      (c.name.toLowerCase().includes(q) ||
        (c.sku && c.sku.toLowerCase().includes(q)) ||
        (c.category && c.category.toLowerCase().includes(q)))
  );

  const browseRoute = role === "student" ? "/student/browse" : role === "admin" ? "/admin/inventory" : "/faculty/inventory";

  return (
    <dialog
      ref={dialogRef}
      aria-label="Command palette"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="w-full max-w-2xl rounded-2xl border border-[#111827]/12 bg-white p-0 shadow-dialog mt-20"
    >
      <div className="flex items-center gap-3 px-4 py-3.5 border-b border-[#111827]/8">
        <Search className="w-4 h-4 text-[#4B5565] shrink-0" aria-hidden="true" />
        <input
          id="command-palette-search"
          name="command-palette-search"
          type="text"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search components, SKUs, or categories..."
          aria-label="Search components"
          className="flex-1 bg-transparent text-sm text-[#111827] placeholder:text-[#4B5565] focus:outline-none"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close search"
          className="p-1.5 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-[#ECEFF3] transition-colors"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <div className="max-h-96 overflow-y-auto p-4 space-y-5 text-xs">
        {!q && (
          <div>
            <p className="text-xs font-medium text-[#4B5565] mb-2">Quick Navigation</p>
            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() => {
                  navigate(browseRoute);
                  onClose();
                }}
                className="flex items-center gap-2.5 p-2.5 rounded-lg bg-[#F6F7F9] border border-[#111827]/8 hover:border-[#1D4ED8]/40 hover:bg-[#EFF6FF] text-[#111827] text-left font-medium transition-colors"
              >
                <Boxes className="w-4 h-4 text-[#1D4ED8] shrink-0" aria-hidden="true" />
                <span>{role === "student" ? "Browse Components" : "Manage Inventory"}</span>
              </button>
            </div>
          </div>
        )}

        {filteredComponents.length > 0 && (
          <div>
            <p className="text-xs font-medium text-[#4B5565] mb-2">
              Components ({filteredComponents.length})
            </p>
            <div className="space-y-1">
              {filteredComponents.slice(0, 6).map((comp) => (
                <button
                  type="button"
                  key={comp.id}
                  onClick={() => {
                    navigate(browseRoute);
                    onClose();
                  }}
                  className="w-full flex items-center justify-between p-2.5 rounded-lg hover:bg-[#ECEFF3] border border-transparent hover:border-[#111827]/8 text-left transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {comp.image_url ? (
                      <img
                        src={comp.image_url}
                        alt=""
                        className="w-8 h-8 rounded-lg object-cover border border-[#111827]/8 shrink-0 bg-[#F6F7F9]"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-lg bg-[#ECEFF3] flex items-center justify-center text-[#4B5565] shrink-0">
                        <Boxes className="w-4 h-4" aria-hidden="true" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="font-medium text-[#111827] truncate">{comp.name}</p>
                      <p className="text-[11px] font-mono text-[#4B5565] tabular-nums truncate">
                        {comp.sku} · {comp.cabinet || "Lab A"}
                      </p>
                    </div>
                  </div>
                  <span className="text-xs font-mono font-medium text-[#16A34A] tabular-nums shrink-0 ml-3">
                    {comp.available_stock} avail
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {q && filteredComponents.length === 0 && (
          <p className="text-center text-sm text-[#4B5565] py-8">
            No matching results for &ldquo;{query}&rdquo;
          </p>
        )}
      </div>
    </dialog>
  );
};
