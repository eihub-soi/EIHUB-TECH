import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Building2,
  Calendar,
  Check,
  Edit3,
  Eye,
  GraduationCap,
  Plus,
  Search,
  ToggleLeft,
  ToggleRight,
  Trash2,
  X,
  AlertCircle,
} from "lucide-react";
import { apiRequest } from "../../utils/api";
import { mockEngine } from "../../services/mockEngine";
import { invalidateAdminProfilesCache } from "../../services/adminProfilesCache";
import { ConfirmDialog } from "./ConfirmDialog";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import { useRealtimeSubscription } from "../../hooks/useRealtimeSubscription";

export interface DepartmentRecord {
  id: string;
  name: string;
  normalized_name?: string;
  is_active: boolean;
  student_count: number;
  active_student_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface AcademicYearRecord {
  id: string;
  name: string;
  normalized_name?: string;
  display_order: number;
  is_active: boolean;
  student_count: number;
  active_student_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface BatchRecord {
  id: string;
  start_year: number;
  end_year: number;
  name: string;
  normalized_name?: string;
  department_id?: string | null;
  department_name?: string | null;
  is_active: boolean;
  student_count: number;
  active_student_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface AcademicSettingsPanelsProps {
  activeSection?: "departments" | "years" | "batches";
}

export const AcademicSettingsPanels: React.FC<AcademicSettingsPanelsProps> = ({ activeSection }) => {
  const [departments, setDepartments] = useState<DepartmentRecord[]>([]);
  const [years, setYears] = useState<AcademicYearRecord[]>([]);
  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [deptSearch, setDeptSearch] = useState("");
  const [yearSearch, setYearSearch] = useState("");
  const [batchSearch, setBatchSearch] = useState("");
  const [batchStatusFilter, setBatchStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Add / Edit Department
  const [newDeptName, setNewDeptName] = useState("");
  const [addingDept, setAddingDept] = useState(false);
  const [editingDeptId, setEditingDeptId] = useState<string | null>(null);
  const [editingDeptName, setEditingDeptName] = useState("");
  const [savingDeptId, setSavingDeptId] = useState<string | null>(null);

  // Add / Edit Academic Year
  const [newYearName, setNewYearName] = useState("");
  const [addingYear, setAddingYear] = useState(false);
  const [editingYearId, setEditingYearId] = useState<string | null>(null);
  const [editingYearName, setEditingYearName] = useState("");
  const [savingYearId, setSavingYearId] = useState<string | null>(null);

  // Add / Edit Batch
  const [newBatchStartYear, setNewBatchStartYear] = useState("");
  const [newBatchEndYear, setNewBatchEndYear] = useState("");
  const [newBatchDeptId, setNewBatchDeptId] = useState("");
  const [newBatchActive, setNewBatchActive] = useState(true);
  const [addingBatch, setAddingBatch] = useState(false);
  const [editingBatchId, setEditingBatchId] = useState<string | null>(null);
  const [editingBatchStartYear, setEditingBatchStartYear] = useState("");
  const [editingBatchEndYear, setEditingBatchEndYear] = useState("");
  const [editingBatchDeptId, setEditingBatchDeptId] = useState("");
  const [savingBatchId, setSavingBatchId] = useState<string | null>(null);

  // Deactivate Confirmation
  const [confirmToggle, setConfirmToggle] = useState<{
    kind: "department" | "year" | "batch";
    id: string;
    name: string;
    nextActive: boolean;
    departmentName?: string;
    academicYear?: string;
    affectedStudents?: number;
  } | null>(null);

  // Delete Confirmation
  const [confirmDelete, setConfirmDelete] = useState<{
    kind: "department" | "year" | "batch";
    id: string;
    name: string;
  } | null>(null);

  // Batch View Details (Eye icon)
  const [viewBatchDetails, setViewBatchDetails] = useState<{
    batch: BatchRecord;
    department_distribution: Array<{ department_name: string; total_students: number }>;
    total_students: number;
    loading: boolean;
  } | null>(null);

  const batchDialogRef = useRef<HTMLDivElement>(null);
  const batchDetailsReqIdRef = useRef(0);
  const closeBatchDetails = useCallback(() => {
    batchDetailsReqIdRef.current += 1;
    setViewBatchDetails(null);
  }, []);
  useEscapeKey(closeBatchDetails, !!viewBatchDetails);
  useDialogFocusTrap(!!viewBatchDetails, batchDialogRef);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      const [deptRes, yearRes, batchRes] = await Promise.all([
        apiRequest("/api/departments"),
        apiRequest("/api/academic-years"),
        apiRequest("/api/batches").catch(() => []),
      ]);
      setDepartments(Array.isArray(deptRes) ? deptRes : []);
      setYears(Array.isArray(yearRes) ? yearRes : []);
      setBatches(Array.isArray(batchRes) ? batchRes : []);
    } catch (err: any) {
      if (!silent) {
        setLoadError(err?.message || "Failed to load departments and academic years");
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useRealtimeSubscription(["academic"], () => {
    void loadAll(true);
  });

  const handleAddDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newDeptName.trim();
    if (trimmed.length < 2) {
      toast.error("Department name must be at least 2 characters.");
      return;
    }
    setAddingDept(true);
    try {
      const created = await apiRequest("/api/departments", {
        method: "POST",
        body: JSON.stringify({ name: trimmed }),
      });
      setDepartments((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
      setNewDeptName("");
      toast.success(`Added department "${created.name}".`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to add department");
    } finally {
      setAddingDept(false);
    }
  };

  const handleSaveDepartmentRename = async (deptId: string) => {
    const trimmed = editingDeptName.trim();
    if (trimmed.length < 2) {
      toast.error("Department name must be at least 2 characters.");
      return;
    }
    setSavingDeptId(deptId);
    try {
      const updated = await apiRequest(`/api/departments/${deptId}`, {
        method: "PUT",
        body: JSON.stringify({ name: trimmed }),
      });
      setDepartments((prev) =>
        prev
          .map((d) => (d.id === deptId ? { ...d, name: updated.name, updated_at: updated.updated_at } : d))
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
      setEditingDeptId(null);
      invalidateAdminProfilesCache();
      void mockEngine.syncWithD1(true);
      toast.success(`Updated department to "${updated.name}".`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update department");
    } finally {
      setSavingDeptId(null);
    }
  };

  const handleAddYear = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newYearName.trim();
    if (trimmed.length < 2) {
      toast.error("Academic year name must be at least 2 characters.");
      return;
    }
    setAddingYear(true);
    try {
      const created = await apiRequest("/api/academic-years", {
        method: "POST",
        body: JSON.stringify({ name: trimmed }),
      });
      setYears((prev) => [...prev, created].sort((a, b) => a.display_order - b.display_order));
      setNewYearName("");
      toast.success(`Added academic year "${created.name}".`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to add academic year");
    } finally {
      setAddingYear(false);
    }
  };

  const handleSaveYearRename = async (yearId: string) => {
    const trimmed = editingYearName.trim();
    if (trimmed.length < 2) {
      toast.error("Academic year name must be at least 2 characters.");
      return;
    }
    setSavingYearId(yearId);
    try {
      const updated = await apiRequest(`/api/academic-years/${yearId}`, {
        method: "PUT",
        body: JSON.stringify({ name: trimmed }),
      });
      setYears((prev) =>
        prev.map((y) => (y.id === yearId ? { ...y, name: updated.name, updated_at: updated.updated_at } : y)),
      );
      setEditingYearId(null);
      invalidateAdminProfilesCache();
      void mockEngine.syncWithD1(true);
      toast.success(`Updated academic year to "${updated.name}".`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update academic year");
    } finally {
      setSavingYearId(null);
    }
  };

  const validateBatchYears = (startRaw: string, endRaw: string) => {
    const startYear = Number(startRaw);
    const endYear = Number(endRaw);
    if (!Number.isInteger(startYear) || !Number.isInteger(endYear) || startYear < 1990 || endYear > 2100) {
      return { valid: false as const, error: "Enter valid 4-digit years between 1990 and 2100." };
    }
    if (endYear <= startYear || endYear - startYear > 10) {
      return { valid: false as const, error: "Ending year must be after starting year (max 10-year span)." };
    }
    return { valid: true as const, startYear, endYear };
  };

  const generatedBatchName =
    newBatchStartYear.trim().length === 4 && newBatchEndYear.trim().length === 4
      ? `${newBatchStartYear.trim()}–${newBatchEndYear.trim()}`
      : "";

  const handleAddBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateBatchYears(newBatchStartYear, newBatchEndYear);
    if (!check.valid) {
      toast.error(check.error);
      return;
    }
    setAddingBatch(true);
    try {
      const created = await apiRequest("/api/batches", {
        method: "POST",
        body: JSON.stringify({
          start_year: check.startYear,
          end_year: check.endYear,
          department_id: newBatchDeptId || null,
          is_active: newBatchActive,
        }),
      });
      setBatches((prev) =>
        [...prev, created].sort((a, b) => b.start_year - a.start_year || b.end_year - a.end_year),
      );
      setNewBatchStartYear("");
      setNewBatchEndYear("");
      setNewBatchDeptId("");
      setNewBatchActive(true);
      toast.success(`Added batch "${created.name}".`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to add batch");
    } finally {
      setAddingBatch(false);
    }
  };

  const handleSaveBatchEdit = async (batchId: string) => {
    const check = validateBatchYears(editingBatchStartYear, editingBatchEndYear);
    if (!check.valid) {
      toast.error(check.error);
      return;
    }
    setSavingBatchId(batchId);
    try {
      const updated = await apiRequest(`/api/batches/${batchId}`, {
        method: "PUT",
        body: JSON.stringify({
          start_year: check.startYear,
          end_year: check.endYear,
          department_id: editingBatchDeptId || null,
        }),
      });
      setBatches((prev) =>
        prev
          .map((b) =>
            b.id === batchId
              ? {
                  ...b,
                  start_year: updated.start_year,
                  end_year: updated.end_year,
                  name: updated.name,
                  department_id: updated.department_id,
                  department_name: updated.department_name,
                  updated_at: updated.updated_at,
                }
              : b,
          )
          .sort((a, b) => b.start_year - a.start_year || b.end_year - a.end_year),
      );
      setEditingBatchId(null);
      invalidateAdminProfilesCache();
      void mockEngine.syncWithD1(true);
      toast.success(`Updated batch to "${updated.name}".`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update batch");
    } finally {
      setSavingBatchId(null);
    }
  };

  const handleOpenBatchDetails = async (batch: BatchRecord) => {
    const reqId = ++batchDetailsReqIdRef.current;
    setViewBatchDetails({
      batch,
      department_distribution: [],
      total_students: 0,
      loading: true,
    });
    try {
      const res = await apiRequest(`/api/batches/${batch.id}/details`);
      if (batchDetailsReqIdRef.current !== reqId) return;
      setViewBatchDetails({
        batch: res?.batch || batch,
        department_distribution: Array.isArray(res?.department_distribution)
          ? res.department_distribution
          : [],
        total_students: Number(res?.total_students ?? 0),
        loading: false,
      });
    } catch (err: any) {
      if (batchDetailsReqIdRef.current !== reqId) return;
      toast.error(err?.message || "Failed to load batch details");
      setViewBatchDetails(null);
    }
  };

  const executeDelete = async (kind: "department" | "year" | "batch", id: string) => {
    try {
      const endpoint =
        kind === "department"
          ? `/api/departments/${id}`
          : kind === "year"
            ? `/api/academic-years/${id}`
            : `/api/batches/${id}`;
      await apiRequest(endpoint, { method: "DELETE" });
      if (kind === "department") {
        setDepartments((prev) => prev.filter((d) => d.id !== id));
      } else if (kind === "year") {
        setYears((prev) => prev.filter((y) => y.id !== id));
      } else {
        setBatches((prev) => prev.filter((b) => b.id !== id));
      }
      invalidateAdminProfilesCache();
      void mockEngine.syncWithD1(true);
      toast.success(
        kind === "department"
          ? "Department deleted."
          : kind === "year"
            ? "Academic year deleted."
            : "Batch deleted.",
      );
    } catch (err: any) {
      toast.error(err?.message || `Failed to delete ${kind}`);
    }
  };

  const executeToggleStatus = async (kind: "department" | "year" | "batch", id: string, nextActive: boolean) => {
    if (kind === "department") {
      setSavingDeptId(id);
      try {
        await apiRequest(`/api/departments/${id}`, {
          method: "PUT",
          body: JSON.stringify({ is_active: nextActive }),
        });
        setDepartments((prev) => prev.map((d) => (d.id === id ? { ...d, is_active: nextActive } : d)));
        invalidateAdminProfilesCache();
        void mockEngine.syncWithD1(true);
        toast.success(nextActive ? "Department activated." : "Department deactivated.");
      } catch (err: any) {
        toast.error(err?.message || "Failed to update department status");
      } finally {
        setSavingDeptId(null);
      }
    } else if (kind === "year") {
      setSavingYearId(id);
      try {
        await apiRequest(`/api/academic-years/${id}`, {
          method: "PUT",
          body: JSON.stringify({ is_active: nextActive }),
        });
        setYears((prev) => prev.map((y) => (y.id === id ? { ...y, is_active: nextActive } : y)));
        invalidateAdminProfilesCache();
        void mockEngine.syncWithD1(true);
        toast.success(nextActive ? "Academic year activated." : "Academic year deactivated.");
      } catch (err: any) {
        toast.error(err?.message || "Failed to update academic year status");
      } finally {
        setSavingYearId(null);
      }
    } else {
      setSavingBatchId(id);
      try {
        if (!nextActive) {
          const res = await apiRequest(`/api/batches/${id}/deactivate`, {
            method: "POST",
          });
          const suspendedCount = Number(res?.suspended_students_count ?? 0);
          setBatches((prev) =>
            prev.map((b) =>
              b.id === id ? { ...b, is_active: false, active_student_count: 0 } : b,
            ),
          );
          invalidateAdminProfilesCache();
          void mockEngine.syncWithD1(true);
          toast.success(
            suspendedCount > 0
              ? `Batch deactivated. ${suspendedCount} student account${suspendedCount === 1 ? "" : "s"} suspended.`
              : "Batch deactivated.",
          );
        } else {
          const res = await apiRequest(`/api/batches/${id}/activate`, {
            method: "POST",
          });
          const reactivatedCount = Number(res?.reactivated_students_count ?? 0);
          setBatches((prev) =>
            prev.map((b) =>
              b.id === id
                ? {
                    ...b,
                    is_active: true,
                    active_student_count:
                      res?.active_student_count !== undefined
                        ? Number(res.active_student_count)
                        : b.active_student_count,
                  }
                : b,
            ),
          );
          invalidateAdminProfilesCache();
          void mockEngine.syncWithD1(true);
          toast.success(
            reactivatedCount > 0
              ? `Batch activated. ${reactivatedCount} student account${reactivatedCount === 1 ? "" : "s"} automatically reactivated.`
              : "Batch activated.",
          );
        }
      } catch (err: any) {
        toast.error(err?.message || "Failed to update batch status");
      } finally {
        setSavingBatchId(null);
      }
    }
  };

  const filteredDepts = departments.filter((d) =>
    d.name.toLowerCase().includes(deptSearch.trim().toLowerCase()),
  );
  const filteredYears = years.filter((y) =>
    y.name.toLowerCase().includes(yearSearch.trim().toLowerCase()),
  );

  return (
    <div className="space-y-6">
      {loadError && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-[#DC2626] flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" /> {loadError}
          </span>
          <button type="button" onClick={() => void loadAll()} className="font-semibold underline">
            Retry
          </button>
        </div>
      )}

      {/* 1. Department Management */}
      {(!activeSection || activeSection === "departments") && (
      <div className="p-5 sm:p-6 rounded-2xl bg-white border border-[#E5E7EB] shadow-card space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#0B1F4A] flex items-center gap-2">
              <Building2 className="w-4 h-4 text-[#0B1F4A]" /> Department Management
            </h3>
            <p className="text-xs text-gray-600 mt-0.5">
              Manage active departments shown in Student Registration and User Management
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-[#4B5565] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={deptSearch}
              onChange={(e) => setDeptSearch(e.target.value)}
              placeholder="Search departments..."
              className="w-full pl-8 pr-8 py-1.5 rounded-lg border border-[#D1D5DB] text-xs text-[#111827] focus:outline-none focus:border-[#0B1F4A]"
            />
            {deptSearch && (
              <button
                type="button"
                onClick={() => setDeptSearch("")}
                aria-label="Clear department search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#4B5565] hover:text-gray-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <form onSubmit={handleAddDepartment} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={newDeptName}
            onChange={(e) => setNewDeptName(e.target.value)}
            placeholder="e.g. Biomedical Engineering (BME)"
            className="flex-1 px-3 py-2 rounded-lg border border-[#D1D5DB] text-xs text-[#111827] focus:outline-none focus:border-[#0B1F4A]"
          />
          <button
            type="submit"
            disabled={addingDept}
            className="px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" /> {addingDept ? "Adding..." : "Add Department"}
          </button>
        </form>

        <div className="rounded-xl border border-[#E5E7EB] overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#F6F7F9] text-gray-700 font-semibold border-b border-[#E5E7EB]">
              <tr>
                <th className="py-2.5 px-4">Department Name</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {loading ? (
                <tr>
                  <td colSpan={3} className="py-6 text-center text-[#4B5565]">
                    Loading departments...
                  </td>
                </tr>
              ) : filteredDepts.length === 0 ? (
                <tr>
                  <td colSpan={3} className="py-6 text-center text-[#4B5565]">
                    No departments match your search.
                  </td>
                </tr>
              ) : (
                filteredDepts.map((dept) => (
                  <tr key={dept.id} className="hover:bg-[#F9FAFB]">
                    <td className="py-2.5 px-4 font-medium text-[#111827]">
                      {editingDeptId === dept.id ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={editingDeptName}
                            onChange={(e) => setEditingDeptName(e.target.value)}
                            className="flex-1 px-2.5 py-1 rounded border border-[#0B1F4A] text-xs"
                          />
                          <button
                            type="button"
                            disabled={savingDeptId === dept.id}
                            onClick={() => void handleSaveDepartmentRename(dept.id)}
                            className="p-1.5 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                            title="Save"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingDeptId(null)}
                            className="p-1.5 rounded bg-gray-200 text-gray-700 hover:bg-gray-300"
                            title="Cancel"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        dept.name
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          dept.is_active
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-gray-100 text-gray-600"
                        }`}
                      >
                        {dept.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingDeptId(dept.id);
                          setEditingDeptName(dept.name);
                        }}
                        className="px-2.5 py-1 rounded border border-[#D1D5DB] text-gray-700 hover:bg-gray-100 inline-flex items-center gap-1"
                      >
                        <Edit3 className="w-3 h-3" /> Edit
                      </button>
                      <button
                        type="button"
                        disabled={savingDeptId === dept.id}
                        onClick={() => {
                          if (dept.is_active) {
                            setConfirmToggle({
                              kind: "department",
                              id: dept.id,
                              name: dept.name,
                              nextActive: false,
                            });
                          } else {
                            void executeToggleStatus("department", dept.id, true);
                          }
                        }}
                        className={`px-2.5 py-1 rounded border inline-flex items-center gap-1 font-medium ${
                          dept.is_active
                            ? "border-amber-300 text-amber-800 hover:bg-amber-50"
                            : "border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                        }`}
                      >
                        {dept.is_active ? (
                          <>
                            <ToggleRight className="w-3.5 h-3.5" /> Deactivate
                          </>
                        ) : (
                          <>
                            <ToggleLeft className="w-3.5 h-3.5" /> Activate
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={savingDeptId === dept.id}
                        onClick={() => setConfirmDelete({ kind: "department", id: dept.id, name: dept.name })}
                        className="px-2.5 py-1 rounded border border-red-200 text-[#DC2626] hover:bg-red-50 inline-flex items-center gap-1 font-medium"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* 2. Academic Year Management */}
      {(!activeSection || activeSection === "years") && (
      <div className="p-5 sm:p-6 rounded-2xl bg-white border border-[#E5E7EB] shadow-card space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#0B1F4A] flex items-center gap-2">
              <Calendar className="w-4 h-4 text-[#0B1F4A]" /> Academic Year Management
            </h3>
            <p className="text-xs text-gray-600 mt-0.5">
              Configure study years available during Student Registration
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-[#4B5565] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={yearSearch}
              onChange={(e) => setYearSearch(e.target.value)}
              placeholder="Search academic years..."
              className="w-full pl-8 pr-8 py-1.5 rounded-lg border border-[#D1D5DB] text-xs text-[#111827] focus:outline-none focus:border-[#0B1F4A]"
            />
            {yearSearch && (
              <button
                type="button"
                onClick={() => setYearSearch("")}
                aria-label="Clear academic year search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#4B5565] hover:text-gray-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <form onSubmit={handleAddYear} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={newYearName}
            onChange={(e) => setNewYearName(e.target.value)}
            placeholder="e.g. 5th Year"
            className="flex-1 px-3 py-2 rounded-lg border border-[#D1D5DB] text-xs text-[#111827] focus:outline-none focus:border-[#0B1F4A]"
          />
          <button
            type="submit"
            disabled={addingYear}
            className="px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" /> {addingYear ? "Adding..." : "Add Academic Year"}
          </button>
        </form>

        <div className="rounded-xl border border-[#E5E7EB] overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#F6F7F9] text-gray-700 font-semibold border-b border-[#E5E7EB]">
              <tr>
                <th className="py-2.5 px-4">Academic Year</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {loading ? (
                <tr>
                  <td colSpan={3} className="py-6 text-center text-[#4B5565]">
                    Loading academic years...
                  </td>
                </tr>
              ) : filteredYears.length === 0 ? (
                <tr>
                  <td colSpan={3} className="py-6 text-center text-[#4B5565]">
                    {yearSearch.trim()
                      ? "No academic years found."
                      : "No academic years configured."}
                  </td>
                </tr>
              ) : (
                filteredYears.map((yr) => (
                  <tr key={yr.id} className="hover:bg-[#F9FAFB]">
                    <td className="py-2.5 px-4 font-medium text-[#111827]">
                      {editingYearId === yr.id ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={editingYearName}
                            onChange={(e) => setEditingYearName(e.target.value)}
                            className="flex-1 px-2.5 py-1 rounded border border-[#0B1F4A] text-xs"
                          />
                          <button
                            type="button"
                            disabled={savingYearId === yr.id}
                            onClick={() => void handleSaveYearRename(yr.id)}
                            className="p-1.5 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                            title="Save"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingYearId(null)}
                            className="p-1.5 rounded bg-gray-200 text-gray-700 hover:bg-gray-300"
                            title="Cancel"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        yr.name
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          yr.is_active
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-gray-100 text-gray-600"
                        }`}
                      >
                        {yr.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingYearId(yr.id);
                          setEditingYearName(yr.name);
                        }}
                        className="px-2.5 py-1 rounded border border-[#D1D5DB] text-gray-700 hover:bg-gray-100 inline-flex items-center gap-1"
                      >
                        <Edit3 className="w-3 h-3" /> Edit
                      </button>
                      <button
                        type="button"
                        disabled={savingYearId === yr.id}
                        onClick={() => {
                          if (yr.is_active) {
                            setConfirmToggle({
                              kind: "year",
                              id: yr.id,
                              name: yr.name,
                              nextActive: false,
                            });
                          } else {
                            void executeToggleStatus("year", yr.id, true);
                          }
                        }}
                        className={`px-2.5 py-1 rounded border inline-flex items-center gap-1 font-medium ${
                          yr.is_active
                            ? "border-amber-300 text-amber-800 hover:bg-amber-50"
                            : "border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                        }`}
                      >
                        {yr.is_active ? (
                          <>
                            <ToggleRight className="w-3.5 h-3.5" /> Deactivate
                          </>
                        ) : (
                          <>
                            <ToggleLeft className="w-3.5 h-3.5" /> Activate
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={savingYearId === yr.id}
                        onClick={() => setConfirmDelete({ kind: "year", id: yr.id, name: yr.name })}
                        className="px-2.5 py-1 rounded border border-red-200 text-[#DC2626] hover:bg-red-50 inline-flex items-center gap-1 font-medium"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* Batch Management */}
      {(!activeSection || activeSection === "batches") && (
      <div className="p-5 sm:p-6 rounded-2xl bg-white border border-[#E5E7EB] shadow-card space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E5E7EB] pb-3">
          <div>
            <h2 className="text-sm font-bold text-[#0B1F4A] flex items-center gap-2">
              <GraduationCap className="w-4 h-4 text-[#0B1F4A]" /> Batch Management
            </h2>
            <p className="text-xs text-gray-600 mt-0.5">
              Create and manage admission batches (e.g. 2024–2028) connected to departments and student accounts.
            </p>
          </div>
        </div>

        <form onSubmit={handleAddBatch} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
          <div>
            <label className="block text-[10px] font-semibold text-gray-700 mb-1">Starting Year</label>
            <input
              type="number"
              min={1990}
              max={2100}
              value={newBatchStartYear}
              onChange={(e) => setNewBatchStartYear(e.target.value)}
              placeholder="e.g. 2024"
              className="w-full px-3 py-2 rounded-xl glass-input text-xs text-[#111827] font-mono"
              required
            />
          </div>
          <div>
            <label className="block text-[10px] font-semibold text-gray-700 mb-1">Ending Year</label>
            <input
              type="number"
              min={1991}
              max={2100}
              value={newBatchEndYear}
              onChange={(e) => setNewBatchEndYear(e.target.value)}
              placeholder="e.g. 2028"
              className="w-full px-3 py-2 rounded-xl glass-input text-xs text-[#111827] font-mono"
              required
            />
          </div>
          <div>
            <label className="block text-[10px] font-semibold text-gray-700 mb-1">Batch Name (Auto)</label>
            <input
              type="text"
              value={generatedBatchName}
              readOnly
              placeholder="YYYY–YYYY"
              className="w-full px-3 py-2 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB] text-xs font-mono font-semibold text-[#0B1F4A]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-semibold text-gray-700 mb-1">Department (Optional)</label>
            <select
              value={newBatchDeptId}
              onChange={(e) => setNewBatchDeptId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl glass-input text-xs text-[#111827]"
            >
              <option value="">All Departments</option>
              {departments
                .filter((d) => d.is_active)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-semibold text-gray-700 mb-1">Status</label>
            <select
              value={newBatchActive ? "active" : "inactive"}
              onChange={(e) => setNewBatchActive(e.target.value === "active")}
              className="w-full px-3 py-2 rounded-xl glass-input text-xs text-[#111827]"
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={addingBatch}
            className="px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            {addingBatch ? "Adding..." : "Add Batch"}
          </button>
        </form>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-[#4B5565] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={batchSearch}
              onChange={(e) => setBatchSearch(e.target.value)}
              placeholder="Search batches by year or department..."
              className="w-full pl-8 pr-8 py-1.5 rounded-lg border border-[#D1D5DB] text-xs text-[#111827] focus:outline-none focus:border-[#0B1F4A]"
            />
            {batchSearch && (
              <button
                type="button"
                onClick={() => setBatchSearch("")}
                aria-label="Clear batch search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#4B5565] hover:text-gray-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {(["all", "active", "inactive"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setBatchStatusFilter(st)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium capitalize transition-colors ${
                  batchStatusFilter === st
                    ? "bg-[#0B1F4A] text-white"
                    : "bg-[#F6F7F9] text-gray-700 hover:bg-gray-200"
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto border border-[#E5E7EB] rounded-xl">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F6F7F9] text-gray-700 font-semibold">
                <th className="py-2.5 px-4">Batch Name</th>
                <th className="py-2.5 px-3 text-center">Starting Year</th>
                <th className="py-2.5 px-3 text-center">Ending Year</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB] bg-white">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-[#4B5565]">
                    Loading batches...
                  </td>
                </tr>
              ) : (
                (() => {
                  const q = batchSearch.trim().toLowerCase();
                  const filteredBatches = batches.filter((b) => {
                    if (batchStatusFilter === "active" && !b.is_active) return false;
                    if (batchStatusFilter === "inactive" && b.is_active) return false;
                    if (!q) return true;
                    return (
                      b.name.toLowerCase().includes(q) ||
                      String(b.start_year).includes(q) ||
                      String(b.end_year).includes(q) ||
                      (b.department_name || "").toLowerCase().includes(q)
                    );
                  });
                  if (filteredBatches.length === 0) {
                    return (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-[#4B5565]">
                          No batches found.
                        </td>
                      </tr>
                    );
                  }
                  return filteredBatches.map((batch) => (
                    <tr key={batch.id} className="hover:bg-[#F9FAFB]">
                      <td className="py-2.5 px-4 font-mono font-semibold text-[#0B1F4A]">
                        {editingBatchId === batch.id ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <input
                              type="number"
                              min={1990}
                              max={2100}
                              value={editingBatchStartYear}
                              onChange={(e) => setEditingBatchStartYear(e.target.value)}
                              className="w-20 px-2 py-1 rounded border border-[#0B1F4A] text-xs font-mono"
                            />
                            <span>–</span>
                            <input
                              type="number"
                              min={1991}
                              max={2100}
                              value={editingBatchEndYear}
                              onChange={(e) => setEditingBatchEndYear(e.target.value)}
                              className="w-20 px-2 py-1 rounded border border-[#0B1F4A] text-xs font-mono"
                            />
                            <button
                              type="button"
                              disabled={savingBatchId === batch.id}
                              onClick={() => void handleSaveBatchEdit(batch.id)}
                              className="p-1.5 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                              title="Save"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingBatchId(null)}
                              className="p-1.5 rounded bg-gray-200 text-gray-700 hover:bg-gray-300"
                              title="Cancel"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          batch.name
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono text-gray-700">
                        {batch.start_year}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono text-gray-700">
                        {batch.end_year}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            batch.is_active
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-gray-100 text-gray-600"
                          }`}
                        >
                          {batch.is_active ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          onClick={() => void handleOpenBatchDetails(batch)}
                          title="View Batch Details"
                          aria-label={`View details for ${batch.name}`}
                          className="px-2 py-1 rounded border border-blue-200 bg-[#EFF6FF] text-[#1D4ED8] hover:bg-[#0B1F4A] hover:text-white inline-flex items-center gap-1"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingBatchId(batch.id);
                            setEditingBatchStartYear(String(batch.start_year));
                            setEditingBatchEndYear(String(batch.end_year));
                            setEditingBatchDeptId(batch.department_id || "");
                          }}
                          className="px-2.5 py-1 rounded border border-[#D1D5DB] text-gray-700 hover:bg-gray-100 inline-flex items-center gap-1"
                        >
                          <Edit3 className="w-3 h-3" /> Edit
                        </button>
                        <button
                          type="button"
                          disabled={savingBatchId === batch.id}
                          onClick={() => {
                            if (batch.is_active) {
                              setConfirmToggle({
                                kind: "batch",
                                id: batch.id,
                                name: batch.name,
                                nextActive: false,
                                departmentName: batch.department_name || "All Departments",
                                academicYear: `${batch.start_year}–${batch.end_year}`,
                                affectedStudents: batch.active_student_count ?? batch.student_count,
                              });
                            } else {
                              void executeToggleStatus("batch", batch.id, true);
                            }
                          }}
                          aria-label={batch.is_active ? `Deactivate Batch ${batch.name}` : `Activate Batch ${batch.name}`}
                          className={`px-2.5 py-1 rounded border inline-flex items-center gap-1 font-medium ${
                            batch.is_active
                              ? "border-amber-300 text-amber-800 hover:bg-amber-50"
                              : "border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                          }`}
                        >
                          {batch.is_active ? (
                            <>
                              <ToggleRight className="w-3.5 h-3.5" aria-hidden="true" /> Deactivate Batch
                            </>
                          ) : (
                            <>
                              <ToggleLeft className="w-3.5 h-3.5" aria-hidden="true" /> Activate
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={savingBatchId === batch.id}
                          onClick={() => setConfirmDelete({ kind: "batch", id: batch.id, name: batch.name })}
                          className="px-2.5 py-1 rounded border border-red-200 text-[#DC2626] hover:bg-red-50 inline-flex items-center gap-1 font-medium"
                        >
                          <Trash2 className="w-3 h-3" /> Delete
                        </button>
                      </td>
                    </tr>
                  ));
                })()
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* Batch View Details Modal */}
      {viewBatchDetails && (
        <div
          ref={batchDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="batch-details-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeBatchDetails();
          }}
        >
          <div className="w-full max-w-xl bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto text-xs">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <div className="flex items-center gap-2">
                <GraduationCap className="w-4 h-4 text-[#0B1F4A]" aria-hidden="true" />
                <h3 id="batch-details-modal-title" className="text-sm font-bold text-[#0B1F4A]">
                  Batch Details — {viewBatchDetails.batch.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={closeBatchDetails}
                aria-label="Close batch details"
                className="p-1 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-gray-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
              <div>
                <span className="text-[10px] text-[#4B5565] block">Batch Name</span>
                <span className="font-mono font-bold text-[#0B1F4A]">
                  {viewBatchDetails.batch.name}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-[#4B5565] block">Starting Year</span>
                <span className="font-mono font-semibold text-[#111827]">
                  {viewBatchDetails.batch.start_year}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-[#4B5565] block">Ending Year</span>
                <span className="font-mono font-semibold text-[#111827]">
                  {viewBatchDetails.batch.end_year}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-[#4B5565] block mb-0.5">Batch Status</span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    viewBatchDetails.batch.is_active
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-gray-100 text-gray-600"
                  }`}
                >
                  {viewBatchDetails.batch.is_active ? "Active" : "Inactive"}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-600">
                Department-wise Student Distribution
              </p>
              <div className="rounded-xl border border-[#E5E7EB] overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-[#F6F7F9] text-gray-700 font-semibold border-b border-[#E5E7EB]">
                    <tr>
                      <th className="py-2.5 px-4">Department Name</th>
                      <th className="py-2.5 px-4 text-right">Total Students</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E7EB]">
                    {viewBatchDetails.loading ? (
                      <tr>
                        <td colSpan={2} className="py-6 text-center text-[#4B5565]">
                          Loading student distribution...
                        </td>
                      </tr>
                    ) : viewBatchDetails.department_distribution.length === 0 ? (
                      <tr>
                        <td colSpan={2} className="py-6 text-center text-[#4B5565]">
                          No students assigned to this batch yet.
                        </td>
                      </tr>
                    ) : (
                      viewBatchDetails.department_distribution.map((row) => (
                        <tr key={row.department_name} className="hover:bg-[#F9FAFB]">
                          <td className="py-2.5 px-4 font-medium text-[#111827]">
                            {row.department_name}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono font-semibold text-[#0B1F4A]">
                            {row.total_students}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  <tfoot className="bg-[#EFF6FF] border-t border-blue-200 font-bold text-[#0B1F4A]">
                    <tr>
                      <td className="py-2.5 px-4">Total Students in Batch</td>
                      <td className="py-2.5 px-4 text-right font-mono">
                        {viewBatchDetails.total_students}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-[#E5E7EB]">
              <button
                type="button"
                onClick={() => setViewBatchDetails(null)}
                className="px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmToggle !== null}
        title={
          confirmToggle?.kind === "department"
            ? `Deactivate ${confirmToggle.name}`
            : confirmToggle?.kind === "batch"
              ? `Deactivate Batch ${confirmToggle.name}`
              : `Deactivate ${confirmToggle?.name || "Academic Year"}`
        }
        description={
          confirmToggle?.kind === "batch"
            ? `Batch: ${confirmToggle.name} | Department: ${confirmToggle.departmentName || "All Departments"} | Academic Year: ${confirmToggle.academicYear || confirmToggle.name} | Student Accounts Affected: ${confirmToggle.affectedStudents ?? 0}. All active students belonging to this batch will be automatically suspended (reason: "Academic batch deactivated"). Admin and Faculty accounts, existing requests, returns, and inventory history will be preserved. Reactivating this batch later will automatically reactivate students suspended due to batch deactivation (manually suspended accounts remain suspended).`
            : "Deactivating hides this option from new Student Registrations while preserving all existing student records and associations."
        }
        confirmLabel={confirmToggle?.kind === "batch" ? "Deactivate Batch" : "Deactivate"}
        variant="danger"
        onCancel={() => setConfirmToggle(null)}
        onConfirm={() => {
          if (confirmToggle) {
            const { kind, id, nextActive } = confirmToggle;
            setConfirmToggle(null);
            void executeToggleStatus(kind, id, nextActive);
          }
        }}
      />

      <ConfirmDialog
        isOpen={confirmDelete !== null}
        title={`Delete ${confirmDelete?.name || ""}`}
        description="This permanently removes the record if no existing users reference it."
        confirmLabel="Delete"
        variant="danger"
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) {
            const { kind, id } = confirmDelete;
            setConfirmDelete(null);
            void executeDelete(kind, id);
          }
        }}
      />
    </div>
  );
};
