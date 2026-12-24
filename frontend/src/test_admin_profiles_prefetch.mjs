import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cachePath = path.join(__dirname, "services", "adminProfilesCache.ts");
const authContextSrc = fs.readFileSync(path.join(__dirname, "contexts", "AuthContext.tsx"), "utf8");
const userMgmtSrc = fs.readFileSync(path.join(__dirname, "pages", "admin", "UserManagement.tsx"), "utf8");

// Static assertions for AuthContext & UserManagement integration
assert.equal(authContextSrc.includes("prefetchAdminProfiles"), true, "AuthContext must prefetch admin profiles");
assert.equal(authContextSrc.includes("isAdminRole(user.role)"), true, "AuthContext must gate prefetch by verified admin role");
assert.equal(authContextSrc.includes("clearAdminProfilesCache"), true, "AuthContext must clear admin cache on logout/invalidation");
assert.equal(userMgmtSrc.includes("getCachedAdminProfiles"), true, "UserManagement must hydrate from shared cache");
assert.equal(userMgmtSrc.includes("getCachedAdminProfileById"), true, "UserManagement must open cached user details immediately");
assert.equal(userMgmtSrc.includes("sortProfilesAlphabetically"), true, "UserManagement must sort users alphabetically by default");
assert.equal(userMgmtSrc.includes("Retry"), true, "UserManagement must expose a Retry button on fetch failure");

const stubApiPlugin = {
  name: "stub-api",
  setup(build) {
    build.onResolve({ filter: /^\.\.\/utils\/api$/ }, () => ({ path: "stub-api", namespace: "ns" }));
    build.onLoad({ filter: /^stub-api$/, namespace: "ns" }, () => ({
      contents: `export const apiRequest = async () => ({ items: [] });`,
      loader: "js",
    }));
  },
};

const bundled = await esbuild.build({
  entryPoints: [cachePath],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  plugins: [stubApiPlugin],
});
const {
  clearAdminProfilesCache,
  compareProfilesAlphabetically,
  fetchAdminProfiles,
  filterProfilesByRole,
  getCachedAdminProfileById,
  getCachedAdminProfiles,
  invalidateAdminProfilesCache,
  normalizeAdminProfile,
  prefetchAdminProfiles,
  removeCachedAdminProfile,
  sortProfilesAlphabetically,
  upsertCachedAdminProfile,
} = await import(
  "data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text, "utf8").toString("base64")
);

const sampleProfiles = [
  { id: "p_stu_1", email: "s1@a.edu", full_name: "Stu A", role: "student", register_number: "R1", phone: "9001", department: "ECE", year_of_study: "3rd", is_active: true, created_at: "2026-01-01" },
  { id: "p_fac_1", email: "f1@a.edu", full_name: "Fac A", role: "faculty", faculty_id: "F1", phone: "9002", department: "ECE", is_active: true, created_at: "2026-01-01" },
  { id: "p_adm_1", email: "a1@a.edu", full_name: "Adm A", role: "admin", phone: "9003", department: "SOI", is_active: true, created_at: "2026-01-01" },
];

clearAdminProfilesCache();

// 2 & 3. Student and Faculty logins do NOT trigger Admin prefetch
let apiCalls = 0;
const spyFetcher = async () => {
  apiCalls++;
  await new Promise((r) => setTimeout(r, 25));
  return { items: sampleProfiles };
};
assert.equal(prefetchAdminProfiles({ userId: "p_stu_1", role: "student" }, spyFetcher), null);
assert.equal(prefetchAdminProfiles({ userId: "p_fac_1", role: "faculty" }, spyFetcher), null);
assert.equal(apiCalls, 0);

// 1, 4, 5, 6, 7, 8: Admin login prefetches automatically; opening UserManagement & switching roles uses cache with 0 extra requests
const admScope = { userId: "p_adm_1", role: "admin" };
const tLoginDone = performance.now();
const prefetchPromise = prefetchAdminProfiles(admScope, spyFetcher);
const tPrefetchStart = performance.now();
assert.ok(prefetchPromise, "Admin login must start prefetch");
await prefetchPromise;
const tPrefetchDone = performance.now();
assert.equal(apiCalls, 1);

const tOpenStart = performance.now();
const cachedOnOpen = getCachedAdminProfiles(admScope);
assert.ok(cachedOnOpen && cachedOnOpen.isFresh);
assert.equal(cachedOnOpen.items.length, 3);
const students = filterProfilesByRole(cachedOnOpen.items, "student");
const faculty = filterProfilesByRole(cachedOnOpen.items, "faculty");
const admins = filterProfilesByRole(cachedOnOpen.items, "admin");
const tRolesReady = performance.now();

