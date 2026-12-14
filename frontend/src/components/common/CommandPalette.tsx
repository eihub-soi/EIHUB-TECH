import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { mockEngine } from "../../services/mockEngine";
import { parsePurpose } from "../../utils/purposeParser";
import { Boxes, ClipboardList, Search, X } from "lucide-react";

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
  const requests = mockEngine.getRequests();
  const q = query.trim().toLowerCase();

  const filteredComponents = components.filter(
    (c) =>
      c.name.toLowerCase().includes(q) ||
      (c.sku && c.sku.toLowerCase().includes(q)) ||
      (c.category && c.category.toLowerCase().includes(q))
  );

  const filteredRequests = requests.filter(
    (r) =>
      r.request_code.toLowerCase().includes(q) ||
      (r.component_name && r.component_name.toLowerCase().includes(q)) ||
      (r.student_name && r.student_name.toLowerCase().includes(q))
  );

  const browseRoute = role === "student" ? "/student/browse" : role === "admin" ? "/admin/inventory" : "/faculty/inventory";
  const requestsRoute = role === "student" ? "/student/requests" : role === "admin" ? "/admin/pending-requests" : "/faculty/pending-requests";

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
          type="text"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search components, SKUs, or request codes..."
          aria-label="Search components or requests"
          className="flex-1 bg-transparent text-sm text-[#111827] placeholder:text-[#6B7280] focus:outline-none"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close search"
          className="p-1.5 rounded-lg text-[#6B7280] hover:text-[#111827] hover:bg-[#ECEFF3] transition-colors"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <div className="max-h-96 overflow-y-auto p-4 space-y-5 text-xs">
        {!q && (
          <div>
            <p className="text-xs font-medium text-[#6B7280] mb-2">Quick Navigation</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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
              <button
                type="button"
                onClick={() => {
                  navigate(requestsRoute);
                  onClose();
                }}
                className="flex items-center gap-2.5 p-2.5 rounded-lg bg-[#F6F7F9] border border-[#111827]/8 hover:border-[#1D4ED8]/40 hover:bg-[#EFF6FF] text-[#111827] text-left font-medium transition-colors"
              >
                <ClipboardList className="w-4 h-4 text-[#16A34A] shrink-0" aria-hidden="true" />
                <span>{role === "student" ? "My Borrow Requests" : "Pending Requests"}</span>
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
                      <div className="w-8 h-8 rounded-lg bg-[#ECEFF3] flex items-center justify-center text-[#6B7280] shrink-0">
                        <Boxes className="w-4 h-4" aria-hidden="true" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="font-medium text-[#111827] truncate">{comp.name}</p>
                      <p className="text-[11px] font-mono text-[#6B7280] tabular-nums truncate">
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

        {filteredRequests.length > 0 && (
          <div>
            <p className="text-xs font-medium text-[#4B5565] mb-2">
              Requests ({filteredRequests.length})
            </p>
            <div className="space-y-1">
              {filteredRequests.slice(0, 4).map((req) => (
                <button
                  type="button"
                  key={req.id}
                  onClick={() => {
                    navigate(requestsRoute);
                    onClose();
                  }}
                  className="w-full flex items-center justify-between p-2.5 rounded-lg hover:bg-[#ECEFF3] border border-transparent hover:border-[#111827]/8 text-left transition-colors"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-[#111827] truncate">
                      <span className="font-mono text-[#0B1F4A]">{req.request_code}</span> · {req.component_name}
                    </p>
                    <p className="text-[11px] text-[#6B7280] truncate">
                      {req.student_name || "Student"} · {parsePurpose(req.purpose || req.notes)}
                    </p>
                  </div>
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#ECEFF3] text-[#111827] capitalize shrink-0 ml-3">
                    {req.status}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {q && filteredComponents.length === 0 && filteredRequests.length === 0 && (
          <p className="text-center text-sm text-[#6B7280] py-8">
            No matching results for &ldquo;{query}&rdquo;
          </p>
        )}
      </div>
    </dialog>
  );
};
