import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, "..");
const PORT = 4181;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const SCREENSHOT_DIR = path.resolve("C:/Users/sunda/.gemini/antigravity/brain/20be14ef-2e60-452a-b6ab-c2f2bbc205db/scratch");
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const envTestLocalPath = path.join(frontendDir, ".env.test.local");
fs.writeFileSync(envTestLocalPath, "VITE_ENABLE_MOCK_ENGINE=true\nVITE_FIREBASE_API_KEY=\nVITE_FIREBASE_PROJECT_ID=\nVITE_API_BASE_URL=\n", "utf8");

const server = spawn(
  process.platform === "win32" ? "npx.cmd" : "npx",
  ["vite", "--mode", "test", "--port", String(PORT), "--host", "127.0.0.1"],
  {
    cwd: frontendDir,
    stdio: ["ignore", "pipe", "pipe"],
    shell: true,
    env: { ...process.env, VITE_ENABLE_MOCK_ENGINE: "true" },
  },
);

async function waitForServer(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Vite dev server failed to start in time");
}

const SEVEN_ITEMS = [
  { name: "MB 102 BREAD BOARD", category: "Prototyping", hsn_code: "8534", quantity: 1, unit: "pcs", unit_cost: 67, total_cost: 67 },
  { name: "M-M JUMPER", category: "Connectors", hsn_code: "8544", quantity: 40, unit: "pcs", unit_cost: 1.5, total_cost: 60 },
  { name: "BUZZER 5V", category: "Audio", hsn_code: "8518", quantity: 1, unit: "pcs", unit_cost: 15, total_cost: 15 },
  { name: "BIG PUSH BUTTON SWITCH WITH CAP - 1 PIECE", category: "Switches", hsn_code: "8536", quantity: 2, unit: "pcs", unit_cost: 8, total_cost: 16 },
  { name: "ESP32 WROOM - WIFI MODULE (38 PIN)", category: "Microcontrollers", hsn_code: "8542", quantity: 1, unit: "pcs", unit_cost: 365, total_cost: 365 },
  { name: "16*2 LCD WITH I2C", category: "Displays", hsn_code: "8531", quantity: 1, unit: "pcs", unit_cost: 175, total_cost: 175 },
  { name: "330 OHM RESISTOR", category: "Passives", hsn_code: "8533", quantity: 8, unit: "pcs", unit_cost: 0.25, total_cost: 2 },
];

