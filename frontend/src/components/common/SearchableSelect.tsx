import React, {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Loader2, Search, X } from "lucide-react";

export interface RemoteOptionsPage {
  items: string[];
  has_more: boolean;
  total?: number;
}

export interface SearchableSelectProps {
  id?: string;
  label: string;
  value: string;
  onChange: (nextValue: string) => void;
  options: string[];
  allOptionLabel?: string;
  placeholder?: string;
  emptyMessage?: string;
  capitalizeOptions?: boolean;
  fetchRemoteOptions?: (search: string, page: number) => Promise<RemoteOptionsPage>;
  debounceMs?: number;
  disabled?: boolean;
}

interface DropdownOption {
  value: string;
  label: string;
}

const ITEM_HEIGHT = 34;
const VIRTUAL_THRESHOLD = 60;
const OVERSCAN = 6;
const MAX_DROPDOWN_HEIGHT = 280;

export const SearchableSelect: React.FC<SearchableSelectProps> = ({
  id,
  label,
  value,
  onChange,
  options,
  allOptionLabel,
  placeholder = "Search...",
  emptyMessage = "No matching options found",
  capitalizeOptions = false,
  fetchRemoteOptions,
  debounceMs = 250,
  disabled = false,
}) => {
  const autoId = useId();
  const controlId = id || `searchable-select-${autoId}`;
  const labelId = `${controlId}-label`;
  const listboxId = `${controlId}-listbox`;

  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);

  const [remoteItems, setRemoteItems] = useState<string[]>([]);
  const [remotePage, setRemotePage] = useState(1);
  const [remoteHasMore, setRemoteHasMore] = useState(false);
  const [remoteTotal, setRemoteTotal] = useState<number | undefined>(undefined);
  const [loadingRemote, setLoadingRemote] = useState(false);

  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUpward: boolean;
  }>({ top: 0, left: 0, width: 240, openUpward: false });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);

  const formatOptionLabel = useCallback(
    (raw: string) => {
      if (!capitalizeOptions) return raw;
      return raw.replace(/\b\w/g, (ch) => ch.toUpperCase());
    },
    [capitalizeOptions],
  );

  // Debounce search query for server-side fetching
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, debounceMs);
    return () => window.clearTimeout(timer);
  }, [search, debounceMs]);

  // Fetch remote options when dropdown opens or debouncedSearch changes
  useEffect(() => {
    if (!isOpen || !fetchRemoteOptions) return;
    const seq = ++requestSeqRef.current;
    setLoadingRemote(true);
    fetchRemoteOptions(debouncedSearch, 1)
      .then((res) => {
        if (seq !== requestSeqRef.current) return;
        setRemoteItems(Array.isArray(res?.items) ? res.items : []);
        setRemotePage(1);
        setRemoteHasMore(Boolean(res?.has_more));
        setRemoteTotal(typeof res?.total === "number" ? res.total : undefined);
      })
      .catch(() => {
        if (seq !== requestSeqRef.current) return;
      })
      .finally(() => {
        if (seq === requestSeqRef.current) setLoadingRemote(false);
      });
  }, [isOpen, debouncedSearch, fetchRemoteOptions]);

  const loadNextRemotePage = useCallback(() => {
    if (!fetchRemoteOptions || !remoteHasMore || loadingRemote) return;
    const nextPage = remotePage + 1;
    const seq = ++requestSeqRef.current;
    setLoadingRemote(true);
    fetchRemoteOptions(debouncedSearch, nextPage)
      .then((res) => {
        if (seq !== requestSeqRef.current) return;
        const nextItems = Array.isArray(res?.items) ? res.items : [];
        setRemoteItems((prev) => [...prev, ...nextItems]);
        setRemotePage(nextPage);
        setRemoteHasMore(Boolean(res?.has_more));
        if (typeof res?.total === "number") setRemoteTotal(res.total);
      })
      .catch(() => {
        // Keep existing loaded items on transient pagination errors
      })
      .finally(() => {
        if (seq === requestSeqRef.current) setLoadingRemote(false);
      });
  }, [fetchRemoteOptions, remoteHasMore, loadingRemote, remotePage, debouncedSearch]);

  // Merge, deduplicate, and sort all options alphabetically
  const sortedUniqueOptions = useMemo(() => {
    const byLower = new Map<string, string>();
    const addValue = (raw: string) => {
      const clean = String(raw || "").trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!byLower.has(key)) byLower.set(key, clean);
    };
    options.forEach(addValue);
    remoteItems.forEach(addValue);
    return Array.from(byLower.values()).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
  }, [options, remoteItems]);

  const filteredOptions = useMemo<DropdownOption[]>(() => {
    const q = search.trim().toLowerCase();
    const list: DropdownOption[] = [];
    if (allOptionLabel) {
      if (!q || allOptionLabel.toLowerCase().includes(q) || "all".includes(q)) {
        list.push({ value: "All", label: allOptionLabel });
      }
    }
    for (const item of sortedUniqueOptions) {
      const display = formatOptionLabel(item);
      if (!q || display.toLowerCase().includes(q) || item.toLowerCase().includes(q)) {
        list.push({ value: item, label: display });
      }
    }
    return list;
  }, [allOptionLabel, sortedUniqueOptions, search, formatOptionLabel]);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < MAX_DROPDOWN_HEIGHT + 12 && rect.top > MAX_DROPDOWN_HEIGHT + 12;
    setCoords({
      top: openUpward ? rect.top - 6 : rect.bottom + 6,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - Math.max(rect.width, 220) - 8)),
      width: Math.max(rect.width, 220),
      openUpward,
    });
  }, []);

  const closeDropdown = useCallback((restoreFocus = false) => {
    setIsOpen(false);
    setSearch("");
    setScrollTop(0);
    if (restoreFocus) {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });

    const onScrollOrResize = () => updatePosition();
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        dropdownRef.current?.contains(target)
      ) {
        return;
      }
      closeDropdown(false);
    };

    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [isOpen, updatePosition, closeDropdown]);

  // Reset highlighted index when filtered options change
  useEffect(() => {
    if (!isOpen) return;
    const selectedIdx = filteredOptions.findIndex(
      (opt) => opt.value.toLowerCase() === value.toLowerCase(),
    );
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
  }, [filteredOptions, value, isOpen]);

  // Keep highlighted option scrolled into view
  useEffect(() => {
    if (!isOpen || !listRef.current || filteredOptions.length === 0) return;
    const listEl = listRef.current;
    const itemTop = activeIndex * ITEM_HEIGHT;
    const itemBottom = itemTop + ITEM_HEIGHT;
    if (itemTop < listEl.scrollTop) {
      listEl.scrollTop = itemTop;
    } else if (itemBottom > listEl.scrollTop + listEl.clientHeight) {
      listEl.scrollTop = itemBottom - listEl.clientHeight;
    }
  }, [activeIndex, isOpen, filteredOptions.length]);

  const handleSelect = (optValue: string) => {
    onChange(optValue);
    closeDropdown(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeDropdown(true);
      return;
    }
    if (e.key === "Tab") {
      closeDropdown(false);
      return;
    }
    if (filteredOptions.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filteredOptions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + filteredOptions.length) % filteredOptions.length);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActiveIndex(filteredOptions.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosen = filteredOptions[activeIndex];
      if (chosen) handleSelect(chosen.value);
    }
  };

  const handleListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setScrollTop(el.scrollTop);
    if (
      fetchRemoteOptions &&
      remoteHasMore &&
      !loadingRemote &&
      el.scrollHeight - el.scrollTop - el.clientHeight < 48
    ) {
      loadNextRemotePage();
    }
  };

  const displayValue = useMemo(() => {
    if (value === "All" && allOptionLabel) return allOptionLabel;
    return formatOptionLabel(value);
  }, [value, allOptionLabel, formatOptionLabel]);

  const useVirtual = filteredOptions.length > VIRTUAL_THRESHOLD;
  const visibleCount = Math.ceil(220 / ITEM_HEIGHT);
  const startIdx = useVirtual
    ? Math.max(0, Math.floor(scrollTop / ITEM_HEIGHT) - OVERSCAN)
    : 0;
  const endIdx = useVirtual
    ? Math.min(filteredOptions.length, startIdx + visibleCount + OVERSCAN * 2)
    : filteredOptions.length;
  const visibleOptions = filteredOptions.slice(startIdx, endIdx);

  const activeDescendantId =
    isOpen && filteredOptions[activeIndex]
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  return (
    <div className="min-w-0">
      <label
        id={labelId}
        htmlFor={controlId}
        className="block text-[10px] text-gray-700 font-bold uppercase mb-1 truncate"
      >
        {label}
      </label>

      <button
        ref={triggerRef}
        id={controlId}
        type="button"
        disabled={disabled}
        role="combobox"
        aria-labelledby={labelId}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={isOpen ? listboxId : undefined}
        onClick={() => !disabled && setIsOpen((prev) => !prev)}
        onKeyDown={handleKeyDown}
        className={`w-full h-10 px-3 rounded-xl glass-input font-semibold text-xs text-left flex items-center justify-between gap-2 transition-colors ${
          disabled
            ? "opacity-50 cursor-not-allowed text-[#4B5565]"
            : "text-[#111827] hover:border-[#0B1F4A]/40 focus:outline-none focus:ring-2 focus:ring-[#0B1F4A]/20"
        } ${isOpen ? "ring-2 ring-[#0B1F4A]/20 border-[#0B1F4A]/40" : ""}`}
      >
        <span className="truncate">{displayValue}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[#4B5565] shrink-0 transition-transform duration-150 ${
            isOpen ? "rotate-180 text-[#0B1F4A]" : ""
          }`}
        />
      </button>

      {isOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={dropdownRef}
            style={{
              position: "fixed",
              top: coords.openUpward ? undefined : coords.top,
              bottom: coords.openUpward ? window.innerHeight - coords.top : undefined,
              left: coords.left,
              width: coords.width,
              maxHeight: MAX_DROPDOWN_HEIGHT,
            }}
            className="z-[9999] flex flex-col rounded-xl bg-white border border-[#E5E7EB] shadow-xl overflow-hidden text-xs"
            onKeyDown={handleKeyDown}
          >
            {/* Sticky Search Input */}
            <div className="p-2 border-b border-[#E5E7EB] bg-[#F8FAFC] shrink-0">
              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 text-[#4B5565] absolute left-2.5 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setScrollTop(0);
                  }}
                  placeholder={placeholder}
                  aria-label={`Search ${label}`}
                  aria-controls={listboxId}
                  aria-activedescendant={activeDescendantId}
                  className="w-full h-8 pl-8 pr-7 rounded-lg bg-white border border-[#E5E7EB] text-xs text-[#111827] placeholder:text-[#4B5565] focus:outline-none focus:border-[#0B1F4A]"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch("");
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Clear search"
                    className="absolute right-2 text-[#4B5565] hover:text-gray-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Scrollable Options List */}
            <div
              ref={listRef}
              id={listboxId}
              role="listbox"
              aria-labelledby={labelId}
              onScroll={handleListScroll}
              className="flex-1 overflow-y-auto overscroll-contain py-1"
            >
              {filteredOptions.length === 0 ? (
                <div className="px-3 py-6 text-center text-[#4B5565] text-xs">
                  {loadingRemote ? (
                    <span className="inline-flex items-center gap-1.5 text-[#0B1F4A] font-medium">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> Searching...
                    </span>
                  ) : (
                    emptyMessage
                  )}
                </div>
              ) : (
                <div
                  style={
                    useVirtual
                      ? {
                          paddingTop: startIdx * ITEM_HEIGHT,
                          paddingBottom: Math.max(0, (filteredOptions.length - endIdx) * ITEM_HEIGHT),
                        }
                      : undefined
                  }
                >
                  {visibleOptions.map((opt, idx) => {
                    const actualIndex = startIdx + idx;
                    const isSelected = opt.value.toLowerCase() === value.toLowerCase();
                    const isActive = actualIndex === activeIndex;
                    return (
                      <div
                        key={opt.value}
                        id={`${listboxId}-opt-${actualIndex}`}
                        role="option"
                        aria-selected={isSelected}
                        style={{ height: ITEM_HEIGHT }}
                        onMouseEnter={() => setActiveIndex(actualIndex)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelect(opt.value);
                        }}
                        className={`px-3 flex items-center justify-between gap-2 cursor-pointer select-none transition-colors ${
                          isSelected
                            ? "bg-[#EFF6FF] text-[#0B1F4A] font-bold"
                            : isActive
                              ? "bg-[#F3F4F6] text-[#111827] font-medium"
                              : "text-[#374151] font-medium hover:bg-[#F3F4F6]"
                        }`}
                      >
                        <span className="truncate">{opt.label}</span>
                        {isSelected && <Check className="w-3.5 h-3.5 text-[#0B1F4A] shrink-0" />}
                      </div>
                    );
                  })}
                </div>
              )}

              {(loadingRemote || remoteHasMore) && filteredOptions.length > 0 && (
                <div className="px-3 py-1.5 text-[11px] text-[#4B5565] border-t border-[#F3F4F6] flex items-center justify-between bg-[#F9FAFB]">
                  <span>
                    {loadingRemote
                      ? "Loading more..."
                      : `Showing ${sortedUniqueOptions.length}${remoteTotal ? ` of ${remoteTotal}` : ""}`}
                  </span>
                  {!loadingRemote && remoteHasMore && (
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        loadNextRemotePage();
                      }}
                      className="text-[#0B1F4A] font-semibold hover:underline"
                    >
                      Load more
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
