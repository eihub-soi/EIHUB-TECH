# EI HUB TECH — Phase 6: Inventory Consistency Audit

**Baseline Release:** `eababd0` (`main`)  
**Implementation:**
- `workers/track-a/src/inventory_audit.ts` (read-only audit module)
- `workers/track-a/src/stock_entries.ts` (exported authoritative `computeComponentBorrowedQty`)
- `workers/track-a/tests/test_inventory_consistency_audit.mjs` (isolated unit/integration tests)

---

## 1. Authoritative Stock & Borrowed Semantics

- `computeComponentBorrowedQty(appDb, componentId)` in `workers/track-a/src/stock_entries.ts` is the single authoritative borrowed-quantity calculation (counting `approved_qty - accepted_returned_qty` across active `request_items` and legacy `requests` rows).
- `total_stock - available_stock` represents `borrowed_qty + unavailable_qty` (manual holds/damaged stock). Therefore, `borrowed_qty > (total_stock - available_stock)` is an impossible over-allocation (`borrowed_qty_inconsistency`), whereas `(total_stock - available_stock) > borrowed_qty` is valid when unavailable/hold stock exists.

---

## 2. Read-Only Audit Checks Implemented

`runInventoryConsistencyAudit(appDb)` performs **zero writes** (`read_only: true`) and checks all 10 categories:

1. `negative_total_stock` (`critical`) — `components.total_stock < 0`
2. `negative_available_stock` (`critical`) — `components.available_stock < 0`
3. `available_exceeds_total` (`critical`) — `components.available_stock > components.total_stock`
4. `borrowed_qty_inconsistency` (`critical`) — `computeComponentBorrowedQty() > (total_stock - available_stock)`
5. `duplicate_stock_transaction` (`high`) — duplicate `(reference_type, reference_id, component_id, transaction_type)` with non-empty `reference_id`
6. `purchase_order_inconsistency` (`medium` / `high`) — `received` POs with 0 `purchase_order_items`, or `purchase_order_items.quantity <= 0`
7. `return_item_inconsistency` (`high`) — `return_request_items` with `return_qty <= 0` or `approved_qty > return_qty`, or `request_items.returned_qty > approved_qty`
8. `orphaned_record` (`high`) — `request_items`, `return_request_items`, or `purchase_order_items` missing parent rows
9. `invalid_component_reference` (`high`) — `request_items`, `requests`, `return_request_items`, `purchase_order_items`, or `stock_transactions` referencing missing `components.id`
10. `stock_movement_mismatch` (`medium`) — latest `stock_transactions.balance_after !== components.total_stock`

Outputs both structured JSON (`InventoryAuditReport`) and Markdown (`formatInventoryAuditMarkdown(report)`).

---

## 3. Verification Results

- `node workers/track-a/tests/test_inventory_consistency_audit.mjs`: **PASS** (verified clean inventory, boundary unavailable-stock case, all 10 defect categories, Markdown formatting, and `writeCount === 0`).
- **Audit Against Production Snapshot (`backups/ei-hub-soi-2026-12-29-pre-release.sql` in isolated local SQLite):**
  - `components_scanned`: `14`
  - `total_issues`: `0`
  - `reconciliation_status`: `clean`
  - Zero Production D1 reads or writes were performed during this audit.
