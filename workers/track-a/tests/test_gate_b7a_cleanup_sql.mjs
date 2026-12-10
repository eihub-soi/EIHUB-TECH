import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { buildGateB7aCleanupQueries } from "../scripts/gate_b7a_cleanup.mjs";

const trackADir = path.resolve(import.meta.dirname, "..");

function createDisposableDb() {
  const db = new DatabaseSync(":memory:");
  for (const file of [
    "migrations/0001_track_a_local_schema.sql",
    "migrations/0002_track_a_synthetic_seed.sql",
    "migrations/0003_local_account_deletion_columns.sql",
  ]) {
    const sql = fs.readFileSync(path.join(trackADir, file), "utf8");
    db.exec(sql);
  }
  return db;
}

const markers = {
  compId: "comp_probe_123",
  reqId: "req_probe_456",
  probeEmail: "b7a-probe-run1@kgkite.ac.in",
  probePoNumber: "PO-B7A-run1",
  probeCompName: "B7A-Probe-Comp-run1",
};

// 1. SQL generation & schema/column checks
{
  const { sql, verifySql } = buildGateB7aCleanupQueries(markers);
  assert.ok(sql.includes("recipient_email = 'b7a-probe-run1@kgkite.ac.in'"), "email_logs must use recipient_email");
  assert.ok(!/\brecipient\s*=/.test(sql), "cleanup SQL must not reference nonexistent email_logs.recipient column");
  assert.ok(verifySql.includes("rem_email"), "verifySql must check email_logs");
  assert.ok(verifySql.includes("rem_audit"), "verifySql must check audit_logs");
}

