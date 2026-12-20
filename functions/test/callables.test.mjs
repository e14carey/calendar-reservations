import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { initializeApp, deleteApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, connectAuthEmulator, createUserWithEmailAndPassword, signInWithCredential } from "firebase/auth";
import { connectFirestoreEmulator, doc, getDoc, getFirestore } from "firebase/firestore";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import { applicationDefault, initializeApp as initializeAdminApp, deleteApp as deleteAdminApp } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";

const projectId = "demo-house-calendar";
const clients = [];
const fixturePaths = new Set();
let adminApp;
let adminDb;

before(() => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8180";
  process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9199";
  adminApp = initializeAdminApp({ projectId, credential: applicationDefault() }, "security-test-admin");
  adminDb = getAdminFirestore(adminApp);
  for (let index = 1; index <= 6; index += 1) fixturePaths.add(`groups/group-${index}`);
});

after(async () => {
  for (const client of clients) {
    if (client.uid) {
      const audit = await adminDb.collection("audit").where("uid", "==", client.uid).get();
      const batch = adminDb.batch();
      audit.docs.forEach((entry) => batch.delete(entry.ref));
      if (!audit.empty) await batch.commit();
      await getAdminAuth(adminApp).deleteUser(client.uid).catch(() => undefined);
    }
  }
  for (const path of fixturePaths) await adminDb.doc(path).delete().catch(() => undefined);
  await Promise.all(clients.map((client) => deleteApp(client.app)));
  if (adminApp) await deleteAdminApp(adminApp);
});

function emailKey(email) {
  return Buffer.from(email.trim().toLowerCase()).toString("base64url");
}