assert.equal(students.length, 1);
assert.equal(students[0].register_number, "R1");
assert.equal(faculty.length, 1);
assert.equal(faculty[0].faculty_id, "F1");
assert.equal(admins.length, 1);
assert.equal(apiCalls, 1, "Role switching must not trigger duplicate API calls");

// 9. Concurrent requests are deduplicated
invalidateAdminProfilesCache(admScope);
apiCalls = 0;
const [r1, r2, r3] = await Promise.all([
  fetchAdminProfiles(admScope, { fetcher: spyFetcher }),
  fetchAdminProfiles(admScope, { fetcher: spyFetcher }),
  fetchAdminProfiles(admScope, { fetcher: spyFetcher }),
]);
assert.equal(apiCalls, 1, "Concurrent calls must share one in-flight request");
assert.equal(r1.length, 3);
assert.equal(r2.length, 3);
assert.equal(r3.length, 3);

// 10 & 11. Cache isolation across authenticated sessions
assert.equal(getCachedAdminProfiles({ userId: "p_adm_2" }), null);

// 12 & 13. Updates and activation/deactivation update cache immediately
upsertCachedAdminProfile(admScope, { ...sampleProfiles[0], is_active: false, full_name: "Stu A Deactivated" });
const afterUpd = getCachedAdminProfiles(admScope);
assert.equal(afterUpd.items.find((p) => p.id === "p_stu_1").is_active, false);
assert.equal(afterUpd.items.find((p) => p.id === "p_stu_1").full_name, "Stu A Deactivated");

removeCachedAdminProfile(admScope, "p_stu_1");
assert.equal(getCachedAdminProfiles(admScope).items.length, 2);

// 14. Failed request throws meaningful error for Retry UI
invalidateAdminProfilesCache(admScope);
await assert.rejects(
  fetchAdminProfiles(admScope, { fetcher: async () => { throw new Error("Network error"); } }),
  /Network error/,
);

// 15. Expired auth / logout clears cached records
await fetchAdminProfiles(admScope, { fetcher: spyFetcher });
assert.ok(getCachedAdminProfiles(admScope));
clearAdminProfilesCache();
assert.equal(getCachedAdminProfiles(admScope), null);

// 17. Unauthorized role rejected
await assert.rejects(
  fetchAdminProfiles({ userId: "p_stu_1", role: "student" }, { fetcher: spyFetcher }),
  /Admin privileges required/,
);

// 18. Alphabetical sorting regression tests (A-Z, case-insensitive, whitespace, missing names, tie-breakers, role views, updates)
clearAdminProfilesCache();
const unsortedProfiles = [
  { id: "id_null", email: "null@a.edu", full_name: null, role: "student", is_active: true },
  { id: "id_z", email: "z@a.edu", full_name: "Zara", role: "student", is_active: true },
  { id: "id_dup_2", email: "b.same@a.edu", full_name: "Alex", role: "student", is_active: true },
  { id: "id_dup_1", email: "a.same@a.edu", full_name: "alex", role: "student", is_active: true },
  { id: "id_empty", email: "empty@a.edu", full_name: "   ", role: "student", is_active: true },
  { id: "id_b", email: "b@a.edu", full_name: "  bob  ", role: "student", is_active: true },
  { id: "id_tie_2", email: "same@a.edu", full_name: "Chris", role: "faculty", is_active: true },
  { id: "id_tie_1", email: "SAME@a.edu", full_name: "chris", role: "faculty", is_active: true },
  { id: "id_fac_a", email: "fa@a.edu", full_name: "Anita", role: "faculty", is_active: true },
  { id: "id_adm_z", email: "az@a.edu", full_name: "Vikram", role: "admin", is_active: true },
  { id: "id_adm_a", email: "aa@a.edu", full_name: "Arjun", role: "admin", is_active: true },
];
const snapshotIds = unsortedProfiles.map((p) => p.id);

// Direct sortProfilesAlphabetically does not mutate input array and orders A-Z with tie-breakers & missing names last
const sortedAll = sortProfilesAlphabetically(unsortedProfiles);
assert.deepEqual(unsortedProfiles.map((p) => p.id), snapshotIds, "Sorting must not mutate input array or IDs");
assert.deepEqual(
  sortedAll.map((p) => p.id),
  ["id_dup_1", "id_dup_2", "id_fac_a", "id_adm_a", "id_b", "id_tie_1", "id_tie_2", "id_adm_z", "id_z", "id_empty", "id_null"],
  "Must sort A-Z case-insensitively, trim whitespace, tie-break by email then ID, and put missing names last",
);
assert.equal(compareProfilesAlphabetically(sortedAll[0], sortedAll[1]) < 0, true);

