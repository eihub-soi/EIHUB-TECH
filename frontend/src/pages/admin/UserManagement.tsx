import React, { useState, useEffect, useRef } from "react";
import { mockEngine } from "../../services/mockEngine";
import { getAvatarUrl } from "../../utils/avatar";
import { Avatar } from "../../components/common/Avatar";
import { ConfirmDialog } from "../../components/common/ConfirmDialog";
import { Profile, UserRole } from "../../types";
import { toast } from "sonner";
import { formatDateOnly, formatTimestamp } from "../../utils/timestamp";
import { d1, isD1Configured } from "../../lib/d1_client";
import { useAuth } from "../../contexts/AuthContext";
import { apiRequest } from "../../utils/api";
import {
  fetchAdminProfiles,
  getCachedAdminProfileById,
  getCachedAdminProfiles,
  invalidateAdminProfilesCache,
  isAdminRole,
  removeCachedAdminProfile,
  sortProfilesAlphabetically,
  upsertCachedAdminProfile,
} from "../../services/adminProfilesCache";
import { normalizeListResponse } from "../../utils/apiResponse";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import { usePagination } from "../../hooks/usePagination";
import { useRealtimeSubscription } from "../../hooks/useRealtimeSubscription";
import { PaginationBar } from "../../components/common/PaginationBar";
import {
  firebaseConfig,
  isFirebaseConfigured,
} from "../../firebase/client";
import { initializeApp, deleteApp } from "firebase/app";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import { validateEmail } from "../../utils/emailValidation";
import {
  Users,
  Plus,
  Search,
  Edit3,
  Trash2,
  Shield,
  GraduationCap,
  Briefcase,
  X,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  ChevronDown,
  UserCheck,
  Ban,
} from "lucide-react";