// 2. Disposable local DB execution + tenant-scoping + non-test preservation
{
  const db = createDisposableDb();
  const now = "2026-12-09T00:00:00Z";

  // Target tenant synthetic test rows (should be deleted)
  db.exec(`
    INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at, updated_at)
    VALUES ('${markers.compId}', 'tenant_kgisl_eihub', '${markers.probeCompName}', 'Probe', 5, 5, '${now}', '${now}');

    INSERT INTO requests (id, tenant_id, student_id, component_id, quantity, status, created_at, updated_at)
    VALUES ('${markers.reqId}', 'tenant_kgisl_eihub', 'prof_student1', '${markers.compId}', 1, 'returned', '${now}', '${now}');

    INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, status, total_amount, created_at, updated_at)
    VALUES ('po_probe_1', 'tenant_kgisl_eihub', '${markers.probePoNumber}', 'Probe Supplier', 'received', 100, '${now}', '${now}');

    INSERT INTO otp_verifications (id, tenant_id, email, otp_hash, expires_at, created_at)
    VALUES ('otp_probe_1', 'tenant_kgisl_eihub', '${markers.probeEmail}', 'hash1', '${now}', '${now}');

    INSERT INTO email_logs (id, tenant_id, recipient_email, subject, template_type, status, created_at)
    VALUES ('mail_probe_1', 'tenant_kgisl_eihub', '${markers.probeEmail}', 'OTP', 'otp', 'suppressed', '${now}');

    INSERT INTO audit_logs (id, tenant_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES
      ('aud_probe_1', 'tenant_kgisl_eihub', 'prof_admin', 'component.create', 'component', '${markers.compId}', '${now}'),
      ('aud_probe_2', 'tenant_kgisl_eihub', 'prof_student1', 'request.submit', 'request', '${markers.reqId}', '${now}');
  `);

  // Non-test rows in the SAME tenant (must NOT be deleted)
  db.exec(`
    INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, status, total_amount, created_at, updated_at)
    VALUES ('po_real_1', 'tenant_kgisl_eihub', 'PO-REAL-001', 'Real Supplier', 'received', 500, '${now}', '${now}');

    INSERT INTO otp_verifications (id, tenant_id, email, otp_hash, expires_at, created_at)
    VALUES ('otp_real_1', 'tenant_kgisl_eihub', 'student1@synthetic.local', 'hash_real', '${now}', '${now}');

    INSERT INTO email_logs (id, tenant_id, recipient_email, subject, template_type, status, created_at)
    VALUES ('mail_real_1', 'tenant_kgisl_eihub', 'student1@synthetic.local', 'Real Mail', 'notification', 'sent', '${now}');

    INSERT INTO audit_logs (id, tenant_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES ('aud_real_1', 'tenant_kgisl_eihub', 'prof_admin', 'component.create', 'component', 'comp_esp32', '${now}');
  `);

  // Decoy rows in ANOTHER tenant with identical non-PK markers (must NOT be deleted)
  db.exec(`
    INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at, updated_at)
    VALUES ('comp_other_decoy', 'tenant_other_lab', '${markers.probeCompName}', 'Probe', 5, 5, '${now}', '${now}');

    INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, status, total_amount, created_at, updated_at)
    VALUES ('po_other_decoy', 'tenant_other_lab', '${markers.probePoNumber}', 'Other Supplier', 'received', 100, '${now}', '${now}');

    INSERT INTO otp_verifications (id, tenant_id, email, otp_hash, expires_at, created_at)
    VALUES ('otp_other_decoy', 'tenant_other_lab', '${markers.probeEmail}', 'hash_other', '${now}', '${now}');

    INSERT INTO email_logs (id, tenant_id, recipient_email, subject, template_type, status, created_at)
    VALUES ('mail_other_decoy', 'tenant_other_lab', '${markers.probeEmail}', 'Other Mail', 'otp', 'sent', '${now}');

    INSERT INTO audit_logs (id, tenant_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES ('aud_other_decoy', 'tenant_other_lab', 'prof_other_admin', 'component.create', 'component', '${markers.compId}', '${now}');
  `);

  const { sql, verifySql } = buildGateB7aCleanupQueries(markers);
  db.exec(sql);

  const rem = db.prepare(verifySql).get();
  assert.deepEqual(
    { ...rem },
    { rem_req: 0, rem_po: 0, rem_comp: 0, rem_otp: 0, rem_email: 0, rem_audit: 0 },
    "All synthetic Gate B7a rows in target tenant must be deleted",
  );

  // Verify unrelated same-tenant rows preserved
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM components WHERE id = 'comp_esp32'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM requests WHERE id IN ('req_k1', 'req_k2')").get().c, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM purchase_orders WHERE id = 'po_real_1'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM otp_verifications WHERE id = 'otp_real_1'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM email_logs WHERE id = 'mail_real_1'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE id = 'aud_real_1'").get().c, 1);

  // Verify other-tenant decoy rows preserved
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM components WHERE id = 'comp_other_decoy'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM purchase_orders WHERE id = 'po_other_decoy'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM otp_verifications WHERE id = 'otp_other_decoy'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM email_logs WHERE id = 'mail_other_decoy'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE id = 'aud_other_decoy'").get().c, 1);

  db.close();
}

// 3. Partial markers & injection-safety checks
{
  const db = createDisposableDb();
  const { sql, verifySql } = buildGateB7aCleanupQueries({
    compId: null,
    reqId: null,
    probeEmail: "b7a-probe-partial@kgkite.ac.in",
    probePoNumber: null,
    probeCompName: null,
  });
  db.exec(sql);
  const rem = db.prepare(verifySql).get();
  assert.deepEqual({ ...rem }, { rem_req: 0, rem_po: 0, rem_comp: 0, rem_otp: 0, rem_email: 0, rem_audit: 0 });
  db.close();

  assert.throws(() => buildGateB7aCleanupQueries({ ...markers, probeEmail: "a@b.com'; DROP TABLE requests;--" }));
  assert.throws(() => buildGateB7aCleanupQueries([]));
  assert.throws(() => buildGateB7aCleanupQueries(markers, ""));
  assert.throws(() => buildGateB7aCleanupQueries(markers, "staging';--"));
}

// 4. CLI mode smoke check (matches launch_gate_b7a_live_tests.ps1 invocation)
{
  const cli = spawnSync("node", [path.join(trackADir, "scripts/gate_b7a_cleanup.mjs")], {
    input: JSON.stringify(markers),
    encoding: "utf8",
  });
  assert.equal(cli.status, 0, cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.ok(parsed.sql.includes("recipient_email"));
  assert.ok(parsed.verifySql.includes("rem_email"));
}

console.log("PASS: Gate B7a cleanup SQL schema alignment, tenant isolation, and regression tests");