try {
  await waitForServer(BASE_URL);
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    // Seed Admin session in localStorage before loading app
    await page.addInitScript(() => {
      const adminProfile = {
        id: "p_adm_test",
        firebase_uid: "uid_adm_test",
        email: "admin@kgkite.ac.in",
        full_name: "Admin Test",
        role: "admin",
        is_active: true,
      };
      localStorage.setItem("ei_hub_active_user_id", adminProfile.id);
      localStorage.setItem("ei_hub_active_user_profile", JSON.stringify(adminProfile));
      localStorage.setItem("ei_hub_auth_token", "mock-admin-token");
      localStorage.setItem("d1_auth_session", JSON.stringify({
        access_token: "mock-admin-token",
        user: { id: adminProfile.id, email: adminProfile.email },
      }));
    });

    // Stateful API mock for /api/imports/* and /api/purchase-orders*
    let storedPo = {
      id: "po_seven_test",
      po_number: "5689",
      supplier_name: "MAJESTRONICZ COIMBATORE",
      component_id: "comp_1",
      component_name: SEVEN_ITEMS[0].name,
      component_category: SEVEN_ITEMS[0].category,
      quantity: 54,
      unit_cost: 67,
      total_cost: 700,
      purchased_by: "p_adm_test",
      purchased_by_name: "Admin Test",
      status: "received",
      purchased_at: "2026-01-19",
      created_at: "2026-01-19T10:00:00Z",
      line_items: SEVEN_ITEMS.map((it, idx) => ({
        id: `poi_7_${idx + 1}`,
        purchase_order_id: "po_seven_test",
        po_number: "5689",
        line_index: idx + 1,
        component_id: `comp_${idx + 1}`,
        component_name: it.name,
        component_category: it.category,
        hsn_code: it.hsn_code,
        quantity: it.quantity,
        unit: it.unit,
        unit_cost: it.unit_cost,
        total_cost: it.total_cost,
        location: "Rack A",
      })),
    };

    await context.route((url) => url.pathname.startsWith("/api/"), async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const p = url.pathname;
      if (p === "/api/auth/me" || p === "/api/profiles/me") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "p_adm_test",
            firebase_uid: "uid_adm_test",
            email: "admin@kgkite.ac.in",
            full_name: "Admin Test",
            role: "admin",
            is_active: true,
          }),
        });
      }
      if (p === "/api/components") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: [
              { id: "comp_1", name: "MB 102 BREAD BOARD", category: "Prototyping", total_stock: 5, available_stock: 5, unit: "pcs" },
              { id: "comp_5", name: "ESP32 WROOM - WIFI MODULE (38 PIN)", category: "Microcontrollers", total_stock: 10, available_stock: 10, unit: "pcs" },
            ],
          }),
        });
      }
      if (p === "/api/imports/purchase/verify" && req.method() === "POST") {
        const body = JSON.parse(req.postData() || "{}");
        const items = Array.isArray(body.line_items) ? body.line_items : [];
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            line_items: items.map((it, idx) => ({
              ...it,
              matched_component_id: idx === 0 ? "comp_1" : null,
              possible_match: idx === 1 ? { id: "comp_5", name: "ESP32 WROOM - WIFI MODULE (38 PIN)", similarity: 72 } : null,
              status: idx === 0 ? "✓ VERIFIED EXISTING" : idx === 1 ? "⚠ POSSIBLE MATCH (72%)" : "✓ VERIFIED NEW",
              old_stock: idx === 0 ? 5 : 0,
              new_stock: idx === 0 ? 5 + Number(it.quantity || 0) : Number(it.quantity || 0),
            })),
          }),
        });
      }
      if (p === "/api/imports/purchase/confirm" && req.method() === "POST") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ status: "success", po_id: storedPo.id, po_number: storedPo.po_number, items_count: 7 }),
        });
      }
      if (p === "/api/purchase-orders" && req.method() === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ items: [storedPo], total: 1 }),
        });
      }
      if (p === `/api/purchase-orders/${storedPo.id}` && req.method() === "PUT") {
        const body = JSON.parse(req.postData() || "{}");
        if (Array.isArray(body.line_items)) {
          for (const upd of body.line_items) {
            const target = storedPo.line_items.find((li) => li.id === upd.id);
            if (target) {
              target.quantity = Number(upd.quantity ?? target.quantity);
              target.unit_cost = Number(upd.unit_cost ?? target.unit_cost);
              target.total_cost = Number((target.quantity * target.unit_cost).toFixed(2));
            }
          }
          storedPo.quantity = storedPo.line_items.reduce((s, li) => s + li.quantity, 0);
          storedPo.total_cost = Number(storedPo.line_items.reduce((s, li) => s + li.total_cost, 0).toFixed(2));
        }
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...storedPo, updated: true }) });
      }
      if (p === "/api/imports/history" && req.method() === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: [
              {
                id: "log_bulk_7",
                import_type: "components",
                filename: "lab_kit_7.xlsx",
                batch_ref: "imp_7items",
                actor_name: "Admin Test",
                distinct_components: 7,
                total_quantity: 54,
                status: "committed",
                created_at: "2026-01-19T10:00:00Z",
              },
            ],
          }),
        });
      }
      if (p === "/api/imports/history/log_bulk_7" && req.method() === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            batch: {
              id: "log_bulk_7",
              import_type: "components",
              filename: "lab_kit_7.xlsx",
              batch_ref: "imp_7items",
              actor_name: "Admin Test",
              distinct_components: 7,
              total_quantity: 54,
              status: "committed",
              created_at: "2026-01-19T10:00:00Z",
            },
            items: SEVEN_ITEMS.map((it, idx) => ({
              id: `iji_${idx + 1}`,
              row_number: idx + 1,
              source_ref: `Sheet1!Row${idx + 2}`,
              component_name: it.name,
              category: it.category,
              hsn_code: it.hsn_code,
              quantity_added: it.quantity,
              unit: it.unit,
              unit_cost: null,
              previous_stock: 0,
              new_stock: it.quantity,
            })),
            legacy_items_unavailable: false,
          }),
        });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) });
    });

    // 1. Open Smart Purchase Bill (OCR)
    page.on("pageerror", (err) => console.error("PAGEERROR:", err.message));
    await page.goto(`${BASE_URL}/admin/imports?tab=ocr`, { waitUntil: "networkidle" });
    console.log("CURRENT_URL:", page.url());

    // Generate a 7-item digital PDF in browser and upload it via file input
    const pdfBase64 = await page.evaluate(async () => {
      const { jsPDF } = await import("/node_modules/jspdf/dist/jspdf.es.min.js");
      const doc = new jsPDF();
      doc.setFontSize(11);
      doc.text("MAJESTRONICZ COIMBATORE", 15, 18);
      doc.text("GSTIN: 33ABZFM5739L1ZD", 15, 25);
      doc.text("Invoice No: 5689", 15, 32);
      doc.text("Date: 19-01-2026", 15, 39);
      doc.text("Sl.No  Description  Qty  Unit  Rate  Amount", 15, 52);
      doc.text("1  MB 102 BREAD BOARD  1  Pcs  67.00  67.00", 15, 62);
      doc.text("2  M-M JUMPER  40  Pcs  1.50  60.00", 15, 72);
      doc.text("3  BUZZER 5V  1  Pcs  15.00  15.00", 15, 82);
      doc.text("4  BIG PUSH BUTTON SWITCH WITH CAP - 1 PIECE  2  Pcs  8.00  16.00", 15, 92);
      doc.text("5  ESP32 WROOM - WIFI MODULE (38 PIN)  1  Pcs  365.00  365.00", 15, 102);
      doc.text("6  16*2 LCD WITH I2C  1  Pcs  175.00  175.00", 15, 112);
      doc.text("7  330 OHM RESISTOR  8  Pcs  0.25  2.00", 15, 122);
      doc.text("Grand Total: 700.00", 15, 138);
      const dataUri = doc.output("datauristring");
      return dataUri.split(",")[1];
    });

    const tmpPdfPath = path.join(SCREENSHOT_DIR, "test-7-items.pdf");
    fs.writeFileSync(tmpPdfPath, Buffer.from(pdfBase64, "base64"));

    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles(tmpPdfPath);

    // Wait for Extracted Line Items list to render all 7 rows
    await page.locator('[data-testid="extracted-line-items-list"]').waitFor({ timeout: 25000 });
    await page.locator('[data-testid="line-item-row-7"]').waitFor({ timeout: 15000 });

    // Verify all 7 rows & Master Matching controls are visible without horizontal page overflow across 6 viewports
    const viewports = [
      { width: 1920, height: 1080 },
      { width: 1440, height: 900 },
      { width: 1366, height: 768 },
      { width: 1024, height: 768 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);
      const overflow = await page.evaluate(() => {
        const main = document.getElementById("main-content");
        const list = document.querySelector('[data-testid="extracted-line-items-list"]');
        return {
          mainScrollWidth: main ? main.scrollWidth : document.documentElement.scrollWidth,
          mainClientWidth: main ? main.clientWidth : window.innerWidth,
          listScrollWidth: list ? list.scrollWidth : 0,
          listClientWidth: list ? list.clientWidth : 0,
        };
      });
      assert.ok(
        overflow.mainScrollWidth <= overflow.mainClientWidth + 2,
        `Main content overflow at ${vp.width}px: scrollWidth=${overflow.mainScrollWidth} > clientWidth=${overflow.mainClientWidth}`,
      );
      assert.ok(
        overflow.listScrollWidth <= overflow.listClientWidth + 2,
        `Line items list overflow at ${vp.width}px: scrollWidth=${overflow.listScrollWidth} > clientWidth=${overflow.listClientWidth}`,
      );

      // Verify Row 1 & Row 7 name input and Master Matching select are visible
      const r1Name = page.getByLabel("Row 1 Component Name");
      const r7Name = page.getByLabel("Row 7 Component Name");
      const r1Match = page.getByLabel("Row 1 Match existing component");
      assert.ok(await r1Name.isVisible(), `Row 1 name must be visible at ${vp.width}px`);
      assert.ok(await r7Name.isVisible(), `Row 7 name must be visible at ${vp.width}px`);
      assert.ok(await r1Match.isVisible(), `Row 1 Master Matching must be visible at ${vp.width}px`);

      if (vp.width === 1440) {
        await page.locator('[data-testid="extracted-line-items-list"]').scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, "ocr-verify-desktop-1440.png"), fullPage: false });
      }
      if (vp.width === 390) {
        await page.keyboard.press("Escape");
        await page.locator('[data-testid="extracted-line-items-list"]').scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, "ocr-verify-mobile-390.png"), fullPage: false });
      }
    }

    // 2. Test Import History (Bulk 7-item batch -> 1 parent row -> View modal shows all 7 items)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Import History" }).click();
    await page.getByText("lab_kit_7.xlsx").waitFor({ timeout: 10000 });
    await page.locator("table").getByRole("button", { name: "View" }).first().click();
    await page.getByRole("dialog", { name: "Import Batch Details" }).waitFor({ timeout: 10000 });
    await page.getByText("330 OHM RESISTOR").waitFor({ timeout: 5000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "import-history-view-desktop.png"), fullPage: false });

    console.log("PLAYWRIGHT_RESPONSIVE_AND_7_ITEM_ACCEPTANCE_PASSED");
  } finally {
    await browser.close();
  }
} finally {
  server.kill();
  try { fs.unlinkSync(envTestLocalPath); } catch {}
}
process.exit(0);
