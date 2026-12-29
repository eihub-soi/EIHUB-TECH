import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const profileSrc = fs.readFileSync(path.join(__dirname, "pages/student/StudentProfile.tsx"), "utf8");
const routesSrc = fs.readFileSync(path.join(__dirname, "routes/AppRoutes.tsx"), "utf8");

// 1. All 3 roles share StudentProfile on path="profile"
const profileRoutes = routesSrc.match(/<Route\s+path="profile"\s+element=\{<StudentProfile\s*\/>\}\s*\/>/g) || [];
assert.equal(profileRoutes.length, 3, "Student, Faculty, and Admin must all route to StudentProfile");

// 2. Removed UI content must not exist anywhere in StudentProfile
for (const forbidden of [
  "Privacy &amp; Personal Data",
  "Privacy & Personal Data",
  "Download a JSON copy of your profile",
  "Privacy Policy",
  "Export My Data",
  "Delete Account",
  "Delete My Account",
  "Permanently Delete Account",
  "Confirm Permanent Account Deletion",
  "/api/profiles/me/export",
  "/api/profiles/me/delete",
  "handleExportMyData",
  "handleDeleteMyAccount",
  "showDeleteConfirm",
  "useNavigate",
  "Download",
  "ExternalLink",
  "Trash2",
]) {
  assert.equal(profileSrc.includes(forbidden), false, `Removed item still present in StudentProfile.tsx: ${forbidden}`);
}

// 3. All required profile information must remain intact
for (const required of [
  "Student Profile",
  "Faculty Profile",
  "Administrator Profile",
  "Email Address",
  "Mobile Number",
  "Username",
  "Role",
  "Department",
  "Institution / College",
  "Account Status",
  "Register Number",
  "Roll",
  "Batch",
  "Faculty",
]) {
  assert.ok(profileSrc.includes(required), `Required profile field missing: ${required}`);
}

console.log("ALL PROFILE PRIVACY & DELETE ACCOUNT REMOVAL TESTS PASSED");
