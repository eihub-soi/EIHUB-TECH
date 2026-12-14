import {
  ComponentItem,
  Profile,
  BorrowRequest,
  NotificationItem,
  SystemOverviewStats,
  PurchaseOrder,
} from "../types";
import {
  INITIAL_COMPONENTS,
  INITIAL_PROFILES,
  INITIAL_REQUESTS,
  INITIAL_PURCHASE_ORDERS,
} from "./mockData";
import { apiRequest } from "../utils/api";
import { normalizeListResponse } from "../utils/apiResponse";
import { auth as firebaseAuth } from "../firebase/client";
import { generateStudentReceiptPdf } from "../utils/pdfGenerator";

const STORAGE_KEYS = {
  COMPONENTS: "ei_hub_components_v2",
  PROFILES: "ei_hub_profiles_v2",
  REQUESTS: "ei_hub_requests_v2",
  LOGS: "ei_hub_logs_v2",
  NOTIFS: "ei_hub_notifications_v2",
  PURCHASES: "ei_hub_purchases_v2",
};

class MockEngine {
  private listeners: Array<() => void> = [];
  private syncPromise: Promise<void> | null = null;
  private lastSyncTime: number = 0;

  constructor() {
    this.initStorage();
  }

  private readStoredList<T>(key: string, mockFallback: T[] = []): T[] {
    const raw = localStorage.getItem(key);
    if (!raw) {
      return this.isMockEnabled() ? mockFallback : [];
    }
    try {
      const parsed = JSON.parse(raw);
      return normalizeListResponse<T>(parsed) ?? (this.isMockEnabled() ? mockFallback : []);
    } catch {
      return this.isMockEnabled() ? mockFallback : [];
    }
  }

  private hasAuthSession(): boolean {
    if (firebaseAuth?.currentUser) return true;
    return this.isMockEnabled() && Boolean(localStorage.getItem("ei_hub_active_user_id"));
  }