export const UserManagement: React.FC = () => {
  const { user: currentUser, setUser: setCurrentUser } = useAuth();
  const adminScope = React.useMemo(
    () => ({
      userId: currentUser?.id || "",
      role: currentUser?.role,
    }),
    [currentUser?.id, currentUser?.role],
  );
  const [isSaving, setIsSaving] = useState(false);
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(() => new Set());
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const selectAllCheckboxRef = React.useRef<HTMLInputElement | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>(() =>
    sortProfilesAlphabetically(
      getCachedAdminProfiles(adminScope)?.items ?? mockEngine.getProfiles(),
    ),
  );
  const [isLoadingProfiles, setIsLoadingProfiles] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("All");
  const [batchFilter, setBatchFilter] = useState<string>("All");
  const [statusFilter, setStatusFilter] = useState<string>("All");

  const [showAddModal, setShowAddModal] = useState(false);
  const [editingUser, setEditingUser] = useState<Profile | null>(null);

  // User Details Modal State
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [selectedDetailsUser, setSelectedDetailsUser] =
    useState<Profile | null>(null);

  // Password Reset Modal State
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetTargetUser, setResetTargetUser] = useState<Profile | null>(null);

  const addDialogRef = useRef<HTMLDivElement>(null);
  const detailsDialogRef = useRef<HTMLDivElement>(null);
  const resetDialogRef = useRef<HTMLDivElement>(null);

  useEscapeKey(() => setShowAddModal(false), showAddModal);
  useEscapeKey(() => {
    setShowDetailsModal(false);
    setSelectedDetailsUser(null);
  }, showDetailsModal);
  useEscapeKey(() => {
    setShowResetModal(false);
    setResetTargetUser(null);
  }, showResetModal);

  useDialogFocusTrap(showAddModal, addDialogRef);
  useDialogFocusTrap(showDetailsModal && Boolean(selectedDetailsUser), detailsDialogRef);
  useDialogFocusTrap(showResetModal && Boolean(resetTargetUser), resetDialogRef);

  const [formData, setFormData] = useState({
    email: "",
    full_name: "",
    role: "" as any,
    register_number: "",
    faculty_id: "",
    department: "",
    phone: "",
    password: "",
    roll_number: "",
    institution: "KGISL Institute of Technology",
    is_active: true,
    year_of_study: "",
    batch_id: "",
    batch_name: "",
    username: "",
  });
  const [emailError, setEmailError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [deptOptions, setDeptOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [batchOptions, setBatchOptions] = useState<
    Array<{ id: string; name: string; department_id?: string | null; is_active?: boolean }>
  >([]);
  const [deptDropdownOpen, setDeptDropdownOpen] = useState(false);
  const [deptDropdownSearch, setDeptDropdownSearch] = useState("");

  useEffect(() => {
    if (!showAddModal) {
      setShowPassword(false);
      setDeptDropdownOpen(false);
      setDeptDropdownSearch("");
    }
  }, [showAddModal]);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest("/api/departments?active_only=true"),
      apiRequest("/api/batches").catch(() => []),
    ])
      .then(([deptRes, batchRes]) => {
        if (!active) return;
        if (Array.isArray(deptRes)) {
          setDeptOptions(deptRes.map((d: any) => ({ id: d.id, name: d.name })));
        }
        if (Array.isArray(batchRes)) {
          setBatchOptions(
            batchRes.map((b: any) => ({
              id: b.id,
              name: b.name,
              department_id: b.department_id ?? null,
              is_active: Boolean(b.is_active ?? true),
            })),
          );
        }
      })
      .catch(() => {
        // Leave empty if unreachable
      });
    return () => {
      active = false;
    };
  }, []);

  const loadProfiles = React.useCallback(
    async (force = false) => {
      if (!isD1Configured || !adminScope.userId || !isAdminRole(adminScope.role)) {
        return;
      }
      const cached = getCachedAdminProfiles(adminScope);
      if (cached) {
        setProfiles(cached.items);
        if (!force && cached.isFresh) {
          setLoadError(null);
          return;
        }
      } else {
        setIsLoadingProfiles(true);
      }
      setLoadError(null);
      try {
        const data = await fetchAdminProfiles(adminScope, {
          force,
          fetcher: (query = "") => apiRequest(`/api/admin/profiles${query}`),
        });
        setProfiles(data);
      } catch (e: any) {
        console.error("Error loading profiles from D1:", e);
        const msg = e?.message || "Failed to load user profiles";
        setLoadError(msg);
        if (!cached) {
          toast.error(msg);
        }
      } finally {
        setIsLoadingProfiles(false);
      }
    },
    [adminScope],
  );

  useEffect(() => {
    void loadProfiles(false);

    // 2. Subscribe to mockEngine updates (which triggers on live D1 Realtime Channel events)
    const unsubscribe = mockEngine.subscribe(() => {
      if (isD1Configured) {
        const cached = getCachedAdminProfiles(adminScope);
        if (cached) {
          setProfiles(cached.items);
          if (!cached.isFresh) {
            void loadProfiles(false);
          }
        }
        return;
      }
      setProfiles(mockEngine.getProfiles());
    });

    return () => {
      unsubscribe();
    };
  }, [adminScope, loadProfiles]);

  useEffect(() => {
    if (roleFilter !== "All" && !getCachedAdminProfiles(adminScope)?.isFresh) {
      void loadProfiles(false);
    }
  }, [roleFilter, adminScope, loadProfiles]);

  useRealtimeSubscription(["users", "academic"], () => {
    void loadProfiles(false);
  });

  const filteredUsers = React.useMemo(
    () =>
      sortProfilesAlphabetically(
        profiles.filter((p) => {
          const matchesRole = roleFilter === "All" || p.role === roleFilter;
          const matchesBatch =
            batchFilter === "All" ||
            p.batch_id === batchFilter ||
            p.batch_name === batchFilter;
          const matchesStatus =
            statusFilter === "All" ||
            (statusFilter === "Active" ? p.is_active : !p.is_active);
          const matchesSearch =
            (p.full_name || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
            (p.email || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
            (p.batch_name || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
            (p.register_number && p.register_number.includes(searchQuery));
          return matchesRole && matchesBatch && matchesStatus && matchesSearch;
        }),
      ),
    [profiles, roleFilter, batchFilter, statusFilter, searchQuery],
  );

  const {
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    pageItems: pagedUsers,
    goPrev,
    goNext,
  } = usePagination(filteredUsers, [roleFilter, batchFilter, statusFilter, searchQuery]);

  const isSuspendedView = statusFilter === "Suspended";
  const selectableVisibleUsers = React.useMemo(
    () =>
      isSuspendedView
        ? pagedUsers.filter((u) => !u.is_active && u.id !== currentUser?.id)
        : [],
    [isSuspendedView, pagedUsers, currentUser?.id],
  );
  const allVisibleSelected =
    selectableVisibleUsers.length > 0 &&
    selectableVisibleUsers.every((u) => selectedUserIds.has(u.id));
  const someVisibleSelected = selectableVisibleUsers.some((u) =>
    selectedUserIds.has(u.id),
  );

  useEffect(() => {
    setSelectedUserIds(new Set());
    setShowBulkDeleteConfirm(false);
  }, [statusFilter]);

  useEffect(() => {
    if (selectedUserIds.size === 0) return;
    const validSuspendedIds = new Set(
      profiles.filter((p) => !p.is_active && p.id !== currentUser?.id).map((p) => p.id),
    );
    setSelectedUserIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validSuspendedIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [profiles, currentUser?.id, selectedUserIds.size]);

  useEffect(() => {
    if (selectAllCheckboxRef.current) {
      selectAllCheckboxRef.current.indeterminate =
        someVisibleSelected && !allVisibleSelected;
    }
  }, [someVisibleSelected, allVisibleSelected]);

  const toggleUserSelection = (id: string) => {
    if (!isSuspendedView || id === currentUser?.id) return;
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    if (!isSuspendedView) return;
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const u of selectableVisibleUsers) {
          next.delete(u.id);
        }
      } else {
        for (const u of selectableVisibleUsers) {
          next.add(u.id);
        }
      }
      return next;
    });
  };

  const clearUserSelection = () => {
    setSelectedUserIds(new Set());
  };

  const handleOpenAdd = () => {
    setEditingUser(null);
    setFormData({
      email: "",
      full_name: "",
      role: "" as any,
      register_number: "",
      faculty_id: "",
      department: "",
      phone: "",
      password: "",
      roll_number: "",
      institution: "KGISL Institute of Technology",
      is_active: true,
      year_of_study: "",
      batch_id: "",
      batch_name: "",
      username: "",
    });
    setShowAddModal(true);
  };

  const handleOpenEdit = (user: Profile) => {
    setEditingUser(user);
    setFormData({
      email: user.email,
      full_name: user.full_name,
      role: user.role,
      register_number: user.register_number || "",
      faculty_id: user.faculty_id || "",
      department: user.department,
      phone: user.phone || "",
      password: "",
      roll_number: user.roll_number || "",
      institution: user.institution || "KGISL Institute of Technology",
      is_active: user.is_active,
      year_of_study: user.year_of_study || "3rd Year",
      batch_id: user.batch_id || "",
      batch_name: user.batch_name || "",
      username: user.username || "",
    });
    setShowAddModal(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const emailValidation = validateEmail(formData.email);
    if (!emailValidation.isValid) {
      toast.error(emailValidation.error);
      return;
    }
    const targetUsername = formData.email.trim();
    if (!editingUser && (!formData.password || formData.password.length < 6)) {
      toast.error("Password must be at least 6 characters long");
      return;
    }
    if (!formData.full_name.trim()) {
      toast.error("Full name is required");
      return;
    }
    if (!formData.phone.trim()) {
      toast.error("Mobile number is required");
      return;
    }
    if (formData.role === "student") {
      if (!formData.department.trim()) {
        toast.error("Department selection is required for students");
        return;
      }
      if (!formData.roll_number.trim()) {
        toast.error("Student roll number is required");
        return;
      }
      if (!formData.register_number.trim()) {
        toast.error("Student register number is required");
        return;
      }
    }
    if (formData.role === "faculty") {
      if (!formData.department.trim()) {
        toast.error("Department selection is required for faculty");
        return;
      }
      if (!formData.faculty_id.trim()) {
        toast.error("Faculty ID is required");
        return;
      }
    }

    if (isSaving) return;
    try {
      setIsSaving(true);
      if (editingUser) {
        // Send PUT update request directly to FastAPI backend
        const payload = {
          user_id: editingUser.id,
          email: formData.email.trim(),
          full_name: formData.full_name.trim(),
          role: formData.role,
          department: formData.department,
          department_id: deptOptions.find((d) => d.name === formData.department)?.id || null,
          phone: formData.phone.trim(),
          mobile_number: formData.phone.trim(),
          register_number: formData.register_number || null,
          roll_number: formData.roll_number || null,
          institution: formData.institution,
          year_of_study: formData.year_of_study || null,
          batch_id: formData.role === "student" ? (formData.batch_id || null) : null,
          batch_name: formData.role === "student" ? (formData.batch_name || null) : null,
          faculty_id: formData.faculty_id || null,
          is_active: formData.is_active,
          username: targetUsername,
        };

        const result = await apiRequest(`/api/profiles/${editingUser.id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });

        if (result && result.success && result.user) {
          const updatedUser: Profile = {
            id: result.user.user_id || result.user.id,
            email: result.user.email,
            full_name: result.user.full_name,
            role: result.user.role,
            department: result.user.department,
            phone: result.user.phone || result.user.mobile_number || "",
            register_number: result.user.register_number || "",
            roll_number: result.user.roll_number || "",
            institution: result.user.institution || "",
            year_of_study: result.user.year_of_study || "3rd Year",
            batch_id: result.user.batch_id ?? formData.batch_id ?? null,
            batch_name: result.user.batch_name ?? formData.batch_name ?? null,
            faculty_id: result.user.faculty_id || "",
            is_active: result.user.is_active,
            username: result.user.username || "",
            avatar_url: editingUser.avatar_url,
            created_at: result.user.created_at || editingUser.created_at,
            updated_at: result.user.updated_at || new Date().toISOString(),
          };

          const nextCached = upsertCachedAdminProfile(adminScope, updatedUser);
          const currentProfiles = nextCached ?? profiles;
          if (!nextCached) {
            const idx = currentProfiles.findIndex((p) => p.id === updatedUser.id);
            const updatedList = [...currentProfiles];
            if (idx !== -1) {
              updatedList[idx] = updatedUser;
            } else {
              updatedList.push(updatedUser);
            }
            setProfiles(updatedList);
          } else {
            setProfiles(currentProfiles);
          }

          if (currentUser && currentUser.id === updatedUser.id) {
            setCurrentUser(updatedUser);
            localStorage.setItem("ei_hub_active_user_profile", JSON.stringify(updatedUser));
          }

          mockEngine.notify();
          void mockEngine.syncWithD1(true);

          toast.success(`Updated profile for ${updatedUser.full_name}`);
          setShowAddModal(false);
        } else {
          throw new Error(result?.message || "Failed to update profile record");
        }
      } else {
        let profileId: string = crypto.randomUUID();
        let firebaseUid = undefined;

        // 1. Provision user in Firebase Authentication using secondary isolated app connection
        let createdTempUser: { delete: () => Promise<void> } | null = null;
        let tempAppRef: any = null;
        let tempAuthRef: any = null;

        if (isFirebaseConfigured) {
          const tempAppName = `temp-auth-create-${Date.now()}`;
          try {
            tempAppRef = initializeApp(firebaseConfig, tempAppName);
            tempAuthRef = getAuth(tempAppRef);

            const finalCheck = validateEmail(formData.email);
            if (!finalCheck.isValid) {
              throw new Error(finalCheck.error);
            }
            const userCredential = await createUserWithEmailAndPassword(
              tempAuthRef,
              formData.email,
              formData.password,
            );
            if (userCredential.user) {
              createdTempUser = userCredential.user;
              firebaseUid = userCredential.user.uid;
              profileId = firebaseUid; // Keep IDs consistent across Firebase & D1 database
            }
          } catch (firebaseErr: any) {
            if (tempAppRef) {
              try {
                await deleteApp(tempAppRef);
              } catch { }
            }
            console.error(
              "[UserManagement] Firebase user creation failed:",
              firebaseErr,
            );
            throw new Error(`Firebase Auth Error: ${firebaseErr.message}`);
          }
        }

        try {
          // 2. Create the user profile row via backend /api/profiles/sync
          await mockEngine.addProfile(
            {
              ...formData,
              id: profileId,
              firebase_uid: firebaseUid,
              department_id: deptOptions.find((d) => d.name === formData.department)?.id,
              batch_id: formData.role === "student" ? (formData.batch_id || null) : null,
              batch_name: formData.role === "student" ? (formData.batch_name || null) : null,
              avatar_url: getAvatarUrl({ role: formData.role }),
              username: targetUsername,
            } as any,
            formData.password,
          );
          toast.success(
            `Created new ${formData.role} user: ${formData.full_name}`,
          );
        } catch (syncErr) {
          // Roll back Firebase Auth user if D1 profile persistence fails
          if (createdTempUser) {
            try {
              await createdTempUser.delete();
            } catch (rollbackErr) {
              console.warn("[UserManagement] Firebase rollback failed:", rollbackErr);
            }
          }
          throw syncErr;
        } finally {
          if (tempAuthRef) {
            try {
              await signOut(tempAuthRef);
            } catch { }
          }
          if (tempAppRef) {
            try {
              await deleteApp(tempAppRef);
            } catch { }
          }
        }
      }

      // Reload profiles from D1 database to reflect changes instantly on the UI
      if (isD1Configured) {
        invalidateAdminProfilesCache(adminScope);
        await loadProfiles(true);
      } else {
        setProfiles(mockEngine.getProfiles());
      }
      setShowAddModal(false);
    } catch (err: any) {
      toast.error(err.message || "Failed to save user");
    } finally {
      setIsSaving(false);
    }
  };

  const handleOpenDetails = (user: Profile) => {
    const cachedUser = getCachedAdminProfileById(adminScope, user.id);
    setSelectedDetailsUser(cachedUser ?? user);
    setShowDetailsModal(true);
  };

  const handleOpenReset = (user: Profile) => {
    setResetTargetUser(user);
    setShowResetModal(true);
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTargetUser || isResettingPassword) return;
    if (!resetTargetUser.email) {
      toast.error("This user does not have a registered email address.");
      return;
    }
    setIsResettingPassword(true);
    try {
      const normalizedEmail = resetTargetUser.email.toLowerCase().trim();
      await apiRequest("/api/auth/reset-link", {
        method: "POST",
        body: JSON.stringify({ email: normalizedEmail }),
      });

      toast.success(
        `A secure password reset link has been successfully sent to ${resetTargetUser.email}.`,
      );
      setShowResetModal(false);
      setResetTargetUser(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to send reset link");
    } finally {
      setIsResettingPassword(false);
    }
  };

  const [deleteTargetUser, setDeleteTargetUser] = useState<{ id: string; name: string } | null>(null);
  const [activateTargetUser, setActivateTargetUser] = useState<{ id: string; name: string } | null>(null);
  const [suspendTargetUser, setSuspendTargetUser] = useState<{ id: string; name: string } | null>(null);
  const [statusSubmittingId, setStatusSubmittingId] = useState<string | null>(null);

  const handleDeleteUser = (id: string, name: string) => {
    if (deletingUserId || statusSubmittingId) return;
    setDeleteTargetUser({ id, name });
  };

  const handleConfirmActivateUser = async () => {
    if (!activateTargetUser || statusSubmittingId) return;
    const { id, name } = activateTargetUser;
    setStatusSubmittingId(id);
    try {
      const res = await apiRequest(`/api/profiles/${encodeURIComponent(id)}/activate`, {
        method: "POST",
      });
      toast.success(`Activated user ${name}`);
      if (isD1Configured) {
        const existing = getCachedAdminProfileById(adminScope, id);
        if (existing) {
          const next = upsertCachedAdminProfile(adminScope, {
            ...existing,
            ...(res?.user || {}),
            is_active: true,
          });
          if (next) setProfiles(next);
        }
        invalidateAdminProfilesCache(adminScope);
        await loadProfiles(true);
      } else {
        setProfiles(mockEngine.getProfiles());
      }
      void mockEngine.syncWithD1(true).catch(() => {});
      setActivateTargetUser(null);
    } catch (err: any) {
      toast.error(err?.message || "Failed to activate user");
    } finally {
      setStatusSubmittingId(null);
    }
  };

  const handleConfirmSuspendUser = async () => {
    if (!suspendTargetUser || statusSubmittingId) return;
    const { id, name } = suspendTargetUser;
    setStatusSubmittingId(id);
    try {
      const res = await apiRequest(`/api/profiles/${encodeURIComponent(id)}/suspend`, {
        method: "POST",
      });
      toast.success(`Suspended user ${name}`);
      if (isD1Configured) {
        const existing = getCachedAdminProfileById(adminScope, id);
        if (existing) {
          const next = upsertCachedAdminProfile(adminScope, {
            ...existing,
            ...(res?.user || {}),
            is_active: false,
          });
          if (next) setProfiles(next);
        }
        invalidateAdminProfilesCache(adminScope);
        await loadProfiles(true);
      } else {
        setProfiles(mockEngine.getProfiles());
      }
      void mockEngine.syncWithD1(true).catch(() => {});
      setSuspendTargetUser(null);
    } catch (err: any) {
      toast.error(err?.message || "Failed to suspend user");
    } finally {
      setStatusSubmittingId(null);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!deleteTargetUser || deletingUserId) return;
    const { id, name } = deleteTargetUser;
    setDeletingUserId(id);
    try {
      await apiRequest(`/api/profiles/${encodeURIComponent(id)}?permanent=true`, {
        method: "DELETE",
      });
      toast.success(`Permanently deleted user ${name}`);

      if (isD1Configured) {
        const nextAfterDelete = removeCachedAdminProfile(adminScope, id);
        if (nextAfterDelete) setProfiles(nextAfterDelete);
        invalidateAdminProfilesCache(adminScope);
        await loadProfiles(true);
      } else {
        setProfiles(mockEngine.getProfiles());
      }
      void mockEngine.syncWithD1(true).catch(() => {});
      setDeleteTargetUser(null);
    } catch (err: any) {
      toast.error(err?.message || "Failed to permanently delete user");
    } finally {
      setDeletingUserId(null);
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (isBulkDeleting || !isSuspendedView || selectedUserIds.size === 0) return;
    const targetIds = Array.from(selectedUserIds);
    setIsBulkDeleting(true);
    try {
      const result = (await apiRequest("/api/profiles/bulk-delete", {
        method: "POST",
        body: JSON.stringify({ user_ids: targetIds }),
        timeout: 60000,
      })) as {
        deleted_ids?: string[];
        deleted_count?: number;
        failed_count?: number;
        failed?: Array<{ id: string; email?: string; full_name?: string; reason: string }>;
      };

      const deletedIds = Array.isArray(result?.deleted_ids) ? result.deleted_ids : [];
      const failedList = Array.isArray(result?.failed) ? result.failed : [];

      if (deletedIds.length > 0) {
        const deletedSet = new Set(deletedIds);
        setProfiles((prev) => prev.filter((p) => !deletedSet.has(p.id)));
        for (const id of deletedIds) {
          removeCachedAdminProfile(adminScope, id);
        }
        invalidateAdminProfilesCache(adminScope);
        toast.success(
          `Permanently deleted ${deletedIds.length} ${deletedIds.length === 1 ? "user" : "users"}`,
        );
      }

      if (failedList.length > 0) {
        const failedSummary = failedList
          .slice(0, 3)
          .map((f) => `${f.full_name || f.email || f.id}: ${f.reason}`)
          .join("; ");
        toast.error(
          `Failed to delete ${failedList.length} ${failedList.length === 1 ? "user" : "users"}. ${failedSummary}`,
        );
      }

      setSelectedUserIds(new Set());
      setShowBulkDeleteConfirm(false);

      if (isD1Configured) {
        await loadProfiles(true);
      } else {
        setProfiles(mockEngine.getProfiles());
      }
      void mockEngine.syncWithD1(true).catch(() => {});
    } catch (err: any) {
      toast.error(err?.message || "Failed to delete selected users");
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const renderRoleBadge = (role: UserRole) => {
    switch (role) {
      case "student":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-[#E6F0FF] text-indigo-900 border border-[#60A5FA]">
            Student
          </span>
        );
      case "faculty":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-emerald-500/20 text-emerald-900 border border-emerald-500/30">
            Faculty
          </span>
        );
      case "admin":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-amber-500/20 text-amber-900 border border-gold-500/30">
            Admin
          </span>
        );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            User Management
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Provision student credentials, assign faculty roles, and control
            access permissions
          </p>
        </div>

        <button
          onClick={handleOpenAdd}
          className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold text-xs transition-colors"
        >
          <Plus className="w-4 h-4" /> Add User
        </button>
      </div>

      {/* Filter Toolbar matching preview UI */}
      <div className="p-4 rounded-2xl glass-card border border-[#E5E7EB] flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-gray-700 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search users by name, email, register no..."
            aria-label="Search users"
            className="w-full pl-10 pr-4 py-2 rounded-2xl glass-input text-xs"
          />
        </div>

        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          aria-label="Filter by role"
          className="px-3 py-2 rounded-2xl glass-input text-xs text-[#111827]"
        >
          <option value="All">All Roles</option>
          <option value="student">Student</option>
          <option value="faculty">Faculty</option>
          <option value="admin">Admin</option>
        </select>

        <select
          value={batchFilter}
          onChange={(e) => setBatchFilter(e.target.value)}
          aria-label="Filter by batch"
          className="px-3 py-2 rounded-2xl glass-input text-xs text-[#111827]"
        >
          <option value="All">All Batches</option>
          {batchOptions.map((b) => (
            <option key={b.id} value={b.id}>
              Batch {b.name}
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by account status"
          className="px-3 py-2 rounded-2xl glass-input text-xs text-[#111827]"
        >
          <option value="All">All Status</option>
          <option value="Active">Active</option>
          <option value="Suspended">Suspended</option>
        </select>
      </div>

      {loadError && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 text-xs">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void loadProfiles(true)}
            className="px-3 py-1 rounded-xl bg-rose-600 text-white font-bold hover:bg-rose-700"
          >
            Retry
          </button>
        </div>
      )}

      {isSuspendedView && selectedUserIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] text-xs">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="font-semibold text-[#0B1F4A]">
              Selected: {selectedUserIds.size}{" "}
              {selectedUserIds.size === 1 ? "user" : "users"}
            </span>
            <button
              type="button"
              onClick={toggleSelectAllVisible}
              disabled={isBulkDeleting || selectableVisibleUsers.length === 0}
              className="font-semibold text-[#1D4ED8] hover:underline disabled:opacity-50"
            >
              {allVisibleSelected ? "Deselect All" : "Select All"}
            </button>
            <button
              type="button"
              onClick={clearUserSelection}
              disabled={isBulkDeleting}
              className="font-medium text-[#4B5565] hover:text-[#111827] disabled:opacity-50"
            >
              Clear Selection
            </button>
          </div>
          <button
            type="button"
            onClick={() => setShowBulkDeleteConfirm(true)}
            disabled={isBulkDeleting}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] text-white font-semibold transition-colors disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete Selected</span>
          </button>
        </div>
      )}

      {/* Mobile Users Card List (< md) */}
      <div className="md:hidden space-y-3">
        {isLoadingProfiles && filteredUsers.length === 0 ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-8 text-center text-xs text-[#4B5565]">
            Loading user records...
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-6 text-center text-xs text-[#4B5565]">
            No matching users found.
          </div>
        ) : (
          <>
            {pagedUsers.map((u) => (
              <div
                key={u.id}
                className="bg-white rounded-xl border border-[#111827]/8 p-3.5 shadow-card space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {isSuspendedView && (
                      <input
                        type="checkbox"
                        checked={selectedUserIds.has(u.id)}
                        disabled={isBulkDeleting || u.id === currentUser?.id}
                        onChange={() => toggleUserSelection(u.id)}
                        aria-label={`Select ${u.full_name}`}
                        className="h-4 w-4 rounded border-[#D1D5DB] text-[#0B1F4A] focus:ring-[#0B1F4A] shrink-0"
                      />
                    )}
                    <Avatar user={u} size="sm" alt={u.full_name} />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#111827] truncate">{u.full_name}</p>
                      <p className="text-xs text-[#4B5565] break-all">{u.email}</p>
                    </div>
                  </div>
                  {u.is_active ? (
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-50 text-[#16A34A] border border-emerald-200 shrink-0">
                      Active
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-red-50 text-[#DC2626] border border-red-200 shrink-0">
                      Suspended
                    </span>
                  )}
                </div>

                <div className="flex items-center flex-wrap gap-2 text-xs">
                  {renderRoleBadge(u.role)}
                  <span className="text-[#4B5565]">{u.department}</span>
                  {u.role === "student" && u.batch_name && (
                    <span className="font-mono text-[#4B5565]">· {u.batch_name}</span>
                  )}
                </div>
                {!u.is_active && (u.suspended_reason || u.suspended_at) && (
                  <div className="text-[11px] text-rose-800 bg-rose-50/70 border border-rose-200/70 rounded-lg px-2.5 py-1.5 space-y-0.5">
                    {u.suspended_reason && (
                      <p className="font-medium">Reason: {u.suspended_reason}</p>
                    )}
                    {u.suspended_at && (
                      <p className="text-[10px] text-rose-700 font-mono">
                        Suspended: {formatDateOnly(u.suspended_at)}
                      </p>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-1.5 pt-2 border-t border-[#111827]/6">
                  <button
                    type="button"
                    onClick={() => handleOpenDetails(u)}
                    className="flex-1 min-h-[44px] px-2.5 py-1.5 rounded-lg bg-[#EFF6FF] text-[#0B1F4A] text-xs font-semibold flex items-center justify-center gap-1"
                  >
                    <Eye className="w-3.5 h-3.5" /> View
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenReset(u)}
                    aria-label={`Reset password for ${u.full_name}`}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-amber-50 text-[#B45309] border border-amber-200"
                  >
                    <KeyRound className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenEdit(u)}
                    aria-label={`Edit ${u.full_name}`}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-white text-[#111827] border border-[#E5E7EB]"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                  {u.is_active ? (
                    <button
                      type="button"
                      onClick={() => setSuspendTargetUser({ id: u.id, name: u.full_name })}
                      disabled={statusSubmittingId === u.id || u.id === currentUser?.id}
                      aria-label={`Suspend ${u.full_name}`}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-amber-50 text-[#B45309] border border-amber-200 disabled:opacity-40"
                    >
                      <Ban className="w-4 h-4" />
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setActivateTargetUser({ id: u.id, name: u.full_name })}
                        disabled={statusSubmittingId === u.id || deletingUserId === u.id}
                        aria-label={`Activate ${u.full_name}`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-emerald-600 text-white disabled:opacity-50"
                      >
                        <UserCheck className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteUser(u.id, u.full_name)}
                        disabled={deletingUserId === u.id || statusSubmittingId === u.id}
                        aria-label={`Delete ${u.full_name}`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-red-600 text-white disabled:opacity-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
            <div className="rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
              <PaginationBar
                currentPage={currentPage}
                totalPages={totalPages}
                totalItems={totalItems}
                pageSize={pageSize}
                onPrev={goPrev}
                onNext={goNext}
                itemLabel="users"
              />
            </div>
          </>
        )}
      </div>

      {/* Users Data Table matching preview UI (>= md) */}
      <div className="hidden md:block glass-card rounded-2xl border border-[#E5E7EB] overflow-hidden ">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-white text-[10px] font-bold uppercase tracking-wider text-gray-700">
                {isSuspendedView && (
                  <th className="py-3.5 pl-5 pr-2 w-10">
                    <input
                      ref={selectAllCheckboxRef}
                      type="checkbox"
                      checked={allVisibleSelected}
                      disabled={isBulkDeleting || selectableVisibleUsers.length === 0}
                      onChange={toggleSelectAllVisible}
                      aria-label="Select all suspended users"
                      className="h-4 w-4 rounded border-[#D1D5DB] text-[#0B1F4A] focus:ring-[#0B1F4A]"
                    />
                  </th>
                )}
                <th className="py-3.5 px-6">User</th>
                <th className="py-3.5 px-6">Email</th>
                <th className="py-3.5 px-6">Role</th>
                <th className="py-3.5 px-6">Department</th>
                <th className="py-3.5 px-6">Batch</th>
                <th className="py-3.5 px-6">Status</th>
                {isSuspendedView && (
                  <>
                    <th className="py-3.5 px-6">Suspension Reason</th>
                    <th className="py-3.5 px-6">Suspended Date</th>
                  </>
                )}
                <th className="py-3.5 px-6 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {isLoadingProfiles && filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={isSuspendedView ? 10 : 7} className="py-8 px-6 text-center text-gray-600">
                    Loading user records...
                  </td>
                </tr>
              ) : filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={isSuspendedView ? 10 : 7} className="py-8 px-6 text-center text-gray-600">
                    No matching users found.
                  </td>
                </tr>
              ) : pagedUsers.map((u) => (
                <tr key={u.id} className="hover:bg-white transition-colors">
                  {isSuspendedView && (
                    <td className="py-4 pl-5 pr-2 w-10">
                      <input
                        type="checkbox"
                        checked={selectedUserIds.has(u.id)}
                        disabled={isBulkDeleting || u.id === currentUser?.id}
                        onChange={() => toggleUserSelection(u.id)}
                        aria-label={`Select ${u.full_name}`}
                        className="h-4 w-4 rounded border-[#D1D5DB] text-[#0B1F4A] focus:ring-[#0B1F4A]"
                      />
                    </td>
                  )}
                  <td className="py-4 px-6">
                    <div className="flex items-center gap-3">
                      <Avatar user={u} size="sm" alt={u.full_name} />
                      <div>
                        <p className="font-bold text-[#111827]">{u.full_name}</p>
                        <p className="text-[10px] text-gray-700">
                          {u.register_number || u.faculty_id || "Admin ID"}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="py-4 px-6 text-[#111827]">{u.email}</td>
                  <td className="py-4 px-6">{renderRoleBadge(u.role)}</td>
                  <td className="py-4 px-6 text-gray-700 font-medium">
                    {u.department}
                  </td>
                  <td className="py-4 px-6 font-mono text-gray-700">
                    {u.role === "student" ? (u.batch_name || "—") : "—"}
                  </td>
                  <td className="py-4 px-6">
                    {u.is_active ? (
                      <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-emerald-500/20 text-emerald-900 border border-emerald-500/30 inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" /> Active
                      </span>
                    ) : (
                      <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-rose-500/20 text-rose-900 border border-rose-500/30">
                        Suspended
                      </span>
                    )}
                  </td>
                  {isSuspendedView && (
                    <>
                      <td className="py-4 px-6 text-rose-900 font-medium">
                        {u.suspended_reason || "—"}
                      </td>
                      <td className="py-4 px-6 font-mono text-gray-700 whitespace-nowrap">
                        {u.suspended_at ? formatDateOnly(u.suspended_at) : "—"}
                      </td>
                    </>
                  )}
                  <td className="py-4 px-6 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        onClick={() => handleOpenDetails(u)}
                        className="p-1.5 rounded-lg bg-[#EFF6FF] hover:bg-[#0B1F4A] text-[#0B1F4A] hover:text-white transition-colors"
                        title="View Full Details"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleOpenReset(u)}
                        className="p-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-600 text-amber-900 hover:text-[#111827] transition-colors"
                        title="Reset Password"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleOpenEdit(u)}
                        className="p-1.5 rounded-xl bg-white hover:bg-[#E6F0FF] text-[#111827] hover:text-[#111827] transition-colors"
                        title="Edit User"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      {u.is_active ? (
                        <button
                          type="button"
                          onClick={() => setSuspendTargetUser({ id: u.id, name: u.full_name })}
                          disabled={statusSubmittingId === u.id || u.id === currentUser?.id}
                          className="p-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/30 text-amber-900 border border-amber-500/30 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                          title={u.id === currentUser?.id ? "Cannot suspend your own account" : "Suspend User"}
                        >
                          <Ban className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setActivateTargetUser({ id: u.id, name: u.full_name })}
                            disabled={statusSubmittingId === u.id || deletingUserId === u.id}
                            className="p-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            title="Activate User"
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteUser(u.id, u.full_name)}
                            disabled={deletingUserId === u.id || statusSubmittingId === u.id}
                            className="p-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            title="Permanently Delete User"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <PaginationBar
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={totalItems}
          pageSize={pageSize}
          onPrev={goPrev}
          onNext={goNext}
          itemLabel="users"
        />
      </div>

      {/* Add / Edit User Modal */}
      {showAddModal && (
        <div
          ref={addDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="user-add-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-md bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <h3 id="user-add-modal-title" className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <Users className="w-4 h-4 text-blue-900" aria-hidden="true" />{" "}
                {editingUser ? "Edit User Credentials" : "Provision New User"}
              </h3>
              <button
                type="button"
                aria-label="Close user modal"
                onClick={() => setShowAddModal(false)}
                className="p-1 rounded-xl text-gray-700 hover:text-[#111827]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSaveUser} className="space-y-4 text-xs">
              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  value={formData.full_name || ""}
                  onChange={(e) =>
                    setFormData({ ...formData, full_name: e.target.value })
                  }
                  placeholder="E.g. Dr. Sarah Johnson"
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  required
                />
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Email Address
                </label>
                <input
                  type="email"
                  value={formData.email || ""}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, email: val });
                    const emailValidation = validateEmail(val);
                    if (!emailValidation.isValid) {
                      setEmailError(
                        emailValidation.error ||
                        "Please enter a valid email address format.",
                      );
                    } else {
                      setEmailError("");
                    }
                  }}
                  onBlur={(e) => {
                    const val = e.target.value;
                    const emailValidation = validateEmail(val);
                    if (!emailValidation.isValid) {
                      setEmailError(emailValidation.error);
                    } else {
                      setEmailError("");
                    }
                  }}
                  onPaste={(e) => {
                    const val = e.clipboardData.getData('text');
                    setFormData({ ...formData, email: val });
                    const emailValidation = validateEmail(val);
                    if (!emailValidation.isValid) {
                      setEmailError(emailValidation.error);
                    } else {
                      setEmailError("");
                    }
                  }}
                  placeholder="user@kgkite.ac.in"
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  required
                />
                {emailError && (
                  <p className="text-rose-900 text-[10px] mt-1 font-bold">
                    {emailError}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Username
                </label>
                <input
                  type="text"
                  value={formData.email || ""}
                  className="w-full px-3 py-2 rounded-xl glass-input text-gray-700 bg-white select-none cursor-not-allowed"
                  placeholder="user@kgkite.ac.in"
                  readOnly
                />
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Mobile Number
                </label>
                <input
                  type="tel"
                  value={formData.phone || ""}
                  onChange={(e) =>
                    setFormData({ ...formData, phone: e.target.value })
                  }
                  placeholder="+91 98765 43210"
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  required
                />
              </div>

              {!editingUser && (
                <div>
                  <label htmlFor="user-mgmt-password" className="block text-[#111827] font-semibold mb-1">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="user-mgmt-password"
                      name="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      value={formData.password || ""}
                      onChange={(e) =>
                        setFormData({ ...formData, password: e.target.value })
                      }
                      placeholder="Minimum 6 characters"
                      className="w-full px-3 py-2 pr-10 rounded-xl glass-input text-[#111827]"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[#4B5565] hover:text-[#111827] focus:outline-none transition-colors"
                      title={showPassword ? "Hide password" : "Show password"}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Role Privilege
                  </label>
                  <select
                    value={formData.role || ""}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        role: e.target.value as UserRole,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    required
                  >
                    <option value="" disabled hidden>Select Role</option>
                    <option value="student">Student</option>
                    <option value="faculty">Faculty</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div className="relative">
                  <label className="block text-[#111827] font-semibold mb-1">
                    Department{(formData.role === "student" || formData.role === "faculty") ? " *" : ""}
                  </label>
                  <button
                    type="button"
                    onClick={() => setDeptDropdownOpen((prev) => !prev)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] flex items-center justify-between gap-2 text-left"
                  >
                    <span className={formData.department ? "text-[#111827] truncate" : "text-[#4B5565]"}>
                      {formData.department || "Select Department"}
                    </span>
                    <ChevronDown className={`w-4 h-4 text-gray-600 shrink-0 transition-transform ${deptDropdownOpen ? "rotate-180" : ""}`} />
                  </button>
                  {deptDropdownOpen && (
                    <div className="absolute z-50 mt-1 w-full rounded-xl bg-white border border-[#D1D5DB] shadow-lg overflow-hidden">
                      <div className="p-2 border-b border-[#E5E7EB]">
                        <input
                          type="text"
                          value={deptDropdownSearch}
                          onChange={(e) => setDeptDropdownSearch(e.target.value)}
                          placeholder="Search departments..."
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[#D1D5DB] text-xs text-[#111827] focus:outline-none focus:border-[#0B1F4A]"
                        />
                      </div>
                      <div className="max-h-48 overflow-y-auto divide-y divide-[#F3F4F6]">
                        {formData.role === "admin" && (
                          <button
                            type="button"
                            onClick={() => {
                              setFormData({ ...formData, department: "" });
                              setDeptDropdownOpen(false);
                              setDeptDropdownSearch("");
                            }}
                            className="w-full text-left px-3 py-2 text-xs text-[#4B5565] hover:bg-[#F3F4F6]"
                          >
                            -- None / Administration --
                          </button>
                        )}
                        {deptOptions
                          .filter((d) =>
                            d.name.toLowerCase().includes(deptDropdownSearch.trim().toLowerCase()),
                          )
                          .map((dept) => (
                            <button
                              key={dept.id}
                              type="button"
                              onClick={() => {
                                setFormData({ ...formData, department: dept.name });
                                setDeptDropdownOpen(false);
                                setDeptDropdownSearch("");
                              }}
                              className={`w-full text-left px-3 py-2 text-xs hover:bg-[#EFF6FF] transition-colors ${
                                formData.department === dept.name
                                  ? "bg-[#EFF6FF] font-semibold text-[#0B1F4A]"
                                  : "text-[#111827]"
                              }`}
                            >
                              {dept.name}
                            </button>
                          ))}
                        {deptOptions.filter((d) =>
                          d.name.toLowerCase().includes(deptDropdownSearch.trim().toLowerCase()),
                        ).length === 0 && (
                          <div className="px-3 py-3 text-xs text-[#4B5565] text-center">
                            No matching departments
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Institution / College
                  </label>
                  <input
                    type="text"
                    value={formData.institution || ""}
                    onChange={(e) =>
                      setFormData({ ...formData, institution: e.target.value })
                    }
                    placeholder="KGISL Institute of Technology"
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  />
                </div>
                {formData.role === "student" && (
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">
                      Student Roll Number
                    </label>
                    <input
                      type="text"
                      value={formData.roll_number || ""}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          roll_number: e.target.value,
                        })
                      }
                      placeholder="21EC005"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono"
                    />
                  </div>
                )}
              </div>

              {formData.role === "student" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">
                      Student Register Number
                    </label>
                    <input
                      type="text"
                      value={formData.register_number || ""}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          register_number: e.target.value,
                        })
                      }
                      placeholder="711721UEC01"
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">
                      Year of Study
                    </label>
                    <select
                      value={formData.year_of_study || ""}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          year_of_study: e.target.value,
                        })
                      }
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      required
                    >
                      <option value="" disabled hidden>Select Year</option>
                      <option value="1st Year">1st Year</option>
                      <option value="2nd Year">2nd Year</option>
                      <option value="3rd Year">3rd Year</option>
                      <option value="4th Year">4th Year</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[#111827] font-semibold mb-1">
                      Batch
                    </label>
                    <select
                      value={formData.batch_id || ""}
                      onChange={(e) => {
                        const chosenId = e.target.value;
                        const found = batchOptions.find((b) => b.id === chosenId);
                        setFormData({
                          ...formData,
                          batch_id: chosenId,
                          batch_name: found?.name || "",
                        });
                      }}
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    >
                      <option value="">-- Select Batch --</option>
                      {batchOptions
                        .filter((b) => b.is_active || b.id === formData.batch_id)
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              )}

              {formData.role === "faculty" && (
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Faculty ID
                  </label>
                  <input
                    type="text"
                    value={formData.faculty_id || ""}
                    onChange={(e) =>
                      setFormData({ ...formData, faculty_id: e.target.value })
                    }
                    placeholder="FAC-ECE-105"
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-gray-700 hover:text-[#111827]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-5 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSaving ? "Updating..." : (editingUser ? "Update User" : "Create User")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* View User Details Modal */}
      {showDetailsModal && selectedDetailsUser && (
        <div
          ref={detailsDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="user-details-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-md bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <h3 id="user-details-modal-title" className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <Eye className="w-4 h-4 text-blue-900" aria-hidden="true" /> User Profile Details
              </h3>
              <button
                type="button"
                aria-label="Close user details"
                onClick={() => {
                  setShowDetailsModal(false);
                  setSelectedDetailsUser(null);
                }}
                className="p-1 rounded-xl text-gray-700 hover:text-[#111827]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div className="flex flex-col items-center text-center p-4 rounded-2xl bg-white border border-white/5 space-y-2">
                <Avatar
                  user={selectedDetailsUser}
                  size="w-16 h-16"
                  alt={selectedDetailsUser.full_name}
                />
                <div>
                  <h4 className="text-sm font-bold text-[#111827]">
                    {selectedDetailsUser.full_name}
                  </h4>
                  <p className="text-[10px] text-gray-700 capitalize">
                    {selectedDetailsUser.role} Profile
                  </p>
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-white border border-white/5">
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">
                      Username
                    </span>
                    <span className="font-semibold text-[#111827]">
                      @{selectedDetailsUser.username || "N/A"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">
                      Email Address
                    </span>
                    <span className="font-semibold text-[#111827] break-all">
                      {selectedDetailsUser.email}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-white border border-white/5">
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">
                      Mobile Number
                    </span>
                    <span className="font-semibold text-[#111827]">
                      {selectedDetailsUser.phone || "N/A"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">
                      Role Privilege
                    </span>
                    <span className="font-semibold text-[#111827] capitalize">
                      {selectedDetailsUser.role}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-white border border-white/5">
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">
                      Department
                    </span>
                    <span className="font-semibold text-[#111827]">
                      {selectedDetailsUser.department}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">
                      Institution / College
                    </span>
                    <span className="font-semibold text-[#111827]">
                      {selectedDetailsUser.institution ||
                        "KGISL Institute of Technology"}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-white border border-white/5">
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">
                      Status
                    </span>
                    <span
                      className={`font-semibold ${selectedDetailsUser.is_active ? "text-emerald-900" : "text-rose-900"}`}
                    >
                      {selectedDetailsUser.is_active ? "Active" : "Suspended"}
                    </span>
                  </div>
                  {!selectedDetailsUser.is_active && (
                    <>
                      <div>
                        <span className="text-[10px] text-[#4B5565] block">
                          Suspended Date
                        </span>
                        <span className="font-semibold text-[#111827] font-mono">
                          {selectedDetailsUser.suspended_at
                            ? formatDateOnly(selectedDetailsUser.suspended_at)
                            : "N/A"}
                        </span>
                      </div>
                      <div className="col-span-2">
                        <span className="text-[10px] text-[#4B5565] block">
                          Suspension Reason
                        </span>
                        <span className="font-semibold text-rose-900">
                          {selectedDetailsUser.suspended_reason || "N/A"}
                        </span>
                      </div>
                    </>
                  )}
                </div>

                {(selectedDetailsUser.role === "student" ||
                  selectedDetailsUser.role === "faculty") && (
                    <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-white border border-white/5">
                      {selectedDetailsUser.role === "student" && (
                        <>
                          <div>
                            <span className="text-[10px] text-[#4B5565] block">
                              Register Number / Roll No
                            </span>
                            <span className="font-semibold text-[#111827] font-mono">
                              {selectedDetailsUser.register_number || "N/A"} /{" "}
                              {selectedDetailsUser.roll_number || "N/A"}
                            </span>
                          </div>
                          <div>
                            <span className="text-[10px] text-[#4B5565] block">
                              Year of Study / Batch
                            </span>
                            <span className="font-semibold text-[#111827] font-mono">
                              {selectedDetailsUser.year_of_study || "N/A"}
                              {selectedDetailsUser.batch_name ? ` · ${selectedDetailsUser.batch_name}` : ""}
                            </span>
                          </div>
                        </>
                      )}
                      {selectedDetailsUser.role === "faculty" && (
                        <div>
                          <span className="text-[10px] text-[#4B5565] block">
                            Faculty ID
                          </span>
                          <span className="font-semibold text-[#111827] font-mono">
                            {selectedDetailsUser.faculty_id || "N/A"}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-white border border-white/5 text-[10px]">
                  <div>
                    <span className="text-[#4B5565] block">Joined Date</span>
                    <span className="text-[#111827] font-medium">
                      {selectedDetailsUser.created_at
                        ? formatDateOnly(selectedDetailsUser.created_at)
                        : "N/A"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#4B5565] block">Last Updated</span>
                    <span className="text-[#111827] font-medium">
                      {selectedDetailsUser.updated_at
                        ? formatTimestamp(selectedDetailsUser.updated_at)
                        : "N/A"}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowDetailsModal(false);
                    setSelectedDetailsUser(null);
                  }}
                  className="px-5 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold "
                >
                  Close Detail Card
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {showResetModal && resetTargetUser && (
        <div
          ref={resetDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="user-reset-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-sm bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <h3 id="user-reset-modal-title" className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-amber-900" aria-hidden="true" /> Reset User
                Password
              </h3>
              <button
                type="button"
                aria-label="Close reset password modal"
                onClick={() => {
                  setShowResetModal(false);
                  setResetTargetUser(null);
                }}
                className="p-1 rounded-xl text-gray-700 hover:text-[#111827]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[11px] text-gray-700 leading-relaxed">
              Are you sure you want to trigger a secure reset link email for{" "}
              <strong className="text-[#111827]">
                {resetTargetUser.full_name}
              </strong>
              ?
            </p>

            <div className="p-3.5 rounded-2xl bg-white border border-white/5 space-y-1.5 text-xs">
              <span className="text-[10px] text-[#4B5565] block">
                User Gmail / Email ID
              </span>
              <span className="font-mono font-bold text-blue-900 select-all block break-all">
                {resetTargetUser.email}
              </span>
            </div>

            <p className="text-xs text-[#4B5565] leading-normal">
              This will send a password reset link directly to the user&apos;s inbox, allowing them to securely set a new password.
            </p>

            <form
              onSubmit={handleConfirmResetPassword}
              className="space-y-4 text-xs pt-2"
            >
              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowResetModal(false);
                    setResetTargetUser(null);
                  }}
                  className="px-4 py-2 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-[#ECEFF3] transition-colors text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isResettingPassword}
                  className="px-5 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isResettingPassword ? "Sending..." : "Send Password Reset"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={activateTargetUser !== null}
        title="Activate User Account?"
        description="Are you sure you want to activate this user? The user will regain access to EI HUB according to their assigned role and permissions."
        confirmLabel="Confirm Activation"
        variant="primary"
        isSubmitting={Boolean(statusSubmittingId)}
        onCancel={() => { if (!statusSubmittingId) setActivateTargetUser(null); }}
        onConfirm={handleConfirmActivateUser}
      />

      <ConfirmDialog
        isOpen={suspendTargetUser !== null}
        title="Suspend User Account?"
        description={`Are you sure you want to suspend ${suspendTargetUser?.name || "this user"}? Their active authentication access will be disabled until reactivated.`}
        confirmLabel="Suspend User"
        variant="danger"
        isSubmitting={Boolean(statusSubmittingId)}
        onCancel={() => { if (!statusSubmittingId) setSuspendTargetUser(null); }}
        onConfirm={handleConfirmSuspendUser}
      />

      <ConfirmDialog
        isOpen={deleteTargetUser !== null}
        title="Permanently Delete User?"
        description="Are you sure you want to permanently delete this suspended user? This will remove the user's account and associated records from Firebase and the D1 database. This action cannot be undone."
        confirmLabel="Permanently Delete"
        variant="danger"
        isSubmitting={Boolean(deletingUserId)}
        onCancel={() => { if (!deletingUserId) setDeleteTargetUser(null); }}
        onConfirm={handleConfirmDeleteUser}
      />

      <ConfirmDialog
        isOpen={showBulkDeleteConfirm}
        title="Delete Selected Users?"
        description={`You are about to permanently delete ${selectedUserIds.size} selected suspended ${selectedUserIds.size === 1 ? "user" : "users"} from Firebase and the D1 database. This action cannot be undone.`}
        confirmLabel="Confirm Delete"
        variant="danger"
        isSubmitting={isBulkDeleting}
        onCancel={() => { if (!isBulkDeleting) setShowBulkDeleteConfirm(false); }}
        onConfirm={handleConfirmBulkDelete}
      />
    </div>
  );
};
