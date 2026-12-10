import { pathToFileURL } from "node:url";

const SAFE_VALUE_RE = /^[a-zA-Z0-9_@.-]+$/;

function assertSafeValue(name, value) {
  if (typeof value !== "string" || value.length === 0 || !SAFE_VALUE_RE.test(value)) {
    throw new Error(`Invalid or unsafe cleanup marker for ${name}`);
  }
  return value;
}

/**
 * Builds tenant-scoped, schema-verified D1 cleanup and verification SQL
 * for Gate B7a synthetic probe markers.
 */
export function buildGateB7aCleanupQueries(markers, tenantHost = "staging-eihub.test") {
  if (!markers || typeof markers !== "object" || Array.isArray(markers)) {
    throw new Error("cleanupMarkers object is required");
  }

  const safeHost = assertSafeValue("tenantHost", tenantHost);
  const tenantSubquery = `SELECT tenant_id FROM tenant_domains WHERE hostname = '${safeHost}' LIMIT 1`;

  const reqId = markers.reqId ? assertSafeValue("reqId", markers.reqId) : null;
  const compId = markers.compId ? assertSafeValue("compId", markers.compId) : null;
  const probePoNumber = markers.probePoNumber ? assertSafeValue("probePoNumber", markers.probePoNumber) : null;
  const probeCompName = markers.probeCompName ? assertSafeValue("probeCompName", markers.probeCompName) : null;
  const probeEmail = markers.probeEmail ? assertSafeValue("probeEmail", markers.probeEmail) : null;

  const deleteStatements = [];

  if (reqId) {
    deleteStatements.push(
      `DELETE FROM requests WHERE tenant_id = (${tenantSubquery}) AND id = '${reqId}';`,
    );
  }
  if (probePoNumber) {
    deleteStatements.push(
      `DELETE FROM purchase_orders WHERE tenant_id = (${tenantSubquery}) AND po_number = '${probePoNumber}';`,
    );
  }
  if (compId || probeCompName) {
    const compPredicates = [];
    if (compId) compPredicates.push(`id = '${compId}'`);
    if (probeCompName) compPredicates.push(`name = '${probeCompName}'`);
    deleteStatements.push(
      `DELETE FROM components WHERE tenant_id = (${tenantSubquery}) AND (${compPredicates.join(" OR ")});`,
    );
  }
  if (probeEmail) {
    deleteStatements.push(
      `DELETE FROM otp_verifications WHERE tenant_id = (${tenantSubquery}) AND email = '${probeEmail}';`,
    );
    deleteStatements.push(
      `DELETE FROM email_logs WHERE tenant_id = (${tenantSubquery}) AND recipient_email = '${probeEmail}';`,
    );
  }

  const auditIds = [compId, reqId].filter(Boolean);
  if (auditIds.length > 0) {
    const inList = auditIds.map((id) => `'${id}'`).join(", ");
    deleteStatements.push(
      `DELETE FROM audit_logs WHERE tenant_id = (${tenantSubquery}) AND entity_id IN (${inList});`,
    );
  }

  const verifyParts = [
    reqId
      ? `(SELECT COUNT(*) FROM requests WHERE tenant_id = (${tenantSubquery}) AND id = '${reqId}') AS rem_req`
      : `0 AS rem_req`,
    probePoNumber
      ? `(SELECT COUNT(*) FROM purchase_orders WHERE tenant_id = (${tenantSubquery}) AND po_number = '${probePoNumber}') AS rem_po`
      : `0 AS rem_po`,
    compId || probeCompName
      ? `(SELECT COUNT(*) FROM components WHERE tenant_id = (${tenantSubquery}) AND (${[
          compId ? `id = '${compId}'` : null,
          probeCompName ? `name = '${probeCompName}'` : null,
        ]
          .filter(Boolean)
          .join(" OR ")})) AS rem_comp`
      : `0 AS rem_comp`,
    probeEmail
      ? `(SELECT COUNT(*) FROM otp_verifications WHERE tenant_id = (${tenantSubquery}) AND email = '${probeEmail}') AS rem_otp`
      : `0 AS rem_otp`,
    probeEmail
      ? `(SELECT COUNT(*) FROM email_logs WHERE tenant_id = (${tenantSubquery}) AND recipient_email = '${probeEmail}') AS rem_email`
      : `0 AS rem_email`,
    auditIds.length > 0
      ? `(SELECT COUNT(*) FROM audit_logs WHERE tenant_id = (${tenantSubquery}) AND entity_id IN (${auditIds
          .map((id) => `'${id}'`)
          .join(", ")})) AS rem_audit`
      : `0 AS rem_audit`,
  ];

  return {
    sql: deleteStatements.join(" "),
    verifySql: `SELECT ${verifyParts.join(", ")};`,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const input = Buffer.concat(chunks).toString("utf8").trim();
  const markers = JSON.parse(input);
  process.stdout.write(JSON.stringify(buildGateB7aCleanupQueries(markers)));
}