async function googleClient(label, email) {
  const app = initializeApp({ apiKey: "fake-api-key", authDomain: `${projectId}.firebaseapp.com`, projectId, appId: `1:${label}:web:test` }, `test-${label}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9199", { disableWarnings: true });
  const credential = GoogleAuthProvider.credential(JSON.stringify({ sub: randomUUID(), email, email_verified: true, name: label }));
  const result = await signInWithCredential(auth, credential);
  const signedInEmail = result.user.email ?? email;
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8180);
  const functions = getFunctions(app, "us-east4");
  connectFunctionsEmulator(functions, "127.0.0.1", 5101);
  const client = { app, auth, db, functions, uid: result.user.uid, email: signedInEmail };
  clients.push(client);
  return client;
}

async function seedMember(client, role = "user", active = true) {
  const memberPath = `members/${client.uid}`;
  const accessPath = `access/${emailKey(client.email)}`;
  fixturePaths.add(memberPath); fixturePaths.add(accessPath);
  await adminDb.doc(memberPath).set({ uid: client.uid, email: client.email, role, active });
  await adminDb.doc(accessPath).set({ email: client.email, role, active, uid: client.uid });
}

async function callable(client, name, data = undefined) {
  return httpsCallable(client.functions, name)(data);
}

async function assertCallableDenied(promise, expected = "permission-denied") {
  await assert.rejects(promise, (error) => {
    assert.ok(String(error.code).endsWith(expected), `expected ${expected}, received ${error.code}: ${error.message}`);
    return true;
  });
}

test("bootstrap rejects a Google account that has not been approved", async () => {
  const app = initializeApp({ apiKey: "fake-api-key", authDomain: `${projectId}.firebaseapp.com`, projectId, appId: "1:anonymous:web:test" }, "test-anonymous");
  const functions = getFunctions(app, "us-east4");
  connectFunctionsEmulator(functions, "127.0.0.1", 5101);
  clients.push({ app });
  await assertCallableDenied(httpsCallable(functions, "bootstrapSession")(), "unauthenticated");

  const passwordApp = initializeApp({ apiKey: "fake-api-key", authDomain: `${projectId}.firebaseapp.com`, projectId, appId: "1:password:web:test" }, "test-password-only");
  const passwordAuth = getAuth(passwordApp);
  connectAuthEmulator(passwordAuth, "http://127.0.0.1:9199", { disableWarnings: true });
  const passwordUser = await createUserWithEmailAndPassword(passwordAuth, `password-${randomUUID()}@example.com`, "long-password-123");
  clients.push({ app: passwordApp, uid: passwordUser.user.uid });
  const passwordFunctions = getFunctions(passwordApp, "us-east4");
  connectFunctionsEmulator(passwordFunctions, "127.0.0.1", 5101);
  await assertCallableDenied(httpsCallable(passwordFunctions, "bootstrapSession")());

  const user = await googleClient("unapproved", "unapproved@example.com");
  await assertCallableDenied(callable(user, "bootstrapSession"));
  await assertCallableDenied(callable(user, "validateSession"));
});

test("only admins can list members or change monthly assignments and access", async () => {
  const suffix = randomUUID();
  const admin = await googleClient("admin-auth", `admin-${suffix}@example.com`);
  const member = await googleClient("member-auth", `member-${suffix}@gmail.com`);
  await seedMember(admin, "admin");
  await seedMember(member);

  await callable(member, "updateProfile", { displayName: "Calendar Member" });
  assert.equal((await adminDb.doc(`members/${member.uid}`).get()).data().displayName, "Calendar Member");

  assert.equal((await callable(admin, "listAdminData")).data.users.some((row) => row.email === member.email), true);
  await assertCallableDenied(callable(member, "listAdminData"));
  const month = `${2100 + randomInt(0, 7000)}-01`;
  await assertCallableDenied(callable(member, "assignMonth", { month, groupId: "group-1" }));
  await assertCallableDenied(callable(member, "setGroup", { groupId: "group-1", name: "Group", emails: [] }));
  await assertCallableDenied(callable(member, "setApprovedUser", { email: `other-${suffix}@example.com`, role: "user", active: true }));

  const invitedEmail = `invited-${suffix}@example.com`;
  fixturePaths.add(`access/${emailKey(invitedEmail)}`);
  await callable(admin, "setApprovedUser", { email: invitedEmail, role: "user", active: true });
  assert.equal((await adminDb.doc(`access/${emailKey(invitedEmail)}`).get()).data().active, true);
  await callable(admin, "setApprovedUser", { email: invitedEmail, role: "user", active: false });

  await callable(admin, "setApprovedUser", { email: member.email, role: "admin", active: true });
  assert.equal((await adminDb.doc(`members/${member.uid}`).get()).data().role, "admin");
  await callable(admin, "setApprovedUser", { email: member.email, role: "user", active: true });
  assert.equal((await adminDb.doc(`members/${member.uid}`).get()).data().role, "user");

  fixturePaths.add(`assignments/${month}`);
  await callable(admin, "setGroup", { groupId: "group-1", name: "Test Group", emails: [member.email] });
  await callable(admin, "assignMonth", { month, groupId: "group-1" });
  assert.equal((await adminDb.doc(`assignments/${month}`).get()).data().groupId, "group-1");
  await assert.rejects(callable(admin, "setGroup", { groupId: "group-2", name: "Other", emails: [member.email] }), (error) => String(error.code).endsWith("failed-precondition"));
  const owners = (await callable(member, "listMonthOwners")).data.owners;
  assert.deepEqual(owners[month], { id: "group-1", name: "Test Group", emails: [member.email] });
});

test("unassigned members cannot edit; multi-month edits require every month and succeed atomically once assigned", async () => {
  const suffix = randomUUID();
  const admin = await googleClient("month-admin", `month-admin-${suffix}@example.com`);
  const editor = await googleClient("month-editor", `month-editor-${suffix}@gmail.com`);
  const unassigned = await googleClient("month-unassigned", `month-unassigned-${suffix}@gmail.com`);
  await seedMember(admin, "admin");
  await seedMember(editor);
  await seedMember(unassigned);
  const year = 2100 + randomInt(0, 7000);
  const jan = `${year}-01`;
  const feb = `${year}-02`;
  const jan31 = `${jan}-31`;
  const feb02 = `${feb}-02`;
  fixturePaths.add(`assignments/${jan}`); fixturePaths.add(`assignments/${feb}`);
  await callable(admin, "setGroup", { groupId: "group-1", name: "Winter", emails: [editor.email] });
  await callable(admin, "assignMonth", { month: jan, groupId: "group-1" });

  await assertCallableDenied(callable(unassigned, "setAvailability", { startDate: jan31, checkoutDate: feb02, status: "reserved" }));
  await assertCallableDenied(callable(unassigned, "removeAvailability", { startDate: jan31, checkoutDate: feb02 }));
  await assertCallableDenied(callable(editor, "setAvailability", { startDate: jan31, checkoutDate: feb02, status: "reserved" }));
  assert.equal((await adminDb.doc(`availability/${jan31}`).get()).exists, false, "failed cross-month writes must not partially save January");

  await callable(admin, "assignMonth", { month: feb, groupId: "group-1" });
  const result = await callable(editor, "setAvailability", { startDate: jan31, checkoutDate: feb02, status: "reserved", note: "winter stay" });
  const reservationId = result.data.reservationId;
  fixturePaths.add(`availability/${jan31}`); fixturePaths.add(`availability/${feb}-01`);
  assert.equal(result.data.nights, 2);
  assert.equal((await adminDb.doc(`availability/${jan31}`).get()).exists, true);
  assert.equal((await adminDb.doc(`availability/${feb}-01`).get()).exists, true);
  assert.equal((await adminDb.doc(`availability/${jan31}`).get()).data().reservationId, reservationId);
  const cleaning = await callable(editor, "setAvailability", { startDate: `${feb}-02`, checkoutDate: `${feb}-03`, status: "cleaning", note: "Cleaner's Day" });
  fixturePaths.add(`availability/${feb}-02`);
  assert.equal(cleaning.data.reservationId, null, "a cleaner's day is not a reservation");
  assert.equal((await adminDb.doc(`availability/${feb}-02`).get()).data().status, "cleaning");
  await assertCallableDenied(callable(editor, "setAvailability", { startDate: `${feb}-02`, checkoutDate: `${feb}-03`, status: "vacation" }), "invalid-argument");
  await callable(admin, "setGroup", { groupId: "group-1", name: "Winter", emails: [] });
  await assertCallableDenied(callable(editor, "setAvailability", { startDate: jan31, checkoutDate: feb02, status: "reserved" }));
});

test("group membership does not approve an account and approval does not grant month edit access", async () => {
  const suffix = randomUUID();
  const admin = await googleClient("group-access-admin", `group-access-admin-${suffix}@example.com`);
  const member = await googleClient("group-access-member", `group-access-${suffix}@gmail.com`);
  await seedMember(admin, "admin");
  await seedMember(member);
  await callable(admin, "setGroup", { groupId: "group-3", name: "Friends", emails: [member.email] });
  await assertCallableDenied(callable(member, "setAvailability", { startDate: "2098-01-02", checkoutDate: "2098-01-03", status: "reserved" }));
  const unapprovedEmail = `unapproved-${suffix}@gmail.com`;
  await callable(admin, "setGroup", { groupId: "group-3", name: "Friends", emails: [member.email, unapprovedEmail] });
  const unapproved = await googleClient("group-unapproved", unapprovedEmail);
  await assertCallableDenied(callable(unapproved, "bootstrapSession"));
});

test("admin access changes revoke a signed-in member's active Firestore session", async () => {
  const suffix = randomUUID();
  const admin = await googleClient("revoke-admin", `revoke-admin-${suffix}@example.com`);
  const member = await googleClient("revoke-member", `revoke-member-${suffix}@example.com`);
  await seedMember(admin, "admin");
  await seedMember(member);
  await callable(member, "bootstrapSession");
  const date = `2099-12-${String(randomInt(1, 29)).padStart(2, "0")}`;
  fixturePaths.add(`availability/${date}`);
  await adminDb.doc(`availability/${date}`).set({ date, status: "reserved" });
  await callable(admin, "setApprovedUser", { email: member.email, role: "user", active: false });

  await assertCallableDenied(callable(member, "bootstrapSession"));
  await assertCallableDenied(callable(member, "validateSession"));
  await assert.rejects(getDoc(doc(member.db, `availability/${date}`)), (error) => String(error.code).endsWith("permission-denied"));
  await assertCallableDenied(callable(member, "listMonthOwners"));
  await assertCallableDenied(callable(member, "updateProfile", { displayName: "No longer active" }));
});
