import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const frontendDir = path.resolve("frontend");
const viteBin = path.resolve(frontendDir, "node_modules/vite/bin/vite.js");
const edgePath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
assert.ok(fs.existsSync(edgePath), "Microsoft Edge executable required for headless browser OCR test");

const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "eihub-ocr-edge-"));
const viteProc = spawn("node", [viteBin, "--host", "127.0.0.1", "--port", "4179", "--strictPort"], {
  cwd: frontendDir,
  stdio: ["ignore", "pipe", "pipe"],
});
let viteLogs = "";
viteProc.stdout.on("data", (d) => (viteLogs += d.toString()));
viteProc.stderr.on("data", (d) => (viteLogs += d.toString()));

let edgeProc;
try {
  // Wait for Vite dev server
  let viteReady = false;
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch("http://127.0.0.1:4179/");
      if (r.ok || r.status < 500) {
        viteReady = true;
        break;
      }
    } catch {
      // wait
    }
    await sleep(250);
  }
  assert.ok(viteReady, `Vite dev server failed to start on 4179. Logs: ${viteLogs}`);

  edgeProc = spawn(edgePath, [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--remote-debugging-port=9239",
    `--user-data-dir=${tmpProfile}`,
    "http://127.0.0.1:4179/",
  ]);

  let wsUrl = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch("http://127.0.0.1:9239/json/list")).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch {
      // wait
    }
    await sleep(250);
  }
  assert.ok(wsUrl, "Edge CDP WebSocket URL not available");

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let msgId = 1;
  const cdpCall = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = msgId++;
      const onMsg = (ev) => {
        const data = JSON.parse(String(ev.data));
        if (data.id === id) {
          ws.removeEventListener("message", onMsg);
          if (data.error) reject(new Error(data.error.message));
          else resolve(data.result);
        }
      };
      ws.addEventListener("message", onMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });

  await cdpCall("Runtime.enable");
  await cdpCall("Page.enable");
  await cdpCall("Page.navigate", { url: "http://127.0.0.1:4179/" });
  await sleep(1000);
  const evalRes = await cdpCall("Runtime.evaluate", {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const { extractPurchaseBillLocally } = await import('http://127.0.0.1:4179/src/utils/purchaseOcr.ts');

      function buildTestPdf(pageTexts) {
        const objects = [];
        const pageIds = [];
        let nextId = 4;
        for (const txt of pageTexts) {
          const cid = nextId++;
          const pid = nextId++;
          pageIds.push(pid);
          const stream = "BT\\n/F1 18 Tf\\n50 700 Td\\n(" + txt + ") Tj\\nET";
          objects[cid] = cid + " 0 obj\\n<< /Length " + stream.length + " >>\\nstream\\n" + stream + "\\nendstream\\nendobj\\n";
          objects[pid] = pid + " 0 obj\\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents " + cid + " 0 R >>\\nendobj\\n";
        }
        objects[1] = "1 0 obj\\n<< /Type /Catalog /Pages 2 0 R >>\\nendobj\\n";
        objects[2] = "2 0 obj\\n<< /Type /Pages /Kids [" + pageIds.map(i => i + " 0 R").join(" ") + "] /Count " + pageIds.length + " >>\\nendobj\\n";
        objects[3] = "3 0 obj\\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\\nendobj\\n";
        let pdf = "%PDF-1.4\\n";
        const offsets = [0];
        for (let i = 1; i < nextId; i++) { offsets[i] = pdf.length; pdf += objects[i]; }
        const xref = pdf.length;
        pdf += "xref\\n0 " + nextId + "\\n0000000000 65535 f \\n";
        for (let i = 1; i < nextId; i++) pdf += String(offsets[i]).padStart(10, "0") + " 00000 n \\n";
        pdf += "trailer\\n<< /Size " + nextId + " /Root 1 0 R >>\\nstartxref\\n" + xref + "\\n%%EOF\\n";
        return new TextEncoder().encode(pdf);
      }

      // 1. Multi-page (2-page) PDF OCR using self-hosted pdfjs-dist + tesseract.js
      const twoPagePdf = new File([buildTestPdf(["INVOICE NO INV-2026-99", "GRAND TOTAL 1500.00"])], "bill.pdf", { type: "application/pdf" });
      const pdfOut = await extractPurchaseBillLocally(twoPagePdf);

      // 2. Malformed PDF -> error
      let malformedErr = "";
      try {
        await extractPurchaseBillLocally(new File(["%PDF-1.4\\nNOT_A_VALID_PDF"], "bad.pdf", { type: "application/pdf" }));
      } catch (e) { malformedErr = e.message; }

      // 3. Empty PDF -> error
      let emptyErr = "";
      try {
        await extractPurchaseBillLocally(new File([], "empty.pdf", { type: "application/pdf" }));
      } catch (e) { emptyErr = e.message; }

      // 4. Oversized (> 5 MiB) PDF -> error
      let bigErr = "";
      try {
        await extractPurchaseBillLocally(new File([new Uint8Array(5 * 1024 * 1024 + 10)], "big.pdf", { type: "application/pdf" }));
      } catch (e) { bigErr = e.message; }

      // 5. > 5-page PDF -> error
      let pageLimitErr = "";
      try {
        await extractPurchaseBillLocally(new File([buildTestPdf(["P1", "P2", "P3", "P4", "P5", "P6"])], "six.pdf", { type: "application/pdf" }));
      } catch (e) { pageLimitErr = e.message; }

      // 6. Cancellation via AbortController
      let abortName = "";
      try {
        const ac = new AbortController();
        ac.abort();
        await extractPurchaseBillLocally(twoPagePdf, ac.signal);
      } catch (e) { abortName = e.name; }

      // 7. Image PNG OCR preserved
      const c = document.createElement("canvas");
      c.width = 400; c.height = 100;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 400, 100);
      ctx.fillStyle = "#000000"; ctx.font = "24px Arial"; ctx.fillText("INVOICE 888", 20, 60);
      const pngBlob = await new Promise(r => c.toBlob(r, "image/png"));
      const imgOut = await extractPurchaseBillLocally(new File([pngBlob], "bill.png", { type: "image/png" }));

      return {
        pdfText: pdfOut.raw_text,
        imgText: imgOut.raw_text,
        malformedErr,
        emptyErr,
        bigErr,
        pageLimitErr,
        abortName
      };
    })()`,
  });

  ws.close();
  assert.ok(!evalRes.exceptionDetails, `Browser OCR exception: ${JSON.stringify(evalRes.exceptionDetails)}`);
  const val = evalRes.result.value;
  assert.ok(val.pdfText.includes("INVOICE") && val.pdfText.includes("1500"), `Expected 2-page PDF text, got: ${val.pdfText}`);
  assert.ok(val.imgText.includes("INVOICE") || val.imgText.includes("888"), `Expected PNG OCR text, got: ${val.imgText}`);
  assert.ok(val.malformedErr.includes("Malformed"), `Unexpected malformedErr: ${val.malformedErr}`);
  assert.ok(val.emptyErr.includes("Empty"), `Unexpected emptyErr: ${val.emptyErr}`);
  assert.ok(val.bigErr.includes("5 MiB"), `Unexpected bigErr: ${val.bigErr}`);
  assert.ok(val.pageLimitErr.includes("5 pages"), `Unexpected pageLimitErr: ${val.pageLimitErr}`);
  assert.equal(val.abortName, "AbortError");

  console.log("ALL BROWSER DOM MULTI-PAGE PDF & IMAGE OCR TESTS PASSED");
} finally {
  if (edgeProc) edgeProc.kill();
  viteProc.kill();
  await sleep(300);
  try {
    fs.rmSync(tmpProfile, { recursive: true, force: true });
  } catch {
    // Ignore Windows temp lock cleanup error
  }
}