// Prefetch & background refresh store sorted order automatically
await fetchAdminProfiles(admScope, { fetcher: async () => ({ items: unsortedProfiles }) });
const cachedStudents = filterProfilesByRole(getCachedAdminProfiles(admScope).items, "student");
assert.deepEqual(
  cachedStudents.map((p) => p.id),
  ["id_dup_1", "id_dup_2", "id_b", "id_z", "id_empty", "id_null"],
  "Student role view must be sorted A-Z with missing names last",
);
const cachedFaculty = filterProfilesByRole(getCachedAdminProfiles(admScope).items, "faculty");
assert.deepEqual(cachedFaculty.map((p) => p.id), ["id_fac_a", "id_tie_1", "id_tie_2"], "Faculty role view must be sorted A-Z");
const cachedAdmins = filterProfilesByRole(getCachedAdminProfiles(admScope).items, "admin");
assert.deepEqual(cachedAdmins.map((p) => p.id), ["id_adm_a", "id_adm_z"], "Admin role view must be sorted A-Z");

// User creation, editing, and activation/deactivation preserve alphabetical order
upsertCachedAdminProfile(admScope, {
  id: "id_new_stu",
  email: "aarav@a.edu",
  full_name: "Aarav",
  role: "student",
  is_active: true,
});
assert.equal(
  filterProfilesByRole(getCachedAdminProfiles(admScope).items, "student")[0].id,
  "id_new_stu",
  "Newly created student must appear in alphabetical position",
);

upsertCachedAdminProfile(admScope, {
  id: "id_new_stu",
  email: "aarav@a.edu",
  full_name: "Zane",
  role: "student",
  is_active: false,
});
const studentsAfterEdit = filterProfilesByRole(getCachedAdminProfiles(admScope).items, "student");
assert.deepEqual(
  studentsAfterEdit.map((p) => p.id),
  ["id_dup_1", "id_dup_2", "id_b", "id_new_stu", "id_z", "id_empty", "id_null"],
  "Edited & deactivated student must re-sort into alphabetical position",
);

// 19. Complete profile details preservation, is_active normalization, sensitive field stripping, and instant by-ID lookup
clearAdminProfilesCache();
let detailCalls = 0;
await fetchAdminProfiles(admScope, {
  fetcher: async () => {
    detailCalls += 1;
    return {
      items: [
        {
          id: "stu_full_1",
          firebase_uid: "fb_stu_1",
          email: "stu.full@a.edu",
          full_name: "Aanya S",
          role: "student",
          department: "ECE",
          phone: "9876543210",
          register_number: "711724UEC001",
          roll_number: "24UEC001",
          institution: "KGISL Institute of Technology",
          year_of_study: "2nd Year",
          faculty_id: null,
          username: "aanya",
          is_active: 1,
          auth_sync_status: "synced",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-02T00:00:00Z",
          password_hash: "should_be_stripped",
          token: "should_be_stripped",
        },
        {
          id: "fac_full_1",
          firebase_uid: "fb_fac_1",
          email: "fac.full@a.edu",
          full_name: "Dr. Bala K",
          role: "faculty",
          department: "CSE",
          phone: "9876543211",
          faculty_id: "FAC-101",
          institution: "KGISL Institute of Technology",
          username: "balak",
          is_active: 0,
          auth_sync_status: "synced",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-02T00:00:00Z",
        },
        {
          id: "adm_full_1",
          firebase_uid: "fb_adm_1",
          email: "adm.full@a.edu",
          full_name: "System Admin",
          role: "admin",
          department: "SOI",
          phone: "9876543212",
          institution: "KGISL Institute of Technology",
          username: "sysadmin",
          is_active: 1,
          auth_sync_status: "synced",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-02T00:00:00Z",
        },
      ],
    };
  },
});
const stuDetail = getCachedAdminProfileById(admScope, "stu_full_1");
const facDetail = getCachedAdminProfileById(admScope, "fac_full_1");
const admDetail = getCachedAdminProfileById(admScope, "adm_full_1");
assert.equal(detailCalls, 1);
assert.equal(stuDetail.register_number, "711724UEC001");
assert.equal(stuDetail.roll_number, "24UEC001");
assert.equal(stuDetail.year_of_study, "2nd Year");
assert.equal(stuDetail.institution, "KGISL Institute of Technology");
assert.equal(stuDetail.phone, "9876543210");
assert.equal(stuDetail.is_active, true);
assert.equal("password_hash" in stuDetail, false);
assert.equal("token" in stuDetail, false);
assert.equal(facDetail.faculty_id, "FAC-101");
assert.equal(facDetail.is_active, false);
assert.equal(admDetail.department, "SOI");
assert.equal(normalizeAdminProfile({ id: "x", email: "x@a.edu", full_name: "X", role: "student", department: "ECE", mobile_number: "9999", is_active: 1, created_at: "", updated_at: "" }).phone, "9999");

