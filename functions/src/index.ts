import { initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { setGlobalOptions } from "firebase-functions/v2";
import { HttpsError, onCall, type CallableRequest } from "firebase-functions/v2/https";

setGlobalOptions({ region: "us-east4" });

initializeApp();
const db = getFirestore();
const emailKey = (email: string) => Buffer.from(email.trim().toLowerCase()).toString("base64url");
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const groupIds = Array.from({ length: 6 }, (_, index) => `group-${index + 1}`);

async function ensureGroups() {
  const refs = groupIds.map((id) => db.doc(`groups/${id}`));
  await db.runTransaction(async (tx) => {
    const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
    snapshots.forEach((snapshot, index) => {
      if (!snapshot.exists) tx.create(refs[index], { id: groupIds[index], name: `Group ${index + 1}`, emails: [], updatedAt: FieldValue.serverTimestamp() });
    });
  });
}

function requireAuth(request: CallableRequest<unknown>) {
  const auth = request.auth;
  if (!auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const email = typeof auth.token.email === "string" ? auth.token.email.toLowerCase() : "";
  if (!email || auth.token.email_verified !== true || auth.token.firebase?.sign_in_provider !== "google.com") {
    throw new HttpsError("permission-denied", "Use a verified Google account to access this site.");
  }
  return { uid: auth.uid, email };
}

async function requireMember(uid: string) {
  const snap = await db.doc(`members/${uid}`).get();
  if (!snap.exists || snap.data()?.active !== true) throw new HttpsError("permission-denied", "This account is not approved.");
  return snap.data() as { email: string; role: "admin" | "user"; active: boolean };
}

async function requireAdmin(uid: string) {
  const member = await requireMember(uid);
  if (member.role !== "admin") throw new HttpsError("permission-denied", "Administrator access is required.");
  return member;
}

async function transactionMember(tx: FirebaseFirestore.Transaction, uid: string) {
  const snap = await tx.get(db.doc(`members/${uid}`));
  if (!snap.exists || snap.data()?.active !== true) throw new HttpsError("permission-denied", "This account is not approved.");
  return snap.data() as { email: string; role: "admin" | "user"; active: boolean };
}

function monthKeys(start: string, checkout: string) {
  const months = new Set<string>();
  const cursor = new Date(`${start}T12:00:00Z`);
  const end = new Date(`${checkout}T12:00:00Z`);
  for (; cursor < end; cursor.setUTCDate(cursor.getUTCDate() + 1)) months.add(cursor.toISOString().slice(0, 7));
  return [...months];
}

function validateDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !datePattern.test(value)) throw new HttpsError("invalid-argument", `Invalid ${field}.`);
  const parsed = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new HttpsError("invalid-argument", `Invalid ${field}.`);
  return value;
}

async function transactionCanEditMonths(tx: FirebaseFirestore.Transaction, uid: string, months: string[]) {
  const member = await transactionMember(tx, uid);
  if (member.role === "admin") return member;
  const assignments = await Promise.all(months.map((month) => tx.get(db.doc(`assignments/${month}`))));
  if (assignments.some((doc) => !doc.exists || typeof doc.data()?.groupId !== "string")) {
    throw new HttpsError("permission-denied", "You are not assigned to every month in this date range.");
  }
  const ids = [...new Set(assignments.map((doc) => doc.data()!.groupId as string))];
  const groups = await Promise.all(ids.map((id) => tx.get(db.doc(`groups/${id}`))));
  const email = member.email.trim().toLowerCase();
  if (groups.some((group) => !group.exists || !(group.data()?.emails as string[] | undefined)?.includes(email))) {
    throw new HttpsError("permission-denied", "You are not assigned to every month in this date range.");
  }
  return member;
}