  /**
   * Synchronizes local storage data with the Python FastAPI backend
   */
  public async syncWithD1(force = false): Promise<void> {
    // Check if an authenticated session exists before trying to sync to prevent 401 spam when logged out
    if (!this.hasAuthSession()) return;

    const now = Date.now();
    if (!force && now - this.lastSyncTime < 5000) {
      return;
    }

    if (this.syncPromise) {
      return this.syncPromise;
    }

    this.syncPromise = (async () => {
      try {
        this.lastSyncTime = Date.now();
        console.log(
          "[MockEngine] Synchronizing datasets with Python Backend...",
        );

        // 1. Sync current user profile first to determine authorization role
        let currentRole = "";
        try {
          const profile = await apiRequest("/api/profiles");
          if (profile && profile.id) {
            currentRole = profile.role ? String(profile.role).toLowerCase() : "";
            const list = this.getProfiles();
            const idx = list.findIndex((p) => p.id === profile.id);
            if (idx !== -1) {
              list[idx] = { ...list[idx], ...profile };
            } else {
              list.push(profile);
            }
            localStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify(list));
          }
        } catch (e) {
          console.warn("[MockEngine] Failed to sync current user profile:", e);
        }

        // 2. Sync components
        try {
          const compsRes = await apiRequest("/api/components");
          const comps = normalizeListResponse(compsRes);
          if (comps !== null) {
            localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(comps));
          } else {
            console.warn("[MockEngine] Unexpected /api/components response shape.");
          }
        } catch (compErr) {
          console.warn("[MockEngine] Failed to sync components:", compErr);
        }

        // 3. Sync borrow requests
        try {
          const reqsRes = await apiRequest("/api/requests");
          const reqs = normalizeListResponse(reqsRes);
          if (reqs !== null) {
            localStorage.setItem(STORAGE_KEYS.REQUESTS, JSON.stringify(reqs));
          } else {
            console.warn("[MockEngine] Unexpected /api/requests response shape.");
          }
        } catch (reqErr) {
          console.warn("[MockEngine] Failed to sync requests:", reqErr);
        }

        // 4. Sync purchase orders (only for authorized admin users)
        if (currentRole === "admin" || currentRole === "super_admin") {
          try {
            const purchasesRes = await apiRequest("/api/purchase-orders");
            const purchases = normalizeListResponse(purchasesRes);
            if (purchases !== null) {
              localStorage.setItem(STORAGE_KEYS.PURCHASES, JSON.stringify(purchases));
            } else {
              console.warn("[MockEngine] Unexpected /api/purchase-orders response shape.");
            }
          } catch (poErr) {
            console.warn("[MockEngine] Failed to sync purchase orders:", poErr);
          }
        }

        // 5. Sync audit logs (only for authorized admin users, matching Worker RBAC)
        if (currentRole === "admin" || currentRole === "super_admin") {
          try {
            const logsRes = await apiRequest("/api/activity-logs");
            const logs = normalizeListResponse(logsRes);
            if (logs !== null) {
              localStorage.setItem(STORAGE_KEYS.LOGS, JSON.stringify(logs));
            } else {
              console.warn("[MockEngine] Unexpected /api/activity-logs response shape.");
            }
          } catch (logsErr) {
            console.warn("[MockEngine] Failed to sync activity logs:", logsErr);
          }
        }

        // 6. Sync user notifications (only if authenticated)
        if (
          typeof window !== "undefined" &&
          (Boolean(firebaseAuth?.currentUser) || Boolean(localStorage.getItem("ei_hub_active_user_id")))
        ) {
          try {
            const notificationsRes = await apiRequest("/api/notifications");
            const notifications = normalizeListResponse(notificationsRes);
            if (notifications !== null) {
              localStorage.setItem(
                STORAGE_KEYS.NOTIFS,
                JSON.stringify(notifications),
              );
            } else {
              console.warn("[MockEngine] Unexpected /api/notifications response shape.");
            }
          } catch (notifErr) {
            console.warn(
              "[MockEngine] Failed to sync notifications:",
              notifErr,
            );
          }
        }

        this.notify();
      } catch (e) {
        console.warn(
          "[MockEngine] Connection to FastAPI backend failed, running in local fallback mode:",
          e,
        );
      } finally {
        this.syncPromise = null;
      }
    })();

    return this.syncPromise;
  }

  public isMockEnabled(): boolean {
    if (import.meta.env.PROD || import.meta.env.MODE === "production") {
      return false;
    }
    return import.meta.env.VITE_ENABLE_MOCK_ENGINE === "true";
  }

  private initStorage() {
    if (!this.isMockEnabled()) {
      localStorage.removeItem(STORAGE_KEYS.COMPONENTS);
      localStorage.removeItem(STORAGE_KEYS.PROFILES);
      localStorage.removeItem(STORAGE_KEYS.REQUESTS);
      localStorage.removeItem(STORAGE_KEYS.LOGS);
      localStorage.removeItem(STORAGE_KEYS.NOTIFS);
      localStorage.removeItem(STORAGE_KEYS.PURCHASES);
      localStorage.removeItem("ei_hub_mock_credentials");
      return;
    }
    if (!localStorage.getItem(STORAGE_KEYS.COMPONENTS)) {
      localStorage.setItem(
        STORAGE_KEYS.COMPONENTS,
        JSON.stringify(INITIAL_COMPONENTS),
      );
    }
    if (!localStorage.getItem(STORAGE_KEYS.PROFILES)) {
      localStorage.setItem(
        STORAGE_KEYS.PROFILES,
        JSON.stringify(INITIAL_PROFILES),
      );
    }
    if (!localStorage.getItem(STORAGE_KEYS.REQUESTS)) {
      localStorage.setItem(
        STORAGE_KEYS.REQUESTS,
        JSON.stringify(INITIAL_REQUESTS),
      );
    }
    if (!localStorage.getItem(STORAGE_KEYS.LOGS)) {
      localStorage.setItem(STORAGE_KEYS.LOGS, JSON.stringify([]));
    }
    if (!localStorage.getItem(STORAGE_KEYS.NOTIFS)) {
      localStorage.setItem(STORAGE_KEYS.NOTIFS, JSON.stringify([]));
    }
    if (!localStorage.getItem(STORAGE_KEYS.PURCHASES)) {
      localStorage.setItem(
        STORAGE_KEYS.PURCHASES,
        JSON.stringify(INITIAL_PURCHASE_ORDERS),
      );
    }
  }

  public subscribe(listener: () => void) {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  public notify() {
    this.listeners.forEach((listener) => listener());
  }

  // --- COMPONENTS ---
  public getComponents(): ComponentItem[] {
    const comps = this.readStoredList<ComponentItem>(STORAGE_KEYS.COMPONENTS, INITIAL_COMPONENTS);

    // Dynamically retrieve borrow requests to compute active loan quantities
    const requests = this.getRequests();

    return comps.map((c) => {
      // Find all approved requests for this component that have not yet been returned
      const activeBorrowedQty = requests
        .filter(
          (r) =>
            r.component_id === c.id &&
            r.status === "approved" &&
            !r.returned_at,
        )
        .reduce((acc, r) => acc + r.quantity, 0);

      return {
        ...c,
        borrowed_stock: activeBorrowedQty,
        available_stock: Math.max(0, c.total_stock - activeBorrowedQty),
      };
    });
  }

  public async addComponent(
    comp: Omit<
      ComponentItem,
      "id" | "created_at" | "updated_at" | "borrowed_stock" | "available_stock"
    > & { available_stock?: number },
  ): Promise<ComponentItem> {
    if (!this.hasAuthSession() && this.isMockEnabled()) {
      const list = this.getComponents();
      const newComp: ComponentItem = {
        ...comp,
        id: crypto.randomUUID(),
        available_stock: comp.available_stock ?? comp.total_stock,
        borrowed_stock: 0,
        sku: `COMP-${crypto.randomUUID().substring(0, 4).toUpperCase()}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      list.unshift(newComp);
      localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(list));
      this.notify();
      return newComp;
    }

    // 1. Authoritative: Send to backend server first
    const created = await apiRequest("/api/components", {
      method: "POST",
      body: JSON.stringify(comp),
    });

    // 2. Commit and refresh from D1
    await this.syncWithD1(true);
    this.notify();

    const comps = this.getComponents();
    const found = comps.find((c) => c.id === created?.id || c.name === comp.name);
    return (
      found || {
        ...comp,
        id: created?.id || crypto.randomUUID(),
        available_stock: comp.available_stock ?? comp.total_stock,
        borrowed_stock: 0,
        sku: `COMP-${crypto.randomUUID().substring(0, 4).toUpperCase()}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }
    );
  }

  public async updateComponent(
    id: string,
    formData: Partial<ComponentItem>,
  ): Promise<void> {
    if (!this.hasAuthSession() && this.isMockEnabled()) {
      const list = this.getComponents();
      const idx = list.findIndex((c) => c.id === id);
      if (idx !== -1) {
        list[idx] = {
          ...list[idx],
          ...formData,
          updated_at: new Date().toISOString(),
        } as ComponentItem;
        localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(list));
      }
      this.notify();
      return;
    }

    // 1. Authoritative server update
    await apiRequest(`/api/components/${id}`, {
      method: "PUT",
      body: JSON.stringify(formData),
    });

    // 2. Commit and refresh from D1
    await this.syncWithD1(true);
    this.notify();
  }

  public async deleteComponent(id: string): Promise<void> {
    if (!this.hasAuthSession() && this.isMockEnabled()) {
      let list = this.getComponents();
      list = list.filter((c) => c.id !== id);
      localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(list));
      this.notify();
      return;
    }

    // 1. Authoritative server delete
    await apiRequest(`/api/components/${id}`, {
      method: "DELETE",
    });

    // 2. Commit and refresh from D1
    await this.syncWithD1(true);
    this.notify();
  }

  public async restockComponent(
    componentId: string,
    quantity: number,
    userId: string,
  ): Promise<void> {
    const comp = this.getComponents().find((c) => c.id === componentId);
    if (!comp) throw new Error("Component not found");

    const newTotal = comp.total_stock + quantity;
    const newAvail = comp.available_stock + quantity;

    if (!this.hasAuthSession() && this.isMockEnabled()) {
      comp.total_stock = newTotal;
      comp.available_stock = newAvail;
      comp.updated_at = new Date().toISOString();
      const comps = this.getComponents().map((c) => (c.id === componentId ? comp : c));
      localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(comps));
      this.notify();
      return;
    }

    // Authoritative server update (send mutable metadata + computed total_stock; server preserves active loans)
    await apiRequest(`/api/components/${componentId}`, {
      method: "PUT",
      body: JSON.stringify({
        name: comp.name,
        category: comp.category,
        description: comp.description,
        location: comp.location,
        cabinet: comp.cabinet,
        shelf: comp.shelf,
        unit: comp.unit,
        unit_cost: comp.unit_cost,
        total_stock: newTotal,
      }),
    });

    await this.syncWithD1(true);
    this.notify();
  }

  // --- BORROW REQUESTS ---
  public getRequests(): BorrowRequest[] {
    return this.readStoredList<BorrowRequest>(STORAGE_KEYS.REQUESTS, INITIAL_REQUESTS);
  }

  public async submitBorrowRequest(
    studentId: string,
    componentId: string,
    quantity: number,
    purpose: string,
    days: number = 14,
  ): Promise<BorrowRequest> {
    if (!this.hasAuthSession() && this.isMockEnabled()) {
      const comp = this.getComponents().find((c) => c.id === componentId);
      const student = this.getProfiles().find((p) => p.id === studentId);

      const existingReqs = this.getRequests();
      let maxNum = 0;
      existingReqs.forEach((r) => {
        if (r.request_code && r.request_code.startsWith("REQ-")) {
          const numPart = parseInt(r.request_code.substring(4), 10);
          if (!isNaN(numPart) && numPart > maxNum) {
            maxNum = numPart;
          }
        }
      });
      const reqCode = `REQ-${maxNum + 1}`;
      const newReq: BorrowRequest = {
        id: crypto.randomUUID(),
        request_code: reqCode,
        student_id: studentId,
        student_name: student?.full_name || "N/A",
        student_register_no: student?.register_number || "N/A",
        student_email: student?.email || "N/A",
        component_id: componentId,
        component_name: comp?.name || "N/A",
        component_category: comp?.category || "Others",
        component_image: comp?.image_url,
        quantity,
        purpose,
        status: "pending",
        approved_by: undefined,
        approved_by_name: "",
        rejection_reason: "",
        requested_at: new Date().toISOString(),
        approved_at: undefined,
        expected_return_at: new Date(
          Date.now() + days * 24 * 60 * 60 * 1000,
        ).toISOString(),
        return_requested_at: undefined,
        returned_at: undefined,
        return_condition: "Good / Fully Functional",
        return_description: "",
        return_missing_details: "",
        return_damaged_details: "",
        return_remarks: "",
        created_at: new Date().toISOString(),
      };

      existingReqs.unshift(newReq);
      localStorage.setItem(STORAGE_KEYS.REQUESTS, JSON.stringify(existingReqs));
      this.notify();
      return newReq;
    }

    // 1. Authoritative: Submit to backend server first
    const serverRes = await apiRequest("/api/requests/submit", {
      method: "POST",
      body: JSON.stringify({
        student_id: studentId,
        component_id: componentId,
        quantity,
        notes: purpose,
        days,
      }),
    });

    // 2. Commit and refresh authoritative datasets from D1
    await this.syncWithD1(true);
    this.notify();

    const currentReqs = this.getRequests();
    const createdReq = currentReqs.find((r) => r.id === serverRes?.id);
    if (createdReq) return createdReq;

    return {
      id: serverRes?.id || crypto.randomUUID(),
      request_code: serverRes?.request_code || serverRes?.code || "REQ-NEW",
      verification_token: serverRes?.verification_token,
      student_id: studentId,
      student_name: "",
      student_register_no: "",
      student_email: "",
      component_id: componentId,
      component_name: "",
      component_category: "",
      quantity,
      purpose,
      status: "pending",
      requested_at: new Date().toISOString(),
      expected_return_at: new Date(
        Date.now() + days * 24 * 60 * 60 * 1000,
      ).toISOString(),
      created_at: new Date().toISOString(),
    };
  }

  public async approveBorrowRequest(
    requestId: string,
    facultyId: string,
    remark?: string,
  ): Promise<BorrowRequest> {
    const requests = this.getRequests();
    const req = requests.find((r) => r.id === requestId);
    if (!req) throw new Error("Request not found");

    if (!this.hasAuthSession() && this.isMockEnabled()) {
      req.status = "approved";
      req.approved_by = facultyId;
      req.approved_at = new Date().toISOString();
      if (remark) {
        req.return_remarks = remark;
      }
      localStorage.setItem(STORAGE_KEYS.REQUESTS, JSON.stringify(requests));

      // Deduct local component stock
      const comps = this.getComponents();
      const comp = comps.find((c) => c.id === req.component_id);
      if (comp) {
        comp.available_stock = Math.max(0, comp.available_stock - req.quantity);
        comp.borrowed_stock += req.quantity;
        localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(comps));
      }
      this.notify();
      return req;
    }

    // Build PDF client-side for email attachment
    let pdfBase64 = "";
    try {
      const doc = await generateStudentReceiptPdf(req, false);
      pdfBase64 = doc.output("datauristring").split(",")[1];
    } catch (pdfErr) {
      console.warn(
        "[MockEngine] Failed to generate PDF for email attachment:",
        pdfErr,
      );
    }

    // 1. Authoritative: Send to backend server
    await apiRequest(`/api/requests/${requestId}/approve`, {
      method: "POST",
      body: JSON.stringify({
        reviewed_by: facultyId,
        notes: remark,
        pdf_base64: pdfBase64 || undefined,
      }),
    });

    // 2. Commit and refresh from D1
    await this.syncWithD1(true);
    this.notify();

    const updated = this.getRequests().find((r) => r.id === requestId);
    return updated || { ...req, status: "approved" };
  }

  public async rejectBorrowRequest(
    requestId: string,
    facultyId: string,
    reason: string,
  ): Promise<BorrowRequest> {
    const requests = this.getRequests();
    const req = requests.find((r) => r.id === requestId);
    if (!req) throw new Error("Request not found");

    if (!this.hasAuthSession() && this.isMockEnabled()) {
      req.status = "rejected";
      req.rejection_reason = reason;
      localStorage.setItem(STORAGE_KEYS.REQUESTS, JSON.stringify(requests));
      this.notify();
      return req;
    }

    // 1. Authoritative server call
    await apiRequest(`/api/requests/${requestId}/reject`, {
      method: "POST",
      body: JSON.stringify({
        reviewed_by: facultyId,
        reject_reason: reason,
      }),
    });

    // 2. Commit and refresh from D1
    await this.syncWithD1(true);
    this.notify();

    const updated = this.getRequests().find((r) => r.id === requestId);
    return updated || { ...req, status: "rejected", rejection_reason: reason };
  }

  public async requestReturnComponent(
    requestId: string,
    studentId: string,
    condition: string,
    description: string,
  ): Promise<void> {
    const requests = this.getRequests();
    const req = requests.find((r) => r.id === requestId);
    if (!req) throw new Error("Request not found");

    if (!this.hasAuthSession() && this.isMockEnabled()) {
      req.return_requested_at = new Date().toISOString();
      req.return_condition = condition;
      req.return_description = description;
      localStorage.setItem(STORAGE_KEYS.REQUESTS, JSON.stringify(requests));
      this.notify();
      return;
    }

    // 1. Authoritative server call
    await apiRequest(`/api/requests/${requestId}/return-request`, {
      method: "POST",
      body: JSON.stringify({
        student_id: studentId,
        condition,
        description,
      }),
    });

    // 2. Commit and refresh from D1
    await this.syncWithD1(true);
    this.notify();
  }

  public async processReturnComponent(
    requestId: string,
    facultyId: string,
    condition: string,
    missingDetails: string,
    damagedDetails: string,
    remarks: string,
  ): Promise<void> {
    const requests = this.getRequests();
    const req = requests.find((r) => r.id === requestId);
    if (!req) throw new Error("Request not found");

    if (!this.hasAuthSession() && this.isMockEnabled()) {
      req.status = "returned";
      req.returned_at = new Date().toISOString();
      req.return_condition = condition;
      req.return_remarks = remarks;
      req.return_missing_details = missingDetails;
      req.return_damaged_details = damagedDetails;
      localStorage.setItem(STORAGE_KEYS.REQUESTS, JSON.stringify(requests));

      // Restore stock locally
      const comps = this.getComponents();
      const comp = comps.find((c) => c.id === req.component_id);
      if (comp) {
        comp.available_stock = Math.min(
          comp.total_stock,
          comp.available_stock + req.quantity,
        );
        comp.borrowed_stock = Math.max(0, comp.borrowed_stock - req.quantity);
        localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(comps));
      }
      this.notify();
      return;
    }

    // 1. Authoritative server call
    await apiRequest(`/api/requests/${requestId}/return-process`, {
      method: "POST",
      body: JSON.stringify({
        reviewed_by: facultyId,
        status: "returned",
        condition,
        remarks,
        missing_details: missingDetails,
        damaged_details: damagedDetails,
      }),
    });

    // 2. Commit and refresh from D1
    await this.syncWithD1(true);
    this.notify();
  }

  // --- PROFILES ---
  public getProfiles(): Profile[] {
    return this.readStoredList<Profile>(STORAGE_KEYS.PROFILES, INITIAL_PROFILES);
  }

  public async addProfile(
    profile: Omit<Profile, "id" | "created_at" | "updated_at"> & {
      id?: string;
    },
    password?: string,
  ): Promise<Profile> {
    if (!this.hasAuthSession() && this.isMockEnabled()) {
      const list = this.getProfiles();
      const newProfile: Profile = {
        ...profile,
        id: profile.id || crypto.randomUUID(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as Profile;
      list.push(newProfile);
      localStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify(list));
      this.notify();
      return newProfile;
    }

    const payload = {
      ...profile,
      id: profile.id || crypto.randomUUID(),
      password: password,
    };

    await apiRequest("/api/profiles/sync", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    await this.syncWithD1(true);
    this.notify();

    const created = this.getProfiles().find((p) => p.email === profile.email);
    return (
      created || {
        ...profile,
        id: payload.id,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }
    );
  }

  public async updateProfile(
    id: string,
    formData: Partial<Profile>,
  ): Promise<void> {
    if (!this.hasAuthSession() && this.isMockEnabled()) {
      const list = this.getProfiles();
      const idx = list.findIndex((p) => p.id === id);
      if (idx !== -1) {
        list[idx] = {
          ...list[idx],
          ...formData,
          updated_at: new Date().toISOString(),
        } as Profile;
        localStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify(list));
      }
      this.notify();
      return;
    }

    await apiRequest(`/api/profiles/${id}`, {
      method: "PUT",
      body: JSON.stringify(formData),
    });
    await this.syncWithD1(true);
    this.notify();
  }

  public async deleteProfile(id: string): Promise<void> {
    if (!this.hasAuthSession() && this.isMockEnabled()) {
      let list = this.getProfiles();
      list = list.filter((p) => p.id !== id);
      localStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify(list));
      this.notify();
      return;
    }

    await apiRequest(`/api/profiles/${id}`, {
      method: "DELETE",
    });
    await this.syncWithD1(true);
    this.notify();
  }

  // --- PROCUREMENT ---
  public getPurchases(): PurchaseOrder[] {
    return this.readStoredList<PurchaseOrder>(STORAGE_KEYS.PURCHASES, []);
  }

  public async addPurchaseOrder(
    poData: Omit<
      PurchaseOrder,
      "id" | "po_number" | "status" | "purchased_at" | "created_at"
    >,
  ): Promise<PurchaseOrder> {
    if (!this.hasAuthSession() && this.isMockEnabled()) {
      const purchases = this.getPurchases();
      const poNumber = `PO-2026-${Math.floor(1000 + Math.random() * 9000)}`;
      const newPO: PurchaseOrder = {
        ...poData,
        id: crypto.randomUUID(),
        po_number: poNumber,
        status: "delivered",
        purchased_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      };
      purchases.unshift(newPO);
      localStorage.setItem(STORAGE_KEYS.PURCHASES, JSON.stringify(purchases));
      this.notify();
      return newPO;
    }

    // 1. Authoritative: Send to server first
    const res = await apiRequest("/api/purchase-orders", {
      method: "POST",
      body: JSON.stringify(poData),
    });

    // 2. Commit and refresh from D1
    await this.syncWithD1(true);
    this.notify();

    const currentPOs = this.getPurchases();
    const createdPO = currentPOs.find((p) => p.id === res?.id);
    return (
      createdPO || {
        ...poData,
        id: res?.id || crypto.randomUUID(),
        po_number: res?.po_number || "PO-NEW",
        status: "delivered",
        purchased_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      }
    );
  }

  public async updatePurchaseOrder(
    id: string,
    poData: Partial<PurchaseOrder>,
  ): Promise<void> {
    if (!this.hasAuthSession() && this.isMockEnabled()) {
      const list = this.getPurchases();
      const idx = list.findIndex((p) => p.id === id);
      if (idx !== -1) {
        list[idx] = {
          ...list[idx],
          ...poData,
          total_cost:
            (poData.quantity ?? list[idx].quantity) *
            (poData.unit_cost ?? list[idx].unit_cost),
          updated_at: new Date().toISOString(),
        } as PurchaseOrder;
        localStorage.setItem(STORAGE_KEYS.PURCHASES, JSON.stringify(list));
      }
      this.notify();
      return;
    }

    await apiRequest(`/api/purchase-orders/${id}`, {
      method: "PUT",
      body: JSON.stringify(poData),
    });
    await this.syncWithD1(true);
    this.notify();
  }

  public async deletePurchaseOrder(id: string): Promise<void> {
    if (!this.hasAuthSession() && this.isMockEnabled()) {
      const list = this.getPurchases();
      const filtered = list.filter((p) => p.id !== id);
      localStorage.setItem(STORAGE_KEYS.PURCHASES, JSON.stringify(filtered));
      this.notify();
      return;
    }

    await apiRequest(`/api/purchase-orders/${id}`, {
      method: "DELETE",
    });
    await this.syncWithD1(true);
    this.notify();
  }

  // --- SYSTEM LOGS ---
  public getLogs(): any[] {
    return this.readStoredList<any>(STORAGE_KEYS.LOGS, []);
  }

  public logActivity(
    action: string,
    entity_type: string,
    entity_id: string,
    details: any,
    severity: string = "info",
  ) {
    let user_id = "system";
    let user_name = "System";
    
    if (typeof window !== "undefined") {
      const activeUserStr = localStorage.getItem("ei_hub_active_user_profile");
      if (activeUserStr) {
        try {
          const activeUser = JSON.parse(activeUserStr);
          user_id = activeUser.id || "system";
          user_name = activeUser.full_name || activeUser.name || "System";
        } catch (e) {}
      }
    }

    apiRequest("/api/activity-logs", {
      method: "POST",
      body: JSON.stringify({
        user_id,
        user_name,
        action,
        entity_type,
        entity_id,
        details,
        severity,
      }),
    })
      .then(() => this.syncWithD1())
      .catch((err) =>
        console.error("[MockEngine] Failed to log activity on backend:", err),
      );
  }

  // --- NOTIFICATIONS ---
  public getNotifications(userId?: string): NotificationItem[] {
    const list = this.readStoredList<NotificationItem>(STORAGE_KEYS.NOTIFS, []);
    if (userId) {
      return list.filter((n: any) => n.user_id === userId);
    }
    return list;
  }

  public async markNotificationAsRead(id: string): Promise<void> {
    const data = localStorage.getItem(STORAGE_KEYS.NOTIFS);
    if (!data) return;
    let list: NotificationItem[] = [];
    try {
      const parsed = JSON.parse(data);
      list = normalizeListResponse<NotificationItem>(parsed) ?? (Array.isArray(parsed) ? parsed : []);
    } catch {
      return;
    }
    const notif = list.find((n) => n.id === id);
    if (notif) {
      notif.is_read = true;
      localStorage.setItem(STORAGE_KEYS.NOTIFS, JSON.stringify(list));
      this.notify();

      try {
        await apiRequest(`/api/notifications/${id}/read`, {
          method: "PUT",
        });
        await this.syncWithD1();
      } catch (err) {
        console.error(
          "[MockEngine] Failed to mark notification read on backend:",
          err,
        );
      }
    }
  }

  // --- STATS OVERVIEW ---

  public getSystemStats(): SystemOverviewStats {
    const profiles = this.getProfiles();
    const components = this.getComponents();
    const requests = this.getRequests();
    const purchases = this.getPurchases();

    const totalStudents = profiles.filter((p) => p.role === "student").length;
    const totalFaculty = profiles.filter((p) => p.role === "faculty").length;
    const totalAdmins = profiles.filter((p) => p.role === "admin").length;

    const availableStock = components.reduce(
      (acc, c) => acc + c.available_stock,
      0,
    );
    const borrowedStock = components.reduce(
      (acc, c) => acc + c.borrowed_stock,
      0,
    );
    const lowStockItemsCount = components.filter(
      (c) => c.available_stock > 0 && c.available_stock <= 5,
    ).length;
    const outOfStockItemsCount = components.filter(
      (c) => c.available_stock === 0,
    ).length;

    const pendingRequestsCount = requests.filter(
      (r) => r.status === "pending",
    ).length;
    const pendingReturnsCount = requests.filter(
      (r) => r.return_requested_at && r.status !== "returned",
    ).length;
    const activeLoansCount = requests.filter(
      (r) => (r.status === "approved" || r.status === "overdue") && !r.returned_at,
    ).length;

    return {
      totalUsers: profiles.length,
      totalStudents,
      totalFaculty,
      totalAdmins,
      totalComponents: components.reduce((acc, c) => acc + c.total_stock, 0),
      availableStock,
      borrowedStock,
      lowStockItemsCount,
      outOfStockItemsCount,
      pendingRequestsCount,
      pendingReturnsCount,
      activeLoansCount,
      totalPurchasesCount: purchases.length,
    };
  }
}

export const mockEngine = new MockEngine();
export const dataService = mockEngine;
export const syncEngine = mockEngine;
