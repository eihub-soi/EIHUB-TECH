/**
 * Firestore Security Rules Emulator Tests
 *
 * Prerequisites to run locally:
 *   1. npm install --save-dev @firebase/rules-unit-testing mocha firebase
 *   2. firebase emulators:exec --only firestore "npx mocha tests/firestore.rules.test.js"
 */

const fs = require("fs");
const path = require("path");
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");
const { doc, getDoc, setDoc, updateDoc, deleteDoc } = require("firebase/firestore");

const PROJECT_ID = "ei-hub-rules-test";
const RULES_PATH = path.resolve(__dirname, "..", "firestore.rules");

describe("Firestore Security Rules - isOfficialDomain() & Student Access", function () {
  this.timeout(15000);

  let testEnv;

  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: fs.readFileSync(RULES_PATH, "utf8"),
        host: "127.0.0.1",
        port: 8080,
      },
    });
  });

  after(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  async function seedProfile(uid, { email, isActive = true, role = "student" }) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, "profiles", uid), {
        id: uid,
        firebase_uid: uid,
        email,
        full_name: "Test User",
        role,
        is_active: isActive,
      });
    });
  }

  function makeStudentProfile(uid, email) {
    const profile = {
      id: uid,
      firebase_uid: uid,
      full_name: "Test Student",
      role: "student",
      is_active: true,
    };
    if (email !== undefined) {
      profile.email = email;
    }
    return profile;
  }

  function makeBorrowRequest(uid, email) {
    const req = {
      student_id: uid,
      component_id: "comp-001",
      quantity: 1,
      status: "pending",
      purpose: "Lab experiment",
    };
    if (email !== undefined) {
      req.student_email = email;
    }
    return req;
  }

  describe("Profile creation & self-provisioning denial (profiles/{uid})", () => {
    it("denies verified institutional user without D1/Admin provisioning creating their own active profile", async () => {
      const uid = "student-verified";
      const email = "student1@kgkite.ac.in";
      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: true })
        .firestore();

      await assertFails(
        setDoc(doc(db, "profiles", uid), makeStudentProfile(uid, email))
      );
    });

    it("denies student attempting to set their own is_active to true or elevate role", async () => {
      const uid = "student-escalate";
      const email = "escalate@kgisl.com";
      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: true })
        .firestore();

      // Self-create with admin role or active flag
      await assertFails(
        setDoc(doc(db, "profiles", uid), {
          ...makeStudentProfile(uid, email),
          role: "admin",
          is_active: true,
        })
      );

      // Existing inactive student trying to activate or elevate via update
      await seedProfile(uid, { email, isActive: false, role: "student" });
      await assertFails(updateDoc(doc(db, "profiles", uid), { is_active: true }));
      await assertFails(updateDoc(doc(db, "profiles", uid), { role: "admin" }));

      // Existing active student trying to elevate role via update
      await seedProfile("student-active-esc", { email: "sa-esc@kgisl.com", isActive: true, role: "student" });
      const activeDb = testEnv
        .authenticatedContext("student-active-esc", { email: "sa-esc@kgisl.com", email_verified: true })
        .firestore();
      await assertFails(updateDoc(doc(activeDb, "profiles", "student-active-esc"), { role: "admin" }));
    });

    it("denies student attempting to create another user's profile", async () => {
      const uid = "student-a";
      const email = "studenta@kgkite.ac.in";
      await seedProfile(uid, { email, isActive: true, role: "student" });

      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: true })
        .firestore();

      await assertFails(
        setDoc(doc(db, "profiles", "student-b"), makeStudentProfile("student-b", "studentb@kgkite.ac.in"))
      );
    });

    it("denies unverified approved institutional email (@kgkite.ac.in)", async () => {
      const uid = "student-unverified";
      const email = "student2@kgkite.ac.in";
      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: false })
        .firestore();

      await assertFails(
        setDoc(doc(db, "profiles", uid), makeStudentProfile(uid, email))
      );
    });

    it("denies verified unapproved email domain", async () => {
      const uid = "student-external";
      const email = "student3@gmail.com";
      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: true })
        .firestore();

      await assertFails(
        setDoc(doc(db, "profiles", uid), makeStudentProfile(uid, email))
      );
    });

    it("denies missing email in auth token", async () => {
      const uid = "student-no-email";
      const db = testEnv
        .authenticatedContext(uid, { email_verified: true })
        .firestore();

      await assertFails(
        setDoc(doc(db, "profiles", uid), makeStudentProfile(uid))
      );
    });

    it("denies pending student (no Firestore profile provisioned yet) reading components or creating requests", async () => {
      const uid = "student-pending";
      const email = "pending@kgkite.ac.in";
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "components", "comp-001"), { name: "ESP32", available_stock: 5 });
      });

      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: true })
        .firestore();

      await assertFails(getDoc(doc(db, "components", "comp-001")));
      await assertFails(setDoc(doc(db, "requests", "req-pending"), makeBorrowRequest(uid, email)));
    });

    it("denies unauthenticated, Student, Faculty, and Admin clients creating profiles/{profileId}", async () => {
      await seedProfile("stu-creator", { email: "sc@kgkite.ac.in", isActive: true, role: "student" });
      await seedProfile("fac-creator", { email: "fc@kgkite.ac.in", isActive: true, role: "faculty" });
      await seedProfile("adm-creator", { email: "ac@kgkite.ac.in", isActive: true, role: "admin" });

      const unauthDb = testEnv.unauthenticatedContext().firestore();
      const stuDb = testEnv
        .authenticatedContext("stu-creator", { email: "sc@kgkite.ac.in", email_verified: true })
        .firestore();
      const facDb = testEnv
        .authenticatedContext("fac-creator", { email: "fc@kgkite.ac.in", email_verified: true, role: "faculty" })
        .firestore();
      const admDb = testEnv
        .authenticatedContext("adm-creator", { email: "ac@kgkite.ac.in", email_verified: true, role: "admin" })
        .firestore();

      await assertFails(setDoc(doc(unauthDb, "profiles", "p-unauth"), makeStudentProfile("p-unauth", "u@kgkite.ac.in")));
      await assertFails(setDoc(doc(stuDb, "profiles", "p-stu"), makeStudentProfile("p-stu", "s@kgkite.ac.in")));
      await assertFails(setDoc(doc(facDb, "profiles", "p-fac"), makeStudentProfile("p-fac", "f@kgkite.ac.in")));
      await assertFails(setDoc(doc(admDb, "profiles", "p-adm"), makeStudentProfile("p-adm", "a@kgkite.ac.in")));
    });

    it("denies Student, Faculty, and Admin clients modifying role, is_active, or firebase_uid via updateDoc", async () => {
      await seedProfile("stu-upd", { email: "su@kgkite.ac.in", isActive: true, role: "student" });
      await seedProfile("fac-upd", { email: "fu@kgkite.ac.in", isActive: true, role: "faculty" });
      await seedProfile("adm-upd", { email: "au@kgkite.ac.in", isActive: true, role: "admin" });
      await seedProfile("target-upd", { email: "tu@kgkite.ac.in", isActive: true, role: "student" });

      const stuDb = testEnv
        .authenticatedContext("stu-upd", { email: "su@kgkite.ac.in", email_verified: true })
        .firestore();
      const facDb = testEnv
        .authenticatedContext("fac-upd", { email: "fu@kgkite.ac.in", email_verified: true, role: "faculty" })
        .firestore();
      const admDb = testEnv
        .authenticatedContext("adm-upd", { email: "au@kgkite.ac.in", email_verified: true, role: "admin" })
        .firestore();

      await assertFails(updateDoc(doc(stuDb, "profiles", "stu-upd"), { role: "admin" }));
      await assertFails(updateDoc(doc(stuDb, "profiles", "stu-upd"), { is_active: false }));
      await assertFails(updateDoc(doc(stuDb, "profiles", "stu-upd"), { firebase_uid: "other-uid" }));

      await assertFails(updateDoc(doc(facDb, "profiles", "fac-upd"), { role: "admin" }));
      await assertFails(updateDoc(doc(facDb, "profiles", "fac-upd"), { is_active: false }));
      await assertFails(updateDoc(doc(facDb, "profiles", "fac-upd"), { firebase_uid: "other-uid" }));

      await assertFails(updateDoc(doc(admDb, "profiles", "target-upd"), { role: "admin" }));
      await assertFails(updateDoc(doc(admDb, "profiles", "target-upd"), { is_active: false }));
      await assertFails(updateDoc(doc(admDb, "profiles", "target-upd"), { firebase_uid: "other-uid" }));
    });

    it("denies unauthenticated, Student, Faculty, and Admin clients deleting profiles/{profileId}", async () => {
      await seedProfile("stu-del", { email: "sd@kgkite.ac.in", isActive: true, role: "student" });
      await seedProfile("fac-del", { email: "fd@kgkite.ac.in", isActive: true, role: "faculty" });
      await seedProfile("adm-del", { email: "ad@kgkite.ac.in", isActive: true, role: "admin" });
      await seedProfile("target-del", { email: "td@kgkite.ac.in", isActive: true, role: "student" });

      const unauthDb = testEnv.unauthenticatedContext().firestore();
      const stuDb = testEnv
        .authenticatedContext("stu-del", { email: "sd@kgkite.ac.in", email_verified: true })
        .firestore();
      const facDb = testEnv
        .authenticatedContext("fac-del", { email: "fd@kgkite.ac.in", email_verified: true, role: "faculty" })
        .firestore();
      const admDb = testEnv
        .authenticatedContext("adm-del", { email: "ad@kgkite.ac.in", email_verified: true, role: "admin" })
        .firestore();

      await assertFails(deleteDoc(doc(unauthDb, "profiles", "target-del")));
      await assertFails(deleteDoc(doc(stuDb, "profiles", "stu-del")));
      await assertFails(deleteDoc(doc(stuDb, "profiles", "target-del")));
      await assertFails(deleteDoc(doc(facDb, "profiles", "target-del")));
      await assertFails(deleteDoc(doc(admDb, "profiles", "target-del")));
    });

    it("allows trusted backend Admin SDK provisioning and subsequent authorized student access", async () => {
      const stuUid = "student-provisioned";
      const stuEmail = "provisioned@kgkite.ac.in";

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, "profiles", stuUid), makeStudentProfile(stuUid, stuEmail));
        await setDoc(doc(db, "components", "comp-001"), { name: "ESP32", available_stock: 5 });
      });

      const stuDb = testEnv
        .authenticatedContext(stuUid, { email: stuEmail, email_verified: true })
        .firestore();

      await assertSucceeds(getDoc(doc(stuDb, "profiles", stuUid)));
      await assertSucceeds(getDoc(doc(stuDb, "components", "comp-001")));
      await assertSucceeds(setDoc(doc(stuDb, "requests", "req-prov"), makeBorrowRequest(stuUid, stuEmail)));
    });
  });

  describe("Student borrow request creation (requests/{requestId})", () => {
    it("allows active student with verified approved institutional email", async () => {
      const uid = "req-verified";
      const email = "student1@kgkite.ac.in";
      await seedProfile(uid, { email, isActive: true });

      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: true })
        .firestore();

      await assertSucceeds(
        setDoc(doc(db, "requests", "req-1"), makeBorrowRequest(uid, email))
      );
    });

    it("denies active student with unverified approved institutional email", async () => {
      const uid = "req-unverified";
      const email = "student2@kgkite.ac.in";
      await seedProfile(uid, { email, isActive: true });

      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: false })
        .firestore();

      await assertFails(
        setDoc(doc(db, "requests", "req-2"), makeBorrowRequest(uid, email))
      );
    });

    it("denies active user with verified unapproved email", async () => {
      const uid = "req-external";
      const email = "student3@gmail.com";
      await seedProfile(uid, { email, isActive: true });

      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: true })
        .firestore();

      await assertFails(
        setDoc(doc(db, "requests", "req-3"), makeBorrowRequest(uid, email))
      );
    });

    it("denies active user with missing email", async () => {
      const uid = "req-no-email";
      await seedProfile(uid, { email: "student4@kgkite.ac.in", isActive: true });

      const db = testEnv
        .authenticatedContext(uid, { email_verified: true })
        .firestore();

      await assertFails(
        setDoc(doc(db, "requests", "req-4"), makeBorrowRequest(uid))
      );
    });

    it("denies deactivated account even with verified approved institutional email", async () => {
      const uid = "req-deactivated";
      const email = "deactivated@kgkite.ac.in";
      await seedProfile(uid, { email, isActive: false });

      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: true })
        .firestore();

      await assertFails(
        setDoc(doc(db, "requests", "req-5"), makeBorrowRequest(uid, email))
      );
    });

    it("denies student creating a request for another user's UID", async () => {
      const uid = "req-stu-a";
      const email = "stua@kgkite.ac.in";
      await seedProfile(uid, { email, isActive: true });

      const db = testEnv
        .authenticatedContext(uid, { email, email_verified: true })
        .firestore();

      await assertFails(
        setDoc(doc(db, "requests", "req-forged"), makeBorrowRequest("other-student", email))
      );
    });
  });

  describe("Role Permissions, Profile Isolation & Default Deny", () => {
    it("allows active student to read components and own profile, denies deactivated student", async () => {
      await seedProfile("stu-active", { email: "sa@kgkite.ac.in", isActive: true, role: "student" });
      await seedProfile("stu-inactive", { email: "si@kgkite.ac.in", isActive: false, role: "student" });
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "components", "comp-001"), { name: "ESP32", available_stock: 5 });
      });

      const activeDb = testEnv.authenticatedContext("stu-active", { email: "sa@kgkite.ac.in", email_verified: true }).firestore();
      await assertSucceeds(getDoc(doc(activeDb, "components", "comp-001")));
      await assertSucceeds(getDoc(doc(activeDb, "profiles", "stu-active")));

      const inactiveDb = testEnv.authenticatedContext("stu-inactive", { email: "si@kgkite.ac.in", email_verified: true }).firestore();
      await assertFails(getDoc(doc(inactiveDb, "components", "comp-001")));
      await assertFails(getDoc(doc(inactiveDb, "profiles", "stu-inactive")));
    });

    it("denies student modifying approval status or another user's profile", async () => {
      await seedProfile("stu-1", { email: "s1@kgkite.ac.in", isActive: true, role: "student" });
      await seedProfile("stu-2", { email: "s2@kgkite.ac.in", isActive: true, role: "student" });
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "requests", "req-own"), makeBorrowRequest("stu-1", "s1@kgkite.ac.in"));
      });

      const db = testEnv.authenticatedContext("stu-1", { email: "s1@kgkite.ac.in", email_verified: true }).firestore();
      await assertFails(updateDoc(doc(db, "requests", "req-own"), { status: "approved" }));
      await assertFails(updateDoc(doc(db, "profiles", "stu-2"), { full_name: "Tampered" }));
    });

    it("allows faculty to approve requests but denies faculty managing users", async () => {
      await seedProfile("fac-1", { email: "fac@kgkite.ac.in", isActive: true, role: "faculty" });
      await seedProfile("stu-target", { email: "st@kgkite.ac.in", isActive: true, role: "student" });
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "requests", "req-fac"), makeBorrowRequest("stu-target", "st@kgkite.ac.in"));
      });

      const facDb = testEnv.authenticatedContext("fac-1", { email: "fac@kgkite.ac.in", email_verified: true, role: "faculty" }).firestore();
      await assertSucceeds(updateDoc(doc(facDb, "requests", "req-fac"), { status: "approved" }));
      await assertFails(setDoc(doc(facDb, "profiles", "new-stu"), makeStudentProfile("new-stu", "new@kgkite.ac.in")));
      await assertFails(deleteDoc(doc(facDb, "profiles", "stu-target")));
    });

    it("allows admin update of non-sensitive fields but denies client create, client delete, and inconsistent role claims", async () => {
      await seedProfile("adm-1", { email: "adm@kgkite.ac.in", isActive: true, role: "admin" });
      await seedProfile("stu-claim", { email: "sc@kgkite.ac.in", isActive: true, role: "student" });
      await seedProfile("adm-managed", { email: "am@kgkite.ac.in", isActive: true, role: "student" });

      const admDb = testEnv.authenticatedContext("adm-1", { email: "adm@kgkite.ac.in", email_verified: true, role: "admin" }).firestore();
      await assertFails(setDoc(doc(admDb, "profiles", "adm-created"), makeStudentProfile("adm-created", "ac@kgkite.ac.in")));
      await assertSucceeds(updateDoc(doc(admDb, "profiles", "adm-managed"), { full_name: "Updated Student Name" }));
      await assertFails(deleteDoc(doc(admDb, "profiles", "adm-managed")));

      // Student profile with forged admin custom claim must be denied admin/faculty operations
      const forgedDb = testEnv.authenticatedContext("stu-claim", { email: "sc@kgkite.ac.in", email_verified: true, role: "admin" }).firestore();
      await assertFails(updateDoc(doc(forgedDb, "profiles", "adm-1"), { full_name: "Forged Tamper" }));
      await assertFails(deleteDoc(doc(forgedDb, "profiles", "adm-1")));
    });

    it("enforces default-deny on unspecified collections", async () => {
      await seedProfile("adm-2", { email: "adm2@kgkite.ac.in", isActive: true, role: "admin" });
      const admDb = testEnv.authenticatedContext("adm-2", { email: "adm2@kgkite.ac.in", email_verified: true, role: "admin" }).firestore();
      await assertFails(getDoc(doc(admDb, "unspecified_collection", "doc-1")));
      await assertFails(setDoc(doc(admDb, "unspecified_collection", "doc-1"), { test: true }));
    });
  });
});
