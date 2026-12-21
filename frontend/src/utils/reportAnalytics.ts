import { BorrowRequest, ComponentItem } from "../types";
import { calculateOutstandingStockBreakdown } from "./inventoryStats";
import { formatDateOnly, formatTimestamp, parseUTCDate } from "./timestamp";

export interface ReportAnalyticsData {
  kpis: {
    totalCategories: number;
    totalComponents: number;
    availableStock: number;
    outstandingStock: number;
    returnedUnits: number;
    lowStockCount: number;
    outOfStockCount: number;
    pendingRequests: number;
    approvedRequests: number;
    rejectedRequests: number;
    totalRequests: number;
    totalBorrowTransactions: number;
    totalReturnTransactions: number;
    estimatedInventoryValue: number;
  };
  inventoryRows: Array<{
    sku: string;
    name: string;
    category: string;
    total: number;
    available: number;
    outstanding: number;
    returned: number;
    damaged: number;
    reserved: number;
    location: string;
    unitCost: number;
    totalValue: number;
  }>;
  borrowTransactions: Array<{
    txId: string;
    reqId: string;
    dateTime: string;
    studentName: string;
    rollNo: string;
    department: string;
    componentName: string;
    sku: string;
    quantity: number;
    purpose: string;
    faculty: string;
    status: string;
    remarks: string;
  }>;
  returnTransactions: Array<{
    txId: string;
    reqId: string;
    returnedDate: string;
    borrowedDate: string;
    studentName: string;
    componentName: string;
    quantity: number;
    condition: string;
    verifiedBy: string;
    remarks: string;
  }>;
  requestHistory: Array<{
    requestId: string;
    studentName: string;
    rollNo: string;
    componentName: string;
    quantity: number;
    purpose: string;
    requestedDate: string;
    approvedBy: string;
    status: string;
    remarks: string;
  }>;
  charts: {
    componentDistribution: Array<{ label: string; value: number }>;
    activeVsReturned: Array<{ label: string; value: number }>;
    monthlyRequests: Array<{ label: string; value: number }>;
    categoryRequestsUsage: Array<{ label: string; value: number }>;
    mostBorrowed: Array<{ label: string; value: number }>;
    topRequestingUsers: Array<{ label: string; value: number }>;
    leastBorrowed: Array<{ label: string; value: number }>;
    lowStockWarnings: Array<{ label: string; value: number }>;
    inventoryGrowth: Array<{ label: string; value: number }>;
    dailyTransactions7d: Array<{ label: string; value: number }>;
  };
}

const ACTIVE_LOAN_STATUSES = new Set([
  "approved",
  "active",
  "overdue",
  "partially-returned",
  "return-pending",
  "return-requested",
  "return_requested",
  "return-approved",
  "return-rejected",
]);

