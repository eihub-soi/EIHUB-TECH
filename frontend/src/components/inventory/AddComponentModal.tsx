import React, { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { toast } from "sonner";
import {
  Boxes,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileText,
  Image as ImageIcon,
  MapPin,
  PackageCheck,
  QrCode,
  RefreshCw,
  ShoppingBag,
  UploadCloud,
  X,
  AlertTriangle,
} from "lucide-react";
import { ComponentItem } from "../../types";
import { CategoryDropdown } from "../common/CategoryDropdown";
import { apiRequest } from "../../utils/api";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";

export interface ComponentFormPayload {
  sku: string;
  name: string;
  category: string;
  manufacturer: string;
  model_number: string;
  part_number: string;
  description: string;
  technical_specs: string;
  unit: string;
  datasheet_url: string;
  image_url: string;
  total_stock: number;
  min_stock: number;
  max_stock: number;
  reorder_level: number;
  unit_cost: number;
  stock_condition: string;
  supplier_name: string;
  supplier_contact: string;
  purchase_date: string;
  po_number: string;
  invoice_number: string;
  warranty_period: string;
  building: string;
  department: string;
  room_number: string;
  cabinet: string;
  shelf: string;
  storage_position: string;
  qr_code: string;
  barcode: string;
}

interface AddComponentModalProps {
  isOpen: boolean;
  editingComp: ComponentItem | null;
  existingComponents: ComponentItem[];
  isSaving: boolean;
  onClose: () => void;
  onSave: (payload: ComponentFormPayload) => Promise<void>;
}

const UNIT_OPTIONS = [
  "Pieces",
  "Sets",
  "Boxes",
  "Meters",
  "Kilograms",
  "Liters",
  "Rolls",
  "Pairs",
];

const CONDITION_OPTIONS = ["New", "Refurbished", "Used - Good", "Damaged / Repair"];

function generateAutoSku(category: string, name: string): string {
  const catCode = (category || "GEN").replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase() || "GEN";
  const nameCode = (name || "CMP").replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase() || "CMP";
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `EIH-${catCode}-${nameCode}-${rand}`;
}

export const AddComponentModal: React.FC<AddComponentModalProps> = ({
  isOpen,
  editingComp,
  existingComponents,
  isSaving,
  onClose,
  onSave,
}) => {
  const [openSections, setOpenSections] = useState<Record<number, boolean>>({
    1: true,
    2: false,
    3: true,
    4: false,
    5: false,
  });

  const [skuManualOverride, setSkuManualOverride] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeKey(() => { if (!isSaving) onClose(); }, isOpen);
  useDialogFocusTrap(isOpen, dialogRef);
  const [qrPreviewUrl, setQrPreviewUrl] = useState<string>("");
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadingDatasheet, setUploadingDatasheet] = useState(false);
  const [dynamicUnits, setDynamicUnits] = useState<Array<{ name: string; symbol: string }>>([]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void apiRequest("/api/units?active_only=true")
      .then((res) => {
        if (!active) return;
        const recs = Array.isArray(res?.records) ? res.records : [];
        if (recs.length > 0) {
          setDynamicUnits(recs.map((r: any) => ({ name: String(r.name), symbol: String(r.symbol) })));
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [isOpen]);
  const [validationError, setValidationError] = useState<string | null>(null);

  const [form, setForm] = useState<ComponentFormPayload>({
    sku: "",
    name: "",
    category: "Microcontrollers",
    manufacturer: "",
    model_number: "",
    part_number: "",
    description: "",
    technical_specs: "",
    unit: "Pieces",
    datasheet_url: "",
    image_url: "",
    total_stock: 1,
    min_stock: 5,
    max_stock: 100,
    reorder_level: 5,
    unit_cost: 0,
    stock_condition: "New",
    supplier_name: "",
    supplier_contact: "",
    purchase_date: "",
    po_number: "",
    invoice_number: "",
    warranty_period: "",
    building: "",
    department: "",
    room_number: "",
    cabinet: "",
    shelf: "",
    storage_position: "",
    qr_code: "",
    barcode: "",
  });

  useEffect(() => {
    if (!isOpen) return;
    setValidationError(null);
    setOpenSections({ 1: true, 2: false, 3: true, 4: false, 5: false });
    if (editingComp) {
      setSkuManualOverride(true);
      setForm({
        sku: editingComp.sku || "",
        name: editingComp.name || "",
        category: editingComp.category || "Microcontrollers",
        manufacturer: editingComp.manufacturer || "",
        model_number: editingComp.model_number || "",
        part_number: editingComp.part_number || "",
        description: editingComp.description || "",
        technical_specs: editingComp.technical_specs || "",
        unit: editingComp.unit || "Pieces",
        datasheet_url: editingComp.datasheet_url || "",
        image_url: editingComp.image_url || "",
        total_stock: editingComp.total_stock ?? 0,
        min_stock: editingComp.min_stock ?? 5,
        max_stock: editingComp.max_stock ?? 0,
        reorder_level: editingComp.reorder_level ?? editingComp.min_stock ?? 5,
        unit_cost: editingComp.unit_cost ?? 0,
        stock_condition: editingComp.stock_condition || "New",
        supplier_name: editingComp.supplier_name || "",
        supplier_contact: editingComp.supplier_contact || "",
        purchase_date: editingComp.purchase_date || "",
        po_number: editingComp.po_number || "",
        invoice_number: editingComp.invoice_number || "",
        warranty_period: editingComp.warranty_period || "",
        building: editingComp.building || "",
        department: editingComp.department || "",
        room_number: editingComp.room_number || "",
        cabinet: editingComp.cabinet || "",
        shelf: editingComp.shelf || "",
        storage_position: editingComp.storage_position || "",
        qr_code: editingComp.qr_code || "",
        barcode: editingComp.barcode || "",
      });
    } else {
      setSkuManualOverride(false);
      const initialSku = generateAutoSku("Microcontrollers", "CMP");
      setForm({
        sku: initialSku,
        name: "",
        category: "Microcontrollers",
        manufacturer: "",
        model_number: "",
        part_number: "",
        description: "",
        technical_specs: "",
        unit: "Pieces",
        datasheet_url: "",
        image_url: "",
        total_stock: 1,
        min_stock: 5,
        max_stock: 100,
        reorder_level: 5,
        unit_cost: 0,
        stock_condition: "New",
        supplier_name: "",
        supplier_contact: "",
        purchase_date: new Date().toISOString().slice(0, 10),
        po_number: "",
        invoice_number: "",
        warranty_period: "",
        building: "",
        department: "",
        room_number: "",
        cabinet: "",
        shelf: "",
        storage_position: "",
        qr_code: `EIHUB:COMP:${initialSku}`,
        barcode: initialSku.replace(/[^A-Z0-9-]/gi, ""),
      });
    }
  }, [isOpen, editingComp]);

  // Auto-update SKU when not manually overridden on new component
  useEffect(() => {
    if (!isOpen || editingComp || skuManualOverride) return;
    if (!form.name.trim()) return;
    const catCode = (form.category || "GEN").replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase() || "GEN";
    const nameCode = form.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase() || "CMP";
    const suffix = form.sku.split("-").pop() || Math.random().toString(36).slice(2, 6).toUpperCase();
    const nextSku = `EIH-${catCode}-${nameCode}-${suffix}`;
    setForm((prev) => ({
      ...prev,
      sku: nextSku,
      qr_code: `EIHUB:COMP:${nextSku}`,
      barcode: nextSku.replace(/[^A-Z0-9-]/gi, ""),
    }));
  }, [form.name, form.category, isOpen, editingComp, skuManualOverride]);

  const effectiveQrValue = useMemo(() => {
    const skuPart = (form.sku || "PENDING").trim().toUpperCase();
    return form.qr_code || `EIHUB:COMP:${skuPart}`;
  }, [form.sku, form.qr_code]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    QRCode.toDataURL(effectiveQrValue, { width: 96, margin: 1 })
      .then((url) => {
        if (active) setQrPreviewUrl(url);
      })
      .catch(() => {
        if (active) setQrPreviewUrl("");
      });
    return () => {
      active = false;
    };
  }, [effectiveQrValue, isOpen]);

  const duplicateSku = useMemo(() => {
    const clean = form.sku.trim().toLowerCase();
    if (!clean) return false;
    return existingComponents.some(
      (c) => (c.sku || "").trim().toLowerCase() === clean && c.id !== editingComp?.id,
    );
  }, [form.sku, existingComponents, editingComp]);

  const duplicateName = useMemo(() => {
    const clean = form.name.trim().toLowerCase();
    if (!clean) return false;
    return existingComponents.some(
      (c) => (c.name || "").trim().toLowerCase() === clean && c.id !== editingComp?.id,
    );
  }, [form.name, existingComponents, editingComp]);

  const borrowedStock = editingComp ? Math.max(0, Number(editingComp.borrowed_stock ?? 0)) : 0;
  const calculatedAvailable = Math.max(0, (Number(form.total_stock) || 0) - borrowedStock);
  const isLowStockPreview = calculatedAvailable <= (Number(form.reorder_level) || 0);

  if (!isOpen) return null;

  const toggleSection = (num: number) => {
    setOpenSections((prev) => ({ ...prev, [num]: !prev[num] }));
  };

  const handleFileUpload = async (
    file: File | undefined,
    kind: "image" | "datasheet",
  ) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error("File exceeds 2 MiB upload limit.");
      return;
    }
    const setBusy = kind === "image" ? setUploadingImage : setUploadingDatasheet;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await apiRequest("/api/storage/upload", {
        method: "POST",
        body: fd,
      });
      if (!res?.url) throw new Error("Upload did not return a file URL.");
      setForm((prev) => ({
        ...prev,
        [kind === "image" ? "image_url" : "datasheet_url"]: res.url,
      }));
      toast.success(`${kind === "image" ? "Component image" : "Datasheet PDF"} uploaded.`);
    } catch (err: any) {
      toast.error(err?.message || `Failed to upload ${kind}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    if (!form.name.trim()) {
      setOpenSections((p) => ({ ...p, 1: true }));
      setValidationError("Component Name is required.");
      return;
    }
    if (!form.category.trim()) {
      setOpenSections((p) => ({ ...p, 1: true }));
      setValidationError("Category is required.");
      return;
    }
    if (!form.sku.trim()) {
      setOpenSections((p) => ({ ...p, 1: true }));
      setValidationError("SKU Code is required.");
      return;
    }
    if (duplicateSku) {
      setOpenSections((p) => ({ ...p, 1: true }));
      setValidationError(`Duplicate SKU "${form.sku}" already exists in inventory.`);
      return;
    }
    if (duplicateName) {
      setOpenSections((p) => ({ ...p, 1: true }));
      setValidationError(`Component "${form.name}" already exists in inventory.`);
      return;
    }
    if (form.total_stock < 0 || form.min_stock < 0 || form.max_stock < 0 || form.reorder_level < 0 || form.unit_cost < 0) {
      setOpenSections((p) => ({ ...p, 3: true }));
      setValidationError("Stock levels and unit cost cannot be negative.");
      return;
    }
    if (form.max_stock > 0 && form.min_stock > form.max_stock) {
      setOpenSections((p) => ({ ...p, 3: true }));
      setValidationError("Minimum Stock Level cannot exceed Maximum Stock Level.");
      return;
    }
    if (editingComp && form.total_stock < borrowedStock) {
      setOpenSections((p) => ({ ...p, 3: true }));
      setValidationError(`Total stock cannot be less than currently borrowed units (${borrowedStock}).`);
      return;
    }

    await onSave({
      ...form,
      sku: form.sku.trim().toUpperCase(),
      qr_code: effectiveQrValue,
      barcode: (form.barcode || form.sku).trim().toUpperCase().replace(/[^A-Z0-9-]/g, ""),
    });
  };

  const renderSectionHeader = (
    num: number,
    title: string,
    icon: React.ReactNode,
    badge?: string,
  ) => (
    <button
      type="button"
      onClick={() => toggleSection(num)}
      className="w-full flex items-center justify-between px-4 py-2.5 bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E5E7EB] rounded-xl text-left transition-colors"
    >
      <span className="flex items-center gap-2 text-xs font-bold text-[#0B1F4A]">
        {icon}
        <span>{num}. {title}</span>
        {badge && (
          <span className="ml-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-800 border border-blue-200">
            {badge}
          </span>
        )}
      </span>
      {openSections[num] ? (
        <ChevronDown className="w-4 h-4 text-[#4B5565]" />
      ) : (
        <ChevronRight className="w-4 h-4 text-[#4B5565]" />
      )}
    </button>
  );

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-component-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-[#111827]/50 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-3xl bg-white border border-[#111827]/10 shadow-dialog rounded-2xl flex flex-col max-h-[92vh]">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5E7EB] shrink-0">
          <div>
            <h2 id="add-component-modal-title" className="text-sm font-bold text-[#111827] flex items-center gap-2">
              <Boxes className="w-4 h-4 text-[#0B1F4A]" aria-hidden="true" />
              {editingComp ? "Edit Component" : "Add New Component"}
            </h2>
            <p className="text-[11px] text-[#4B5565] mt-0.5">
              5-section structured inventory entry with automatic SKU, QR/Barcode, and stock ledger tracking.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-xl text-gray-600 hover:bg-gray-100 hover:text-[#111827]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="p-5 space-y-3 overflow-y-auto text-xs flex-1">
            {validationError && (
              <div className="flex items-center gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{validationError}</span>
              </div>
            )}

            {/* Section 1: Basic Information */}
            <div className="space-y-2">
              {renderSectionHeader(1, "Basic Information", <Boxes className="w-3.5 h-3.5" />, form.sku || undefined)}
              {openSections[1] && (
                <div className="p-4 border border-[#E5E7EB] rounded-xl space-y-3 bg-white">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[#111827] font-semibold">SKU Code *</label>
                        <button
                          type="button"
                          onClick={() => {
                            setSkuManualOverride(false);
                            const fresh = generateAutoSku(form.category, form.name);
                            setForm((p) => ({
                              ...p,
                              sku: fresh,
                              qr_code: `EIHUB:COMP:${fresh}`,
                              barcode: fresh.replace(/[^A-Z0-9-]/gi, ""),
                            }));
                          }}
                          className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#0B1F4A] hover:underline"
                        >
                          <RefreshCw className="w-3 h-3" /> Auto-Generate
                        </button>
                      </div>
                      <input
                        type="text"
                        value={form.sku}
                        onChange={(e) => {
                          setSkuManualOverride(true);
                          const v = e.target.value.toUpperCase();
                          setForm({
                            ...form,
                            sku: v,
                            qr_code: `EIHUB:COMP:${v}`,
                            barcode: v.replace(/[^A-Z0-9-]/gi, ""),
                          });
                        }}
                        placeholder="EIH-MIC-ESP-4A2F"
                        className={`w-full px-3 py-2 rounded-xl glass-input font-mono text-[#111827] ${duplicateSku ? "border-red-500 ring-1 ring-red-400" : ""}`}
                        required
                      />
                      {duplicateSku && (
                        <p className="text-[10px] text-red-600 font-semibold mt-1">
                          Duplicate SKU already exists in inventory.
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Category *</label>
                      <CategoryDropdown
                        value={form.category}
                        onChange={(nextCategory) => setForm({ ...form, category: nextCategory })}
                        fallbackCategories={Array.from(
                          new Set(existingComponents.map((c) => c.category).filter(Boolean)),
                        )}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Component Name *</label>
                      <input
                        type="text"
                        value={form.name}
                        onChange={(e) => setForm({ ...form, name: e.target.value })}
                        placeholder="E.g. ESP32-WROOM-32 DevKit"
                        className={`w-full px-3 py-2 rounded-xl glass-input text-[#111827] ${duplicateName ? "border-red-500 ring-1 ring-red-400" : ""}`}
                        required
                      />
                      {duplicateName && (
                        <p className="text-[10px] text-red-600 font-semibold mt-1">
                          A component with this name already exists.
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Manufacturer / Brand</label>
                      <input
                        type="text"
                        value={form.manufacturer}
                        onChange={(e) => setForm({ ...form, manufacturer: e.target.value })}
                        placeholder="E.g. Espressif Systems"
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Model Number</label>
                      <input
                        type="text"
                        value={form.model_number}
                        onChange={(e) => setForm({ ...form, model_number: e.target.value })}
                        placeholder="E.g. ESP32-DEVKITC-32E"
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Part Number</label>
                      <input
                        type="text"
                        value={form.part_number}
                        onChange={(e) => setForm({ ...form, part_number: e.target.value })}
                        placeholder="E.g. MPN-ESP32-38P"
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Component Description</label>
                    <textarea
                      rows={2}
                      value={form.description}
                      onChange={(e) => setForm({ ...form, description: e.target.value })}
                      placeholder="Brief overview of component purpose and usage..."
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>

                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Component Image URL</label>
                    <div className="flex items-center gap-2.5">
                      <input
                        type="text"
                        value={form.image_url}
                        onChange={(e) => setForm({ ...form, image_url: e.target.value })}
                        placeholder="https://... or upload PNG/JPG/WEBP"
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      />
                      <label className="shrink-0 inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-[#111827] font-semibold cursor-pointer">
                        <UploadCloud className="w-3.5 h-3.5" />
                        <span>{uploadingImage ? "..." : "Upload"}</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          disabled={uploadingImage}
                          onChange={(e) => handleFileUpload(e.target.files?.[0], "image")}
                        />
                      </label>
                      {form.image_url && (
                        <button
                          type="button"
                          onClick={() => setForm({ ...form, image_url: "" })}
                          className="shrink-0 px-2.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold"
                          title="Remove Image"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {form.image_url ? (
                        <img
                          src={form.image_url}
                          alt="Component preview"
                          className="w-10 h-10 rounded-lg object-cover border border-gray-200 shrink-0 bg-gray-50"
                          onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-lg border border-dashed border-gray-300 flex items-center justify-center text-[#4B5565] shrink-0">
                          <ImageIcon className="w-4 h-4" />
                        </div>
                      )}
                    </div>
                    {form.image_url.trim() &&
                      !form.image_url.trim().startsWith("/api/storage/files/") &&
                      !(() => {
                        try {
                          const u = new URL(form.image_url.trim());
                          return (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
                        } catch {
                          return false;
                        }
                      })() && (
                        <p className="text-[10px] text-red-600 font-semibold mt-1">
                          Enter a valid HTTP or HTTPS image URL.
                        </p>
                      )}
                  </div>
                </div>
              )}
            </div>

            {/* Section 2: Technical Specifications */}
            <div className="space-y-2">
              {renderSectionHeader(2, "Technical Specifications", <Cpu className="w-3.5 h-3.5" />, form.unit)}
              {openSections[2] && (
                <div className="p-4 border border-[#E5E7EB] rounded-xl space-y-3 bg-white">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Unit of Measurement</label>
                      <select
                        value={form.unit}
                        onChange={(e) => setForm({ ...form, unit: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      >
                        {dynamicUnits.length > 0 ? (
                          <>
                            {!dynamicUnits.some((u) => u.symbol.toLowerCase() === String(form.unit || "").toLowerCase()) && form.unit && (
                              <option value={form.unit}>{form.unit}</option>
                            )}
                            {dynamicUnits.map((u) => (
                              <option key={u.symbol} value={u.symbol}>
                                {u.name} ({u.symbol})
                              </option>
                            ))}
                          </>
                        ) : (
                          UNIT_OPTIONS.map((u) => (
                            <option key={u} value={u}>{u}</option>
                          ))
                        )}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Datasheet / PDF Upload</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={form.datasheet_url}
                          onChange={(e) => setForm({ ...form, datasheet_url: e.target.value })}
                          placeholder="https://... or upload PDF"
                          className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                        />
                        <label className="shrink-0 inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-[#111827] font-semibold cursor-pointer">
                          <FileText className="w-3.5 h-3.5" />
                          <span>{uploadingDatasheet ? "..." : "PDF"}</span>
                          <input
                            type="file"
                            accept="application/pdf"
                            className="hidden"
                            disabled={uploadingDatasheet}
                            onChange={(e) => handleFileUpload(e.target.files?.[0], "datasheet")}
                          />
                        </label>
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Technical Specifications</label>
                    <textarea
                      rows={2}
                      value={form.technical_specs}
                      onChange={(e) => setForm({ ...form, technical_specs: e.target.value })}
                      placeholder="Operating voltage: 3.3V–5V, Clock: 240MHz, Flash: 4MB, Interfaces: UART/SPI/I2C..."
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>

                </div>
              )}
            </div>

            {/* Section 3: Stock & Pricing */}
            <div className="space-y-2">
              {renderSectionHeader(
                3,
                "Stock & Pricing",
                <PackageCheck className="w-3.5 h-3.5" />,
                isLowStockPreview ? "Low Stock Alert" : `Avail: ${calculatedAvailable}`,
              )}
              {openSections[3] && (
                <div className="p-4 border border-[#E5E7EB] rounded-xl space-y-3 bg-white">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">
                        {editingComp ? "Total Stock" : "Initial Stock Quantity *"}
                      </label>
                      <input
                        type="number"
                        min={borrowedStock}
                        value={form.total_stock}
                        onChange={(e) => setForm({ ...form, total_stock: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Minimum Stock Level</label>
                      <input
                        type="number"
                        min={0}
                        value={form.min_stock}
                        onChange={(e) => setForm({ ...form, min_stock: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Maximum Stock Level</label>
                      <input
                        type="number"
                        min={0}
                        value={form.max_stock}
                        onChange={(e) => setForm({ ...form, max_stock: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Reorder Level</label>
                      <input
                        type="number"
                        min={0}
                        value={form.reorder_level}
                        onChange={(e) => setForm({ ...form, reorder_level: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Unit Cost (₹ INR)</label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={form.unit_cost}
                        onChange={(e) => setForm({ ...form, unit_cost: Math.max(0, parseFloat(e.target.value) || 0) })}
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#111827] font-semibold mb-1">Stock Condition</label>
                      <select
                        value={form.stock_condition}
                        onChange={(e) => setForm({ ...form, stock_condition: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      >
                        {CONDITION_OPTIONS.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB]">
                    <span className="text-[11px] text-gray-700">
                      Auto-Calculated Available Stock:{" "}
                      <strong className="text-[#0B1F4A]">{calculatedAvailable} {form.unit}</strong>
                      {borrowedStock > 0 && ` (${borrowedStock} borrowed)`}
                    </span>
                    {isLowStockPreview ? (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                        Low-Stock Alert Active (≤ {form.reorder_level})
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        Healthy Stock Level
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Section 4: Purchase & Supplier Details */}
            <div className="space-y-2">
              {renderSectionHeader(4, "Purchase & Supplier Details", <ShoppingBag className="w-3.5 h-3.5" />, form.supplier_name || undefined)}
              {openSections[4] && (
                <div className="p-4 border border-[#E5E7EB] rounded-xl grid grid-cols-1 sm:grid-cols-2 gap-3 bg-white">
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Supplier Name</label>
                    <input
                      type="text"
                      value={form.supplier_name}
                      onChange={(e) => setForm({ ...form, supplier_name: e.target.value })}
                      placeholder="E.g. Robocraze / Majestronicz"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Supplier Contact</label>
                    <input
                      type="text"
                      value={form.supplier_contact}
                      onChange={(e) => setForm({ ...form, supplier_contact: e.target.value })}
                      placeholder="Phone or email"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Purchase Date</label>
                    <input
                      type="date"
                      value={form.purchase_date}
                      onChange={(e) => setForm({ ...form, purchase_date: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Purchase Order Number</label>
                    <input
                      type="text"
                      value={form.po_number}
                      onChange={(e) => setForm({ ...form, po_number: e.target.value })}
                      placeholder="PO-2026-..."
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Invoice Number</label>
                    <input
                      type="text"
                      value={form.invoice_number}
                      onChange={(e) => setForm({ ...form, invoice_number: e.target.value })}
                      placeholder="INV-..."
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Warranty Period</label>
                    <input
                      type="text"
                      value={form.warranty_period}
                      onChange={(e) => setForm({ ...form, warranty_period: e.target.value })}
                      placeholder="E.g. 12 Months"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Section 5: Storage Details */}
            <div className="space-y-2">
              {renderSectionHeader(5, "Storage Details", <MapPin className="w-3.5 h-3.5" />, form.cabinet || form.room_number || undefined)}
              {openSections[5] && (
                <div className="p-4 border border-[#E5E7EB] rounded-xl grid grid-cols-1 sm:grid-cols-3 gap-3 bg-white">
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Building / Block</label>
                    <input
                      type="text"
                      value={form.building}
                      onChange={(e) => setForm({ ...form, building: e.target.value })}
                      placeholder="SOI Block"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Department</label>
                    <input
                      type="text"
                      value={form.department}
                      onChange={(e) => setForm({ ...form, department: e.target.value })}
                      placeholder="School of Innovation"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Room Number</label>
                    <input
                      type="text"
                      value={form.room_number}
                      onChange={(e) => setForm({ ...form, room_number: e.target.value })}
                      placeholder="Lab 102"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Cabinet Rack</label>
                    <input
                      type="text"
                      value={form.cabinet}
                      onChange={(e) => setForm({ ...form, cabinet: e.target.value })}
                      placeholder="Rack A"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Shelf / Box</label>
                    <input
                      type="text"
                      value={form.shelf}
                      onChange={(e) => setForm({ ...form, shelf: e.target.value })}
                      placeholder="Shelf 2 / Box 4"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Storage Position</label>
                    <input
                      type="text"
                      value={form.storage_position}
                      onChange={(e) => setForm({ ...form, storage_position: e.target.value })}
                      placeholder="Bin B-12"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Automatic QR Code & Barcode Strip */}
            <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                {qrPreviewUrl ? (
                  <img src={qrPreviewUrl} alt="Component QR" className="w-12 h-12 rounded-lg border border-gray-200 bg-white p-0.5" />
                ) : (
                  <div className="w-12 h-12 rounded-lg border border-gray-200 bg-white flex items-center justify-center">
                    <QrCode className="w-5 h-5 text-[#4B5565]" />
                  </div>
                )}
                <div>
                  <p className="text-[11px] font-bold text-[#0B1F4A]">Auto-Generated QR & Barcode</p>
                  <p className="text-[10px] font-mono text-gray-600">{effectiveQrValue}</p>
                  <p className="text-[10px] font-mono text-[#4B5565]">Barcode: {form.barcode || form.sku || "PENDING"}</p>
                </div>
              </div>
              {editingComp && (
                <div className="text-[10px] text-[#4B5565] text-right">
                  <div>Created by: {editingComp.created_by || "System"} ({editingComp.created_at?.slice(0, 10) || "-"})</div>
                  <div>Updated by: {editingComp.updated_by || "System"} ({editingComp.updated_at?.slice(0, 10) || "-"})</div>
                </div>
              )}
            </div>
          </div>

          {/* Modal Footer */}
          <div className="flex items-center justify-end gap-3 px-5 py-3.5 border-t border-[#E5E7EB] bg-white rounded-b-2xl shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-700 hover:bg-gray-100 hover:text-[#111827]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving || duplicateSku || duplicateName}
              className="px-5 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-bold disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSaving ? "Saving..." : editingComp ? "Save Changes" : "Save Component"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
