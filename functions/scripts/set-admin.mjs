import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const uid = process.env.QUICKBOX_ADMIN_UID;
if (!uid) {
  throw new Error("Set QUICKBOX_ADMIN_UID to the Firebase Authentication UID of the first QuickBox administrator.");
}
initializeApp({ credential: applicationDefault() });
const auth = getAuth();
const user = await auth.getUser(uid);
await auth.setCustomUserClaims(uid, { ...(user.customClaims ?? {}), admin: true });
console.log(`Granted QuickBox administrator access to ${user.email ?? uid}. Sign out and sign back in to refresh the token.`);