export function computeReportAnalytics(
  components: ComponentItem[],
  requests: BorrowRequest[],
): ReportAnalyticsData {
  const nonPartialRequests = requests.filter((r) => !r.is_partial_return_record);
  const compById = new Map(components.map((c) => [c.id, c]));

  const returnedByComp = new Map<string, number>();
  const damagedByComp = new Map<string, number>();
  const borrowedUnitsByComp = new Map<string, number>();

  for (const r of nonPartialRequests) {
    const st = (r.status || "").toLowerCase();
    const qty = Number(r.quantity ?? 0);
    if (st === "returned") {
      returnedByComp.set(r.component_id, (returnedByComp.get(r.component_id) ?? 0) + qty);
    }
    if (
      r.return_damaged_details ||
      (r.return_condition && r.return_condition.toLowerCase().includes("damaged"))
    ) {
      damagedByComp.set(r.component_id, (damagedByComp.get(r.component_id) ?? 0) + qty);
    }
    if (st !== "pending" && st !== "rejected") {
      borrowedUnitsByComp.set(
        r.component_id,
        (borrowedUnitsByComp.get(r.component_id) ?? 0) + qty,
      );
    }
  }

  const { totalOutstanding, byComponentId } = calculateOutstandingStockBreakdown(nonPartialRequests);

  const inventoryRows = components.map((c) => {
    const total = Math.max(0, Number(c.total_stock ?? 0));
    const outstanding = byComponentId.get(c.id) ?? 0;
    const available = Math.max(0, total - outstanding);
    const returned = returnedByComp.get(c.id) ?? 0;
    const damaged = damagedByComp.get(c.id) ?? 0;
    const reserved = 0;
    const unitCost = Number(c.unit_cost ?? 0);
    const location =
      [c.cabinet, c.shelf].filter(Boolean).join(", ") || "Lab Storage";

    return {
      sku: c.sku || "—",
      name: c.name || "Component",
      category: c.category || "Others",
      total,
      available,
      outstanding,
      returned,
      damaged,
      reserved,
      location,
      unitCost,
      totalValue: total * unitCost,
    };
  });

  const borrowTxSource = nonPartialRequests.filter((r) => {
    const st = (r.status || "").toLowerCase();
    return st !== "pending" && st !== "rejected";
  });

  const borrowTransactions = borrowTxSource.map((r) => {
    const comp = compById.get(r.component_id);
    return {
      txId: (r.id || "").replace(/^req_/, "").slice(0, 8).toUpperCase() || "TX",
      reqId: r.request_code || r.id.slice(0, 8),
      dateTime: r.requested_at ? formatTimestamp(r.requested_at) : "—",
      studentName: r.student_name || "N/A",
      rollNo: r.student_register_no || "N/A",
      department: r.student_department || "N/A",
      componentName: r.component_name || comp?.name || "N/A",
      sku: r.component_sku || comp?.sku || "N/A",
      quantity: Number(r.quantity ?? 0),
      purpose: (r.purpose || r.notes || "Lab Project").trim(),
      faculty: r.approved_by_name || "Lab Coordinator",
      status: (r.status || "approved").toUpperCase(),
      remarks: r.return_remarks || r.return_condition || "None",
    };
  });

  const returnTxSource = nonPartialRequests.filter(
    (r) => (r.status || "").toLowerCase() === "returned",
  );

  const returnTransactions = returnTxSource.map((r) => {
    const comp = compById.get(r.component_id);
    return {
      txId: (r.id || "").replace(/^req_/, "").slice(0, 8).toUpperCase() || "RET",
      reqId: r.request_code || r.id.slice(0, 8),
      returnedDate: r.returned_at
        ? formatDateOnly(r.returned_at)
        : r.expected_return_at
          ? formatDateOnly(r.expected_return_at)
          : "—",
      borrowedDate: r.requested_at ? formatDateOnly(r.requested_at) : "—",
      studentName: r.student_name || "N/A",
      componentName: r.component_name || comp?.name || "N/A",
      quantity: Number(r.quantity ?? 0),
      condition: r.return_condition || "Good",
      verifiedBy: r.return_reviewed_by_name || r.approved_by_name || "Lab Staff",
      remarks: r.return_remarks || "Restocked to Cabinet",
    };
  });

  const requestHistory = nonPartialRequests.map((r) => {
    const comp = compById.get(r.component_id);
    return {
      requestId: r.request_code || r.id.slice(0, 8),
      studentName: r.student_name || "N/A",
      rollNo: r.student_register_no || "N/A",
      componentName: r.component_name || comp?.name || "N/A",
      quantity: Number(r.quantity ?? 0),
      purpose: (r.purpose || r.notes || "Lab Project").trim(),
      requestedDate: r.requested_at ? formatDateOnly(r.requested_at) : "—",
      approvedBy: r.approved_by_name || "Pending",
      status: (r.status || "pending").toUpperCase(),
      remarks:
        r.rejection_reason || r.return_remarks || r.return_condition || "None",
    };
  });

  // Charts
  const catDistMap = new Map<string, number>();
  for (const c of inventoryRows) {
    catDistMap.set(c.category, (catDistMap.get(c.category) ?? 0) + c.total);
  }
  const componentDistribution = Array.from(catDistMap.entries())
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 6);

  const activeLoanCount = nonPartialRequests.filter((r) =>
    ACTIVE_LOAN_STATUSES.has((r.status || "").toLowerCase()),
  ).length;
  const activeVsReturned = [
    { label: "Active Loans", value: activeLoanCount },
    { label: "Completed Returns", value: returnTransactions.length },
  ];

  // Last 6 months dynamically from current date
  const now = new Date();
  const monthBuckets: Array<{ key: string; label: string; endTs: number }> = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const endOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = new Intl.DateTimeFormat("en-US", { month: "short" }).format(d);
    monthBuckets.push({ key, label, endTs: endOfMonth.getTime() });
  }

  const monthlyReqMap = new Map<string, number>(monthBuckets.map((m) => [m.key, 0]));
  for (const r of nonPartialRequests) {
    if (!r.requested_at) continue;
    const dt = parseUTCDate(r.requested_at);
    if (Number.isNaN(dt.getTime())) continue;
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
    if (monthlyReqMap.has(key)) {
      monthlyReqMap.set(key, (monthlyReqMap.get(key) ?? 0) + 1);
    }
  }
  const monthlyRequests = monthBuckets.map((m) => ({
    label: m.label,
    value: monthlyReqMap.get(m.key) ?? 0,
  }));

  const catReqMap = new Map<string, number>();
  for (const r of nonPartialRequests) {
    const comp = compById.get(r.component_id);
    const cat = r.component_category || comp?.category || "Others";
    catReqMap.set(cat, (catReqMap.get(cat) ?? 0) + 1);
  }
  const categoryRequestsUsage = Array.from(catReqMap.entries())
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 6);

  const mostBorrowed = components
    .map((c) => ({
      label: c.name,
      value: borrowedUnitsByComp.get(c.id) ?? 0,
    }))
    .filter((x) => x.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 5);

  const leastBorrowed = components
    .map((c) => ({
      label: c.name,
      value: borrowedUnitsByComp.get(c.id) ?? 0,
    }))
    .sort((a, b) => a.value - b.value)
    .slice(0, 5);

  const userReqMap = new Map<string, number>();
  for (const r of nonPartialRequests) {
    const name = r.student_name || "Student";
    userReqMap.set(name, (userReqMap.get(name) ?? 0) + 1);
  }
  const topRequestingUsers = Array.from(userReqMap.entries())
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 5);

  const lowStockWarnings = inventoryRows
    .filter((c) => c.available <= 5)
    .sort((a, b) => a.available - b.available)
    .slice(0, 5)
    .map((c) => ({ label: c.name, value: c.available }));

  const inventoryGrowth = monthBuckets.map((m) => {
    const count = components.filter((c) => {
      if (!c.created_at) return true;
      const dt = parseUTCDate(c.created_at);
      return Number.isNaN(dt.getTime()) || dt.getTime() <= m.endTs;
    }).length;
    return { label: m.label, value: count };
  });

  // Last 7 days dynamically from current date
  const dayBuckets: Array<{ key: string; label: string }> = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const label = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
    }).format(d);
    dayBuckets.push({ key, label });
  }
  const dailyMap = new Map<string, number>(dayBuckets.map((d) => [d.key, 0]));
  for (const r of nonPartialRequests) {
    if (!r.requested_at) continue;
    const dt = parseUTCDate(r.requested_at);
    if (Number.isNaN(dt.getTime())) continue;
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    if (dailyMap.has(key)) {
      dailyMap.set(key, (dailyMap.get(key) ?? 0) + 1);
    }
  }
  const dailyTransactions7d = dayBuckets.map((d) => ({
    label: d.label,
    value: dailyMap.get(d.key) ?? 0,
  }));

  const pendingRequests = nonPartialRequests.filter(
    (r) => (r.status || "").toLowerCase() === "pending",
  ).length;
  const approvedRequests = nonPartialRequests.filter((r) => {
    const st = (r.status || "").toLowerCase();
    return st === "approved" || st === "active";
  }).length;
  const rejectedRequests = nonPartialRequests.filter(
    (r) => (r.status || "").toLowerCase() === "rejected",
  ).length;

  const totalComponents = inventoryRows.reduce((s, r) => s + r.total, 0);
  const availableStock = inventoryRows.reduce((s, r) => s + r.available, 0);
  const outstandingStock = totalOutstanding;
  const returnedUnits = returnTransactions.reduce((s, r) => s + r.quantity, 0);
  const lowStockCount = inventoryRows.filter(
    (r) => r.available > 0 && r.available <= 5,
  ).length;
  const outOfStockCount = inventoryRows.filter((r) => r.available === 0).length;
  const estimatedInventoryValue = inventoryRows.reduce(
    (s, r) => s + r.totalValue,
    0,
  );

  return {
    kpis: {
      totalCategories: catDistMap.size,
      totalComponents,
      availableStock,
      outstandingStock,
      returnedUnits,
      lowStockCount,
      outOfStockCount,
      pendingRequests,
      approvedRequests,
      rejectedRequests,
      totalRequests: nonPartialRequests.length,
      totalBorrowTransactions: borrowTransactions.length,
      totalReturnTransactions: returnTransactions.length,
      estimatedInventoryValue,
    },
    inventoryRows,
    borrowTransactions,
    returnTransactions,
    requestHistory,
    charts: {
      componentDistribution,
      activeVsReturned,
      monthlyRequests,
      categoryRequestsUsage,
      mostBorrowed,
      topRequestingUsers,
      leastBorrowed,
      lowStockWarnings,
      inventoryGrowth,
      dailyTransactions7d,
    },
  };
}
