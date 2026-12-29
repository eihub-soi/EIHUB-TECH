import type { AppDB } from "./db.ts";
import { computeComponentBorrowedQty } from "./stock_entries.ts";

export type AuditSeverity = "critical" | "high" | "medium" | "low";

export type AuditCategory =
  | "negative_total_stock"
  | "negative_available_stock"
  | "available_exceeds_total"
  | "borrowed_qty_inconsistency"
  | "duplicate_stock_transaction"
  | "purchase_order_inconsistency"
  | "return_item_inconsistency"
  | "orphaned_record"
  | "invalid_component_reference"
  | "stock_movement_mismatch";

export interface InventoryAuditIssue {
  category: AuditCategory;
  severity: AuditSeverity;
  component_id: string | null;
  entity_type: string;
  entity_id: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface InventoryAuditReport {
  audited_at: string;
  read_only: true;
  reconciliation_status: "clean" | "issues_found";
  summary: {
    components_scanned: number;
    total_issues: number;
    by_severity: Record<AuditSeverity, number>;
    by_category: Record<string, number>;
  };
  issues: InventoryAuditIssue[];
}

interface ComponentRow {
  id: string;
  name: string;
  total_stock: number;
  available_stock: number;
}

/**
 * Runs a strictly read-only inventory consistency audit against D1 / AppDB.
 * Uses the authoritative computeComponentBorrowedQty() helper from stock_entries.ts.
 * Never mutates, repairs, inserts, updates, or deletes any database records.
 */
export async function runInventoryConsistencyAudit(appDb: AppDB): Promise<InventoryAuditReport> {
  const issues: InventoryAuditIssue[] = [];

  const components = await appDb
    .all<ComponentRow>("SELECT id, name, total_stock, available_stock FROM components ORDER BY id ASC")
    .catch(() => []);

  const componentMap = new Map<string, ComponentRow>();
  for (const c of components) {
    componentMap.set(c.id, c);
  }

  // 1–4. Component stock invariants & authoritative borrowed quantity check
  for (const c of components) {
    const total = Number(c.total_stock ?? 0);
    const available = Number(c.available_stock ?? 0);

    if (total < 0) {
      issues.push({
        category: "negative_total_stock",
        severity: "critical",
        component_id: c.id,
        entity_type: "component",
        entity_id: c.id,
        message: `Component '${c.name}' has negative total_stock (${total}).`,
        details: { total_stock: total, available_stock: available },
      });
    }

    if (available < 0) {
      issues.push({
        category: "negative_available_stock",
        severity: "critical",
        component_id: c.id,
        entity_type: "component",
        entity_id: c.id,
        message: `Component '${c.name}' has negative available_stock (${available}).`,
        details: { total_stock: total, available_stock: available },
      });
    }

    if (available > total) {
      issues.push({
        category: "available_exceeds_total",
        severity: "critical",
        component_id: c.id,
        entity_type: "component",
        entity_id: c.id,
        message: `Component '${c.name}' has available_stock (${available}) > total_stock (${total}).`,
        details: { total_stock: total, available_stock: available },
      });
    }

    const borrowedQty = await computeComponentBorrowedQty(appDb, c.id);
    const allocatedGap = Math.max(0, total - available);
    if (borrowedQty > allocatedGap) {
      issues.push({
        category: "borrowed_qty_inconsistency",
        severity: "critical",
        component_id: c.id,
        entity_type: "component",
        entity_id: c.id,
        message: `Component '${c.name}' has active borrowed_qty (${borrowedQty}) exceeding allocated gap (total - available = ${allocatedGap}).`,
        details: {
          total_stock: total,
          available_stock: available,
          allocated_gap: allocatedGap,
          borrowed_qty: borrowedQty,
        },
      });
    }
  }

  // 5. Duplicate stock transactions
  const dupTxRows = await appDb
    .all<{
      reference_type: string;
      reference_id: string;
      component_id: string;
      transaction_type: string;
      cnt: number;
    }>(
      `SELECT reference_type, reference_id, component_id, transaction_type, COUNT(*) AS cnt
       FROM stock_transactions
       WHERE COALESCE(reference_id, '') != ''
       GROUP BY reference_type, reference_id, component_id, transaction_type
       HAVING COUNT(*) > 1`,
    )
    .catch(() => []);

  for (const row of dupTxRows) {
    issues.push({
      category: "duplicate_stock_transaction",
      severity: "high",
      component_id: row.component_id || null,
      entity_type: "stock_transaction",
      entity_id: `${row.reference_type}:${row.reference_id}:${row.component_id}`,
      message: `Duplicate stock_transactions detected (${row.cnt}x) for ${row.reference_type} '${row.reference_id}' (${row.transaction_type}).`,
      details: {
        reference_type: row.reference_type,
        reference_id: row.reference_id,
        transaction_type: row.transaction_type,
        count: Number(row.cnt),
      },
    });
  }

  // 6. Purchase-order item inconsistencies
  const poMissingItems = await appDb
    .all<{ id: string; po_number: string; status: string }>(
      `SELECT po.id, po.po_number, po.status
       FROM purchase_orders po
       LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
       WHERE LOWER(COALESCE(po.status, '')) = 'received'
       GROUP BY po.id, po.po_number, po.status
       HAVING COUNT(poi.id) = 0`,
    )
    .catch(() => []);

  for (const po of poMissingItems) {
    issues.push({
      category: "purchase_order_inconsistency",
      severity: "medium",
      component_id: null,
      entity_type: "purchase_order",
      entity_id: po.id,
      message: `Received purchase order '${po.po_number || po.id}' has zero purchase_order_items.`,
      details: { po_number: po.po_number, status: po.status },
    });
  }

  const invalidPoiQty = await appDb
    .all<{ id: string; purchase_order_id: string; component_id: string | null; quantity: number }>(
      `SELECT id, purchase_order_id, component_id, quantity
       FROM purchase_order_items
       WHERE COALESCE(quantity, 0) <= 0`,
    )
    .catch(() => []);

  for (const poi of invalidPoiQty) {
    issues.push({
      category: "purchase_order_inconsistency",
      severity: "high",
      component_id: poi.component_id || null,
      entity_type: "purchase_order_item",
      entity_id: poi.id,
      message: `Purchase order item '${poi.id}' has non-positive quantity (${poi.quantity}).`,
      details: { purchase_order_id: poi.purchase_order_id, quantity: Number(poi.quantity) },
    });
  }

  // 7. Return item inconsistencies
  const badReturnItems = await appDb
    .all<{
      id: string;
      return_request_id: string;
      component_id: string;
      return_qty: number;
      approved_qty: number;
    }>(
      `SELECT id, return_request_id, component_id, return_qty, approved_qty
       FROM return_request_items
       WHERE COALESCE(return_qty, 0) <= 0 OR COALESCE(approved_qty, 0) > COALESCE(return_qty, 0)`,
    )
    .catch(() => []);

  for (const rri of badReturnItems) {
    issues.push({
      category: "return_item_inconsistency",
      severity: "high",
      component_id: rri.component_id || null,
      entity_type: "return_request_item",
      entity_id: rri.id,
      message: `Return item '${rri.id}' has invalid quantities (return_qty=${rri.return_qty}, approved_qty=${rri.approved_qty}).`,
      details: {
        return_request_id: rri.return_request_id,
        return_qty: Number(rri.return_qty),
        approved_qty: Number(rri.approved_qty),
      },
    });
  }

  const badReqItemReturns = await appDb
    .all<{ id: string; request_id: string; component_id: string; approved_qty: number; returned_qty: number }>(
      `SELECT id, request_id, component_id, approved_qty, returned_qty
       FROM request_items
       WHERE COALESCE(returned_qty, 0) > COALESCE(approved_qty, 0) OR COALESCE(returned_qty, 0) < 0`,
    )
    .catch(() => []);

  for (const ri of badReqItemReturns) {
    issues.push({
      category: "return_item_inconsistency",
      severity: "high",
      component_id: ri.component_id || null,
      entity_type: "request_item",
      entity_id: ri.id,
      message: `Request item '${ri.id}' has returned_qty (${ri.returned_qty}) inconsistent with approved_qty (${ri.approved_qty}).`,
      details: {
        request_id: ri.request_id,
        approved_qty: Number(ri.approved_qty),
        returned_qty: Number(ri.returned_qty),
      },
    });
  }

  // 8. Missing references & orphaned records
  const orphanChecks: Array<{
    sql: string;
    entityType: string;
    label: string;
  }> = [
    {
      sql: `SELECT ri.id, ri.component_id FROM request_items ri LEFT JOIN requests r ON r.id = ri.request_id WHERE r.id IS NULL`,
      entityType: "request_item",
      label: "request_items row without parent requests row",
    },
    {
      sql: `SELECT rri.id, rri.component_id FROM return_request_items rri LEFT JOIN return_requests rr ON rr.id = rri.return_request_id WHERE rr.id IS NULL`,
      entityType: "return_request_item",
      label: "return_request_items row without parent return_requests row",
    },
    {
      sql: `SELECT rri.id, rri.component_id FROM return_request_items rri LEFT JOIN request_items ri ON ri.id = rri.request_item_id WHERE ri.id IS NULL`,
      entityType: "return_request_item",
      label: "return_request_items row without parent request_items row",
    },
    {
      sql: `SELECT poi.id, poi.component_id FROM purchase_order_items poi LEFT JOIN purchase_orders po ON po.id = poi.purchase_order_id WHERE po.id IS NULL`,
      entityType: "purchase_order_item",
      label: "purchase_order_items row without parent purchase_orders row",
    },
  ];

  for (const check of orphanChecks) {
    const rows = await appDb.all<{ id: string; component_id?: string | null }>(check.sql).catch(() => []);
    for (const row of rows) {
      issues.push({
        category: "orphaned_record",
        severity: "high",
        component_id: row.component_id || null,
        entity_type: check.entityType,
        entity_id: row.id,
        message: `Orphaned ${check.label} (id=${row.id}).`,
      });
    }
  }

  // 9. Invalid component references
  const invalidCompQueries: Array<{ sql: string; entityType: string }> = [
    {
      sql: `SELECT ri.id, ri.component_id FROM request_items ri LEFT JOIN components c ON c.id = ri.component_id WHERE COALESCE(ri.component_id, '') != '' AND c.id IS NULL`,
      entityType: "request_item",
    },
    {
      sql: `SELECT r.id, r.component_id FROM requests r LEFT JOIN components c ON c.id = r.component_id WHERE COALESCE(r.component_id, '') != '' AND c.id IS NULL`,
      entityType: "request",
    },
    {
      sql: `SELECT rri.id, rri.component_id FROM return_request_items rri LEFT JOIN components c ON c.id = rri.component_id WHERE COALESCE(rri.component_id, '') != '' AND c.id IS NULL`,
      entityType: "return_request_item",
    },
    {
      sql: `SELECT poi.id, poi.component_id FROM purchase_order_items poi LEFT JOIN components c ON c.id = poi.component_id WHERE COALESCE(poi.component_id, '') != '' AND c.id IS NULL`,
      entityType: "purchase_order_item",
    },
    {
      sql: `SELECT st.id, st.component_id FROM stock_transactions st LEFT JOIN components c ON c.id = st.component_id WHERE COALESCE(st.component_id, '') != '' AND c.id IS NULL`,
      entityType: "stock_transaction",
    },
  ];

  for (const q of invalidCompQueries) {
    const rows = await appDb.all<{ id: string; component_id: string }>(q.sql).catch(() => []);
    for (const row of rows) {
      issues.push({
        category: "invalid_component_reference",
        severity: "high",
        component_id: row.component_id,
        entity_type: q.entityType,
        entity_id: row.id,
        message: `${q.entityType} '${row.id}' references missing component '${row.component_id}'.`,
      });
    }
  }

  // 10. Stock movements vs current total_stock (for components with stock_transactions)
  const latestTxRows = await appDb
    .all<{ component_id: string; balance_after: number; created_at: string; id: string }>(
      `SELECT st.component_id, st.balance_after, st.created_at, st.id
       FROM stock_transactions st
       INNER JOIN (
         SELECT component_id, MAX(created_at) AS max_created
         FROM stock_transactions
         GROUP BY component_id
       ) latest ON latest.component_id = st.component_id AND latest.max_created = st.created_at
       ORDER BY st.created_at ASC, st.rowid ASC`,
    )
    .catch(() => []);

  const latestByComp = new Map<string, { balance_after: number; id: string }>();
  for (const row of latestTxRows) {
    latestByComp.set(row.component_id, {
      balance_after: Number(row.balance_after ?? 0),
      id: row.id,
    });
  }

  for (const [compId, latest] of latestByComp.entries()) {
    const comp = componentMap.get(compId);
    if (!comp) continue;
    const total = Number(comp.total_stock ?? 0);
    if (latest.balance_after !== total) {
      issues.push({
        category: "stock_movement_mismatch",
        severity: "medium",
        component_id: compId,
        entity_type: "stock_transaction",
        entity_id: latest.id,
        message: `Latest stock_transaction balance_after (${latest.balance_after}) does not match component '${comp.name}' total_stock (${total}).`,
        details: {
          latest_balance_after: latest.balance_after,
          current_total_stock: total,
        },
      });
    }
  }

  const bySeverity: Record<AuditSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  const byCategory: Record<string, number> = {};
  for (const issue of issues) {
    bySeverity[issue.severity] += 1;
    byCategory[issue.category] = (byCategory[issue.category] || 0) + 1;
  }

  return {
    audited_at: new Date().toISOString(),
    read_only: true,
    reconciliation_status: issues.length === 0 ? "clean" : "issues_found",
    summary: {
      components_scanned: components.length,
      total_issues: issues.length,
      by_severity: bySeverity,
      by_category: byCategory,
    },
    issues,
  };
}

export function formatInventoryAuditMarkdown(report: InventoryAuditReport): string {
  const lines: string[] = [
    "# Inventory Consistency Audit Report",
    "",
    `- **Audited At (UTC):** ${report.audited_at}`,
    `- **Mode:** Read-Only (${report.read_only})`,
    `- **Reconciliation Status:** ${report.reconciliation_status.toUpperCase()}`,
    `- **Components Scanned:** ${report.summary.components_scanned}`,
    `- **Total Issues:** ${report.summary.total_issues} (critical=${report.summary.by_severity.critical}, high=${report.summary.by_severity.high}, medium=${report.summary.by_severity.medium}, low=${report.summary.by_severity.low})`,
    "",
  ];

  if (report.issues.length === 0) {
    lines.push("No inventory consistency discrepancies were detected.");
    return lines.join("\n");
  }

  lines.push("## Issues Detected", "");
  lines.push("| Severity | Category | Component ID | Entity | Message |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const i of report.issues) {
    lines.push(
      `| ${i.severity} | \`${i.category}\` | \`${i.component_id || "-"}\` | \`${i.entity_type}:${i.entity_id}\` | ${i.message.replace(/\|/g, "\\|")} |`,
    );
  }
  return lines.join("\n");
}
