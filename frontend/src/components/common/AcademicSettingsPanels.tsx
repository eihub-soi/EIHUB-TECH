import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Building2,
  Calendar,
  Check,
  Edit3,
  Plus,
  Search,
  ToggleLeft,
  ToggleRight,
  X,
  AlertCircle,
} from "lucide-react";
import { apiRequest } from "../../utils/api";
import { mockEngine } from "../../services/mockEngine";
import { invalidateAdminProfilesCache } from "../../services/adminProfilesCache";
import { ConfirmDialog } from "./ConfirmDialog";

export interface DepartmentRecord {
  id: string;
  name: string;
  normalized_name?: string;
  is_active: boolean;
  student_count: number;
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
  created_at?: string;
  updated_at?: string;
}

export const AcademicSettingsPanels: React.FC = () => {
  const [departments, setDepartments] = useState<DepartmentRecord[]>([]);
  const [years, setYears] = useState<AcademicYearRecord[]>([]);
  const [deptSearch, setDeptSearch] = useState("");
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

  // Deactivate Confirmation
  const [confirmToggle, setConfirmToggle] = useState<{
    kind: "department" | "year";
    id: string;
    name: string;
    nextActive: boolean;
  } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [deptRes, yearRes] = await Promise.all([
        apiRequest("/api/departments"),
        apiRequest("/api/academic-years"),
      ]);
      setDepartments(Array.isArray(deptRes) ? deptRes : []);
      setYears(Array.isArray(yearRes) ? yearRes : []);
    } catch (err: any) {
      setLoadError(err?.message || "Failed to load departments and academic years");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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

  const executeToggleStatus = async (kind: "department" | "year", id: string, nextActive: boolean) => {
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
    } else {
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
    }
  };

  const filteredDepts = departments.filter((d) =>
    d.name.toLowerCase().includes(deptSearch.trim().toLowerCase()),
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
      <div className="p-6 rounded-2xl bg-white border border-[#E5E7EB] shadow-card space-y-4">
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
            <Search className="w-3.5 h-3.5 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={deptSearch}
              onChange={(e) => setDeptSearch(e.target.value)}
              placeholder="Search departments..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-[#D1D5DB] text-xs text-black focus:outline-none focus:border-[#0B1F4A]"
            />
          </div>
        </div>

        <form onSubmit={handleAddDepartment} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={newDeptName}
            onChange={(e) => setNewDeptName(e.target.value)}
            placeholder="e.g. Biomedical Engineering (BME)"
            className="flex-1 px-3 py-2 rounded-lg border border-[#D1D5DB] text-xs text-black focus:outline-none focus:border-[#0B1F4A]"
          />
          <button
            type="submit"
            disabled={addingDept || !newDeptName.trim()}
            className="px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" /> {addingDept ? "Adding..." : "Add Department"}
          </button>
        </form>

        <div className="rounded-xl border border-[#E5E7EB] overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#F6F7F9] text-gray-700 font-semibold border-b border-[#E5E7EB]">
              <tr>
                <th className="py-2.5 px-4">Department Name</th>
                <th className="py-2.5 px-3 text-center">Students</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {loading ? (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-gray-500">
                    Loading departments...
                  </td>
                </tr>
              ) : filteredDepts.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-gray-500">
                    No departments match your search.
                  </td>
                </tr>
              ) : (
                filteredDepts.map((dept) => (
                  <tr key={dept.id} className="hover:bg-[#F9FAFB]">
                    <td className="py-2.5 px-4 font-medium text-black">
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
                    <td className="py-2.5 px-3 text-center font-mono font-semibold text-[#0B1F4A]">
                      {dept.student_count}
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
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2. Academic Year Management */}
      <div className="p-6 rounded-2xl bg-white border border-[#E5E7EB] shadow-card space-y-4">
        <div>
          <h3 className="text-sm font-bold text-[#0B1F4A] flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[#0B1F4A]" /> Academic Year Management
          </h3>
          <p className="text-xs text-gray-600 mt-0.5">
            Configure study years available during Student Registration
          </p>
        </div>

        <form onSubmit={handleAddYear} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={newYearName}
            onChange={(e) => setNewYearName(e.target.value)}
            placeholder="e.g. 5th Year"
            className="flex-1 px-3 py-2 rounded-lg border border-[#D1D5DB] text-xs text-black focus:outline-none focus:border-[#0B1F4A]"
          />
          <button
            type="submit"
            disabled={addingYear || !newYearName.trim()}
            className="px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" /> {addingYear ? "Adding..." : "Add Academic Year"}
          </button>
        </form>

        <div className="rounded-xl border border-[#E5E7EB] overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#F6F7F9] text-gray-700 font-semibold border-b border-[#E5E7EB]">
              <tr>
                <th className="py-2.5 px-4">Academic Year</th>
                <th className="py-2.5 px-3 text-center">Students</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {loading ? (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-gray-500">
                    Loading academic years...
                  </td>
                </tr>
              ) : years.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-gray-500">
                    No academic years configured.
                  </td>
                </tr>
              ) : (
                years.map((yr) => (
                  <tr key={yr.id} className="hover:bg-[#F9FAFB]">
                    <td className="py-2.5 px-4 font-medium text-black">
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
                    <td className="py-2.5 px-3 text-center font-mono font-semibold text-[#0B1F4A]">
                      {yr.student_count}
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
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmToggle !== null}
        title={
          confirmToggle?.kind === "department"
            ? `Deactivate ${confirmToggle.name}`
            : `Deactivate ${confirmToggle?.name || "Academic Year"}`
        }
        description="Deactivating hides this option from new Student Registrations while preserving all existing student records and associations."
        confirmLabel="Deactivate"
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
    </div>
  );
};
