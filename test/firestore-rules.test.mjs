import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { randomInt, randomUUID } from "node:crypto";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc } from "firebase/firestore";

const projectId = "demo-house-calendar";
let env;
const fixturePaths = new Set();

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: "127.0.0.1",
      port: 8180,
      rules: await readFile(new URL("../firestore.rules", import.meta.url), "utf8"),
    },
  });
});

after(async () => {
  if (env) {
    await env.withSecurityRulesDisabled(async (context) => {
      for (const path of fixturePaths) await deleteDoc(doc(context.firestore(), path));
    });
    await env.cleanup();
  }
});

async function seed(path, value) {
  fixturePaths.add(path);
  await env.withSecurityRulesDisabled(async (context) => setDoc(doc(context.firestore(), path), value));
}

test("Firestore denies unauthenticated, unknown, and client write access by default", async () => {
  const suffix = randomUUID();
  await seed(`availability/${suffix}`, { date: suffix, status: "reserved" });
  const guest = env.unauthenticatedContext().firestore();
  const member = env.authenticatedContext(`approved-${suffix}`, { email: "user@example.com" }).firestore();

  await assertFails(getDoc(doc(guest, `availability/${suffix}`)));
  await assertFails(getDocs(collection(guest, "availability")));
  await assertFails(getDoc(doc(member, `privateCollection/${suffix}`)));
  await assertFails(setDoc(doc(member, `availability/${suffix}-write`), { date: suffix }));
  await assertFails(setDoc(doc(member, `assignments/${suffix}`), { groupId: "group-1" }));
  await assertFails(setDoc(doc(member, `groups/${suffix}`), { name: "Injected group", emails: ["attacker@gmail.com"] }));
  await assertFails(setDoc(doc(member, `members/approved-${suffix}`), { active: true }));
});

test("active members can read shared calendar and assignments, but cannot write them", async () => {
  const uid = `approved-${randomUUID()}`;
  const month = `2091-${String(randomInt(1, 13)).padStart(2, "0")}`;
  const date = randomUUID();
  await seed(`members/${uid}`, { uid, email: "user@example.com", role: "user", active: true });
  await seed(`availability/${date}`, { date, status: "reserved" });
  await seed(`assignments/${month}`, { month, groupId: "group-1" });
  await seed("groups/group-1", { id: "group-1", name: "Family Group", emails: ["user@example.com"] });
  const user = env.authenticatedContext(uid, { email: "user@example.com" }).firestore();

  assert.equal((await assertSucceeds(getDoc(doc(user, `availability/${date}`)))).exists(), true);
  assert.equal((await assertSucceeds(getDoc(doc(user, `assignments/${month}`)))).exists(), true);
  assert.equal((await assertSucceeds(getDoc(doc(user, "groups/group-1")))).data().name, "Family Group");
  assert.equal((await assertSucceeds(getDoc(doc(user, `members/${uid}`)))).exists(), true);
  await assertFails(getDoc(doc(user, `members/another-${uid}`)));
  await assertFails(getDoc(doc(user, `audit/${uid}`)));
});

test("inactive members lose reads to their own membership and shared calendar", async () => {
  const uid = `former-${randomUUID()}`;
  const date = randomUUID();
  await seed(`members/${uid}`, { uid, email: "former@example.com", role: "user", active: false });
  await seed(`availability/${date}`, { date, status: "reserved" });
  const formerUser = env.authenticatedContext(uid, { email: "former@example.com" }).firestore();

  await assertFails(getDoc(doc(formerUser, `members/${uid}`)));
  await assertFails(getDoc(doc(formerUser, `availability/${date}`)));
  await assertFails(getDocs(collection(formerUser, "assignments")));
});