// 20. Unlimited user retrieval (>500 users) via multi-page batching without truncation
clearAdminProfilesCache();
const largeDataset = Array.from({ length: 750 }, (_, idx) => {
  const num = String(750 - idx).padStart(4, "0");
  const roles = ["student", "faculty", "admin"];
  return {
    id: `bulk_${num}`,
    email: `user${num}@a.edu`,
    full_name: `User ${num}`,
    role: roles[idx % 3],
    department: "ECE",
    is_active: idx % 5 === 0 ? 0 : 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
});
let pageCalls = 0;
const tBulkStart = performance.now();
const bulkResult = await fetchAdminProfiles(admScope, {
  fetcher: async (query = "") => {
    pageCalls += 1;
    const params = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
    const limit = Number(params.get("limit") || 250);
    const offset = Number(params.get("offset") || 0);
    const slice = largeDataset.slice(offset, offset + limit);
    const nextOffset = offset + slice.length;
    const hasMore = nextOffset < largeDataset.length;
    return {
      items: slice,
      total: largeDataset.length,
      limit,
      offset,
      has_more: hasMore,
      next_offset: hasMore ? nextOffset : null,
    };
  },
});
const tBulkEnd = performance.now();
assert.equal(pageCalls, 3, "750 users must be fetched across 3 pages of 250");
assert.equal(bulkResult.length, 750, "All 750 users must be retrieved without 500-row truncation");
assert.equal(bulkResult[0].full_name, "User 0001", "Multi-page result must be sorted A-Z");
assert.equal(bulkResult[749].full_name, "User 0750");

// 21. Keyset cursor pagination (next_cursor) in fetchAdminProfiles
clearAdminProfilesCache();
let cursorCalls = 0;
const cursorResult = await fetchAdminProfiles(admScope, {
  fetcher: async (query = "") => {
    cursorCalls += 1;
    const params = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
    const cur = params.get("cursor");
    const pageIdx = cur ? Number(cur.replace("cur_", "")) : 0;
    const start = pageIdx * 250;
    const slice = largeDataset.slice(start, start + 250);
    const hasMore = start + slice.length < largeDataset.length;
    return {
      items: slice,
      total: largeDataset.length,
      limit: 250,
      has_more: hasMore,
      next_cursor: hasMore ? `cur_${pageIdx + 1}` : null,
    };
  },
});
assert.equal(cursorCalls, 3, "Cursor pagination must fetch all 3 pages");
assert.equal(cursorResult.length, 750, "Cursor pagination must retrieve all 750 users");

// 22. invalidateAdminProfilesCache preserves existing items (marks stale) instead of clearing table
invalidateAdminProfilesCache(admScope);
const stalePreserved = getCachedAdminProfiles(admScope);
assert.ok(stalePreserved, "Invalidation must preserve existing cached items so UI never flashes empty");
assert.equal(stalePreserved.isFresh, false, "Invalidated cache entry must be marked stale");
assert.equal(stalePreserved.items.length, 750, "All 750 cached items must remain visible while refetching");

// 23. Static regression checks for AuthContext & UserManagement sync guarantees
assert.equal(
  (authContextSrc.match(/await preloadSessionData\(/g) || []).length >= 3,
  true,
  "AuthContext must await preloadSessionData in onAuthStateChanged, loginWithEmail, and loginWithGoogle",
);
assert.equal(
  userMgmtSrc.includes("if (isD1Configured)"),
  true,
  "UserManagement mockEngine.subscribe must not fall back to single-user mockEngine.getProfiles() in D1 mode",
);

console.log(
  `ALL STAGE 202 PREFETCH & PERFORMANCE TESTS PASSED (prefetch_start=${(tPrefetchStart - tLoginDone).toFixed(2)}ms, api_ms=${(tPrefetchDone - tPrefetchStart).toFixed(2)}ms, ui_open_plus_roles_ms=${(tRolesReady - tOpenStart).toFixed(2)}ms, bulk_750_ms=${(tBulkEnd - tBulkStart).toFixed(2)}ms, calls=${apiCalls})`,
);
