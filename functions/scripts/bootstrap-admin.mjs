import { applicationDefault, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

const email = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  throw new Error("Set INITIAL_ADMIN_EMAIL to the first administrator's Google email address.");
}
const projectId = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID;
if (!projectId) throw new Error("Set GCLOUD_PROJECT or FIREBASE_PROJECT_ID to the intended Firebase project.");
initializeApp({
  ...(process.env.FIRESTORE_EMULATOR_HOST ? {} : { credential: applicationDefault() }),
  projectId,
});
const db = getFirestore();
const key = Buffer.from(email).toString("base64url");
await db.doc(`access/${key}`).set({ email, role: "admin", active: true, uid: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
console.log(`Seeded ${email} as an administrator in ${projectId}.`);