export const bootstrapSession = onCall(async (request) => {
  const { uid, email } = requireAuth(request);
  const accessRef = db.doc(`access/${emailKey(email)}`);
  const memberRef = db.doc(`members/${uid}`);
  let role: "admin" | "user" = "user";
  await db.runTransaction(async (tx) => {
    const accessSnap = await tx.get(accessRef);
    if (!accessSnap.exists || accessSnap.data()?.active !== true) throw new HttpsError("permission-denied", "This Google account has not been approved.");
    const access = accessSnap.data()!;
    role = access.role as "admin" | "user";
    const previousUid = access.uid as string | null | undefined;
    if (previousUid && previousUid !== uid) tx.set(db.doc(`members/${previousUid}`), { active: false, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(memberRef, { uid, email, role, active: true, updatedAt: FieldValue.serverTimestamp() });
    tx.set(accessRef, { ...access, uid, email, updatedAt: FieldValue.serverTimestamp() });
  });
  await ensureGroups();
  return { uid, email, role, displayName: (await memberRef.get()).data()?.displayName as string | undefined };
});

export const validateSession = onCall(async (request) => {
  const { uid, email } = requireAuth(request);
  const accessRef = db.doc(`access/${emailKey(email)}`);
  const [member, access] = await Promise.all([requireMember(uid), accessRef.get()]);
  if (!access.exists || access.data()?.active !== true || access.data()?.uid !== uid) {
    throw new HttpsError("permission-denied", "This account is no longer approved.");
  }
  return { uid, email, role: member.role, displayName: (await db.doc(`members/${uid}`).get()).data()?.displayName as string | undefined };
});

export const updateProfile = onCall(async (request) => {
  const { uid } = requireAuth(request);
  await requireMember(uid);
  const input = request.data as { displayName?: unknown };
  if (typeof input.displayName !== "string") throw new HttpsError("invalid-argument", "Enter a name.");
  const displayName = input.displayName.trim();
  if (!displayName || displayName.length > 80) throw new HttpsError("invalid-argument", "Name must be between 1 and 80 characters.");
  await db.doc(`members/${uid}`).update({ displayName, updatedAt: FieldValue.serverTimestamp() });
  return { displayName };
});

export const listAdminData = onCall(async (request) => {
  const { uid } = requireAuth(request);
  await requireAdmin(uid);
  await ensureGroups();
  const [access, auditDocs] = await Promise.all([
    db.collection("access").get(),
    db.collection("audit").orderBy("at", "desc").limit(100).get(),
  ]);
  return {
    users: access.docs.map((doc) => ({
      email: doc.data().email as string,
      role: doc.data().role as "admin" | "user",
      active: doc.data().active === true,
      uid: (doc.data().uid as string | undefined) ?? null,
    })),
    audit: auditDocs.docs.map((doc) => {
      const value = doc.data();
      return { id: doc.id, uid: value.uid, email: value.email, action: value.action, details: value.details, at: value.at?.toDate?.().toISOString() ?? null };
    }),
    groups: (await db.collection("groups").orderBy("id").get()).docs.map((doc) => ({ id: doc.id, name: doc.data().name as string, emails: doc.data().emails as string[] ?? [] })),
    specialGroups: Object.fromEntries((await db.collection("yearSettings").get()).docs.map((doc) => [doc.id, doc.data().specialGroupId ?? null])),
  };
});

export const listMonthOwners = onCall(async (request) => {
  const { uid } = requireAuth(request);
  await requireMember(uid);
  await ensureGroups();
  const assignments = await db.collection("assignments").get();
  const groups = await db.collection("groups").get();
  const groupMap = new Map(groups.docs.map((group) => [group.id, { id: group.id, name: group.data().name as string, emails: group.data().emails as string[] ?? [] }]));
  const owners: Record<string, { id: string; name: string; emails: string[] }> = {};
  for (const assignment of assignments.docs) {
    const group = typeof assignment.data().groupId === "string" ? groupMap.get(assignment.data().groupId as string) : undefined;
    if (group) owners[assignment.id] = group;
  }
  return { owners, groups: [...groupMap.values()] };
});

export const setApprovedUser = onCall(async (request) => {
  const { uid, email: actorEmail } = requireAuth(request);
  await requireAdmin(uid);
  const input = request.data as { email?: unknown; role?: unknown; active?: unknown };
  if (typeof input.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) throw new HttpsError("invalid-argument", "Enter a valid email address.");
  if (input.role !== "admin" && input.role !== "user") throw new HttpsError("invalid-argument", "Invalid role.");
  if (typeof input.active !== "boolean") throw new HttpsError("invalid-argument", "Invalid account status.");
  const targetEmail = input.email.trim().toLowerCase();
  if (targetEmail === actorEmail && (input.role !== "admin" || input.active !== true)) {
    throw new HttpsError("failed-precondition", "Ask another administrator to change your own access.");
  }
  const ref = db.doc(`access/${emailKey(targetEmail)}`);
  await db.runTransaction(async (tx) => {
    const actor = await transactionMember(tx, uid);
    if (actor.role !== "admin") throw new HttpsError("permission-denied", "Administrator access is required.");
    const prior = await tx.get(ref);
    if (prior.exists && prior.data()?.role === "admin" && prior.data()?.active === true && (input.role !== "admin" || input.active !== true)) {
      const activeAdmins = await tx.get(db.collection("access").where("role", "==", "admin").where("active", "==", true));
      if (activeAdmins.size <= 1) throw new HttpsError("failed-precondition", "At least one active administrator must remain.");
    }
    const oldUid = prior.data()?.uid as string | undefined;
    tx.set(ref, { email: targetEmail, role: input.role, active: input.active, uid: oldUid ?? null, updatedAt: FieldValue.serverTimestamp() });
    if (oldUid) tx.set(db.doc(`members/${oldUid}`), { email: targetEmail, role: input.role, active: input.active, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.create(db.collection("audit").doc(), { uid, email: actorEmail, action: "user_access_changed", details: { email: targetEmail, role: input.role, active: input.active }, at: FieldValue.serverTimestamp() });
  });
  return { ok: true };
});

export const assignMonth = onCall(async (request) => {
  const { uid, email } = requireAuth(request);
  await requireAdmin(uid);
  const input = request.data as { month?: unknown; groupId?: unknown };
  if (typeof input.month !== "string" || !monthPattern.test(input.month)) throw new HttpsError("invalid-argument", "Choose a valid month.");
  if (input.groupId !== null && (typeof input.groupId !== "string" || !groupIds.includes(input.groupId))) throw new HttpsError("invalid-argument", "Choose a valid group.");
  await ensureGroups();
  const ref = db.doc(`assignments/${input.month}`);
  await db.runTransaction(async (tx) => {
    const actor = await transactionMember(tx, uid);
    if (actor.role !== "admin") throw new HttpsError("permission-denied", "Administrator access is required.");
    const previous = await tx.get(ref);
    tx.set(ref, { month: input.month, groupId: input.groupId, updatedAt: FieldValue.serverTimestamp(), updatedBy: uid });
    tx.create(db.collection("audit").doc(), { uid, email, action: "month_assignment_changed", details: { month: input.month, groupId: input.groupId, previousGroupId: previous.data()?.groupId ?? null }, at: FieldValue.serverTimestamp() });
  });
  return { ok: true };
});

export const setGroup = onCall(async (request) => {
  const { uid, email: actorEmail } = requireAuth(request);
  await requireAdmin(uid);
  const input = request.data as { groupId?: unknown; name?: unknown; emails?: unknown };
  if (typeof input.groupId !== "string" || !groupIds.includes(input.groupId)) throw new HttpsError("invalid-argument", "Choose a valid group.");
  if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 60) throw new HttpsError("invalid-argument", "Group name must be between 1 and 60 characters.");
  if (!Array.isArray(input.emails) || input.emails.length > 30 || input.emails.some((value) => typeof value !== "string")) throw new HttpsError("invalid-argument", "Invalid group email list.");
  const name = input.name.trim();
  const emails = [...new Set((input.emails as string[]).map((value) => value.trim().toLowerCase()))];
  if (emails.some((value) => !/^[^\s@]+@gmail\.com$/.test(value))) throw new HttpsError("invalid-argument", "Group members must use Gmail addresses.");
  const ref = db.doc(`groups/${input.groupId}`);
  await db.runTransaction(async (tx) => {
    const actor = await transactionMember(tx, uid);
    if (actor.role !== "admin") throw new HttpsError("permission-denied", "Administrator access is required.");
    const groupRefs = groupIds.map((id) => db.doc(`groups/${id}`));
    const current = await Promise.all(groupRefs.map((groupRef) => tx.get(groupRef)));
    const collision = current.some((snapshot) => snapshot.exists && snapshot.id !== input.groupId && (snapshot.data()?.emails as string[] | undefined)?.some((value) => emails.includes(value)));
    if (collision) throw new HttpsError("failed-precondition", "Each Gmail address can belong to only one group.");
    const previous = await tx.get(ref);
    tx.set(ref, { id: input.groupId, name, emails, updatedAt: FieldValue.serverTimestamp() });
    tx.create(db.collection("audit").doc(), { uid, email: actorEmail, action: "group_changed", details: { groupId: input.groupId, name, emails, previousEmails: previous.data()?.emails ?? [] }, at: FieldValue.serverTimestamp() });
  });
  return { ok: true };
});

export const setSpecialGroup = onCall(async (request) => {
  const { uid, email } = requireAuth(request);
  await requireAdmin(uid);
  const input = request.data as { year?: unknown; groupId?: unknown };
  if (typeof input.year !== "number" || !Number.isInteger(input.year) || input.year < 2000 || input.year > 9999) throw new HttpsError("invalid-argument", "Choose a valid year.");
  if (input.groupId !== null && (typeof input.groupId !== "string" || !groupIds.includes(input.groupId))) throw new HttpsError("invalid-argument", "Choose a valid group.");
  await ensureGroups();
  const ref = db.doc(`yearSettings/${input.year}`);
  await db.runTransaction(async (tx) => {
    const actor = await transactionMember(tx, uid);
    if (actor.role !== "admin") throw new HttpsError("permission-denied", "Administrator access is required.");
    const previous = await tx.get(ref);
    tx.set(ref, { year: input.year, specialGroupId: input.groupId, updatedAt: FieldValue.serverTimestamp(), updatedBy: uid });
    tx.create(db.collection("audit").doc(), { uid, email, action: "special_group_changed", details: { year: input.year, groupId: input.groupId, previousGroupId: previous.data()?.specialGroupId ?? null }, at: FieldValue.serverTimestamp() });
  });
  return { ok: true };
});

export const setAvailability = onCall(async (request) => {
  const { uid, email } = requireAuth(request);
  const input = request.data as { startDate?: unknown; checkoutDate?: unknown; status?: unknown; note?: unknown };
  const startDate = validateDate(input.startDate, "check-in date");
  const checkoutDate = validateDate(input.checkoutDate, "checkout date");
  if (checkoutDate <= startDate) throw new HttpsError("invalid-argument", "Checkout must be after check-in.");
  const days = Math.round((Date.parse(`${checkoutDate}T12:00:00Z`) - Date.parse(`${startDate}T12:00:00Z`)) / 86_400_000);
  if (days > 499) throw new HttpsError("invalid-argument", "A single edit can cover at most 499 nights.");
  if (input.status !== "available" && input.status !== "reserved" && input.status !== "blocked" && input.status !== "cleaning") throw new HttpsError("invalid-argument", "Choose a valid availability status.");
  if (input.note !== undefined && (typeof input.note !== "string" || input.note.length > 240)) throw new HttpsError("invalid-argument", "Notes must be 240 characters or fewer.");
  const note = (input.note as string | undefined)?.trim() ?? "";
  const reservationId = input.status === "reserved" ? randomUUID() : undefined;
  const months = monthKeys(startDate, checkoutDate);
  await db.runTransaction(async (tx) => {
    const member = await transactionCanEditMonths(tx, uid, months);
    const cursor = new Date(`${startDate}T12:00:00Z`);
    for (let i = 0; i < days; i += 1) {
      const date = cursor.toISOString().slice(0, 10);
      const value: Record<string, unknown> = { date, status: input.status, note, updatedAt: FieldValue.serverTimestamp(), updatedBy: uid, updatedByEmail: member.email };
      if (reservationId) value.reservationId = reservationId;
      tx.set(db.doc(`availability/${date}`), value);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    tx.create(db.collection("audit").doc(), { uid, email, action: "availability_changed", details: { startDate, checkoutDate, status: input.status, note }, at: FieldValue.serverTimestamp() });
  });
  return { ok: true, nights: days, reservationId: reservationId ?? null };
});

export const removeAvailability = onCall(async (request) => {
  const { uid, email } = requireAuth(request);
  const input = request.data as { startDate?: unknown; checkoutDate?: unknown };
  const startDate = validateDate(input.startDate, "start date");
  const checkoutDate = validateDate(input.checkoutDate, "end date");
  if (checkoutDate <= startDate) throw new HttpsError("invalid-argument", "End date must be after start date.");
  const days = Math.round((Date.parse(`${checkoutDate}T12:00:00Z`) - Date.parse(`${startDate}T12:00:00Z`)) / 86_400_000);
  if (days > 499) throw new HttpsError("invalid-argument", "A single edit can cover at most 499 nights.");
  await db.runTransaction(async (tx) => {
    await transactionCanEditMonths(tx, uid, monthKeys(startDate, checkoutDate));
    const cursor = new Date(`${startDate}T12:00:00Z`);
    for (let i = 0; i < days; i += 1) {
      tx.delete(db.doc(`availability/${cursor.toISOString().slice(0, 10)}`));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    tx.create(db.collection("audit").doc(), { uid, email, action: "availability_removed", details: { startDate, checkoutDate }, at: FieldValue.serverTimestamp() });
  });
  return { ok: true, nights: days };
});
