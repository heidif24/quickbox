import { initializeApp } from "firebase-admin/app";
import { FieldValue, GeoPoint, Timestamp, getFirestore } from "firebase-admin/firestore";
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import { logger } from "firebase-functions";
import { getMessaging } from "firebase-admin/messaging";
import { getStorage } from "firebase-admin/storage";
import { HttpsError, onCall, onRequest } from "firebase-functions/v2/https";
import { defineSecret, defineString } from "firebase-functions/params";
import { onSchedule } from "firebase-functions/v2/scheduler";

initializeApp();
const db = getFirestore();
const RADIUS_METRES = 8_000;
const MAX_OFFERS = 8;
const MOLLIE_API_KEY = defineSecret("MOLLIE_API_KEY");
const MOLLIE_PROFILE_ID = defineSecret("MOLLIE_PROFILE_ID");
const MOLLIE_CLIENT_ID = defineSecret("MOLLIE_CLIENT_ID");
const MOLLIE_CLIENT_SECRET = defineSecret("MOLLIE_CLIENT_SECRET");
const MOLLIE_REDIRECT_URI = defineSecret("MOLLIE_REDIRECT_URI");
const MOLLIE_ORGANIZATION_ID = defineSecret("MOLLIE_ORGANIZATION_ID");
const QUICKBOX_PIN_ENCRYPTION_KEY = defineSecret("QUICKBOX_PIN_ENCRYPTION_KEY");
const QUICKBOX_APP_URL = defineString("QUICKBOX_APP_URL", { default: "https://quickbox-heidif24.vercel.app" });

function distanceMetres(a: GeoPoint, b: GeoPoint): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = radians(b.latitude - a.latitude);
  const dLng = radians(b.longitude - a.longitude);
  const lat1 = radians(a.latitude);
  const lat2 = radians(b.latitude);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export const dispatchNewDelivery = onDocumentCreated({ document: "deliveries/{deliveryId}", region: "europe-west1" }, async (event) => {
  const snapshot = event.data;
  if (!snapshot) return;
  const delivery = snapshot.data();
  if (delivery.status !== "searching") return;
  const pickupPoint = delivery.pickupPoint;
  if (!(pickupPoint instanceof GeoPoint)) {
    await snapshot.ref.update({
      dispatchStatus: "pickup_location_missing",
      dispatchUpdatedAt: FieldValue.serverTimestamp(),
    });
    return;
  }

  const courierSnapshot = await db.collection("couriers")
    .where("approved", "==", true)
    .where("available", "==", true)
    .get();

  const nearby = courierSnapshot.docs.flatMap((courierDoc) => {
    const courier = courierDoc.data();
    const location = courier.location;
    if (typeof courier.mollieOrganizationId !== "string" || courier.mollieSettlementStatus !== "enabled") return [];
    if (!(location instanceof GeoPoint)) return [];
    const distance = distanceMetres(pickupPoint, location);
    return distance <= RADIUS_METRES
      ? [{ uid: courierDoc.id, distance }]
      : [];
  }).sort((a, b) => a.distance - b.distance).slice(0, MAX_OFFERS);

  if (nearby.length === 0) {
    await snapshot.ref.update({
      dispatchStatus: "no_nearby_couriers",
      dispatchUpdatedAt: FieldValue.serverTimestamp(),
    });
    return;
  }

  const batch = db.batch();
  for (const courier of nearby) {
    const offerRef = db.collection("deliveryOffers").doc(`${courier.uid}_${snapshot.id}`);
    batch.create(offerRef, {
      courierUid: courier.uid,
      deliveryId: snapshot.id,
      status: "offered",
      distanceMetres: Math.round(courier.distance),
      createdAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + 120_000),
    });
  }
  batch.update(snapshot.ref, {
    dispatchStatus: "offers_sent",
    offersSent: nearby.length,
    dispatchUpdatedAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();
  logger.info("Dispatched delivery offers", { deliveryId: snapshot.id, count: nearby.length });
});

export const closeOffersAfterAssignment = onDocumentUpdated({ document: "deliveries/{deliveryId}", region: "europe-west1" }, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after || before.status === after.status) return;
  if (!["accepted", "collected", "delivered", "cancelled"].includes(after.status)) return;

  const offers = await db.collection("deliveryOffers")
    .where("deliveryId", "==", event.params.deliveryId)
    .where("status", "==", "offered")
    .get();
  if (offers.empty) return;

  const batch = db.batch();
  for (const offer of offers.docs) {
    const acceptedCourier = after.courierUid && offer.data().courierUid === after.courierUid;
    batch.update(offer.ref, {
      status: acceptedCourier && after.status !== "cancelled" ? "accepted" : "closed",
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
});


export const approveCourier = onCall({ region: "europe-west1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  if (request.auth.token.admin !== true) {
    throw new HttpsError("permission-denied", "QuickBox administrator access is required.");
  }
  const uid = typeof request.data?.uid === "string" ? request.data.uid.trim() : "";
  if (!uid || uid.length > 128) throw new HttpsError("invalid-argument", "A valid courier user ID is required.");

  const courierRef = db.collection("couriers").doc(uid);
  const courierSnapshot = await courierRef.get();
  if (!courierSnapshot.exists) throw new HttpsError("not-found", "Courier profile not found.");

  await courierRef.update({
    approved: true,
    available: false,
    reviewedBy: request.auth.uid,
    reviewedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  return { uid, approved: true };
});


export const notifyCourierOfOffer = onDocumentCreated({
  document: "deliveryOffers/{offerId}",
  region: "europe-west1",
}, async (event) => {
  const offer = event.data?.data();
  if (!offer || typeof offer.courierUid !== "string" || typeof offer.deliveryId !== "string") return;

  const tokenSnapshot = await db.collection("deviceTokens").doc(offer.courierUid).get();
  const token = tokenSnapshot.data()?.token;
  if (typeof token !== "string" || !token) return;

  const deliverySnapshot = await db.collection("deliveries").doc(offer.deliveryId).get();
  if (!deliverySnapshot.exists) return;
  const delivery = deliverySnapshot.data()!;
  try {
    await getMessaging().send({
      token,
      data: {
        title: "A QuickBox delivery is nearby",
        body: `${String(delivery.item ?? "New delivery")} · ${Math.round(Number(offer.distanceMetres ?? 0))} m away`,
        deliveryId: offer.deliveryId,
        url: "/",
      },
      webpush: {
        headers: { Urgency: "high" },
        fcmOptions: { link: "/" },
      },
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token") {
      await tokenSnapshot.ref.delete();
    } else {
      logger.error("Could not notify courier about delivery offer", { courierUid: offer.courierUid, error });
    }
  }
});



// Trusted delivery lifecycle. Client apps should call these functions instead of
// writing delivery assignment or completion fields directly.
import { createHash, randomInt, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";

function pinDigest(pin: string, deliveryId: string, uid: string) {
  return createHash("sha256").update(`${deliveryId}:${uid}:${pin}`).digest("hex");
}
function newPin() { return String(randomInt(0, 1_000_000)).padStart(6, "0"); }
function requireText(value: unknown, label: string, max = 300) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new HttpsError("invalid-argument", `${label} is required.`);
  }
  return value.trim();
}

export const createDelivery = onCall({ region: "europe-west1", secrets: [QUICKBOX_PIN_ENCRYPTION_KEY] }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to create a delivery.");
  const customerProfile = await db.collection("users").doc(request.auth.uid).get();
  if (!customerProfile.exists || customerProfile.data()?.role !== "customer") {
    throw new HttpsError("permission-denied", "A customer account is required to create a delivery.");
  }
  const data = request.data ?? {};
  const item = requireText(data.item, "Item", 120);
  const category = requireText(data.category, "Category", 40);
  const pickupAddress = requireText(data.pickupAddress, "Collection address", 240);
  const dropoffAddress = requireText(data.dropoffAddress, "Delivery address", 240);
  const note = typeof data.note === "string" ? data.note.trim().slice(0, 500) : "";
  const priceMinor = Number(data.priceMinor);
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 200 || priceMinor > 50_000) {
    throw new HttpsError("invalid-argument", "The delivery offer must be between €2 and €500.");
  }
  const pickupPoint = data.pickupPoint;
  if (!pickupPoint || typeof pickupPoint.latitude !== "number" || typeof pickupPoint.longitude !== "number"
    || Math.abs(pickupPoint.latitude) > 90 || Math.abs(pickupPoint.longitude) > 180) {
    throw new HttpsError("invalid-argument", "A valid collection location is required.");
  }
  const platformFeeMinor = Math.round(priceMinor * 0.2);
  const courierFeeMinor = priceMinor - platformFeeMinor;
  const pickupPin = newPin();
  const dropoffPin = newPin();
  const ref = db.collection("deliveries").doc();
  const secretRef = db.collection("deliverySecrets").doc(ref.id);
  const createBatch = db.batch();
  createBatch.create(ref, {
    customerUid: request.auth.uid, item, category, pickupAddress, dropoffAddress, note,
    priceMinor, courierFeeMinor, platformFeeMinor, status: "awaiting_payment", paymentStatus: "unpaid", courierUid: null,
    pickupPoint: new GeoPoint(pickupPoint.latitude, pickupPoint.longitude), dropoffPoint: null,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), dispatchStatus: "queued",
  });
  createBatch.create(secretRef, {
    customerUid: request.auth.uid,
    pickupPinHash: pinDigest(pickupPin, ref.id, request.auth.uid),
    dropoffPinHash: pinDigest(dropoffPin, ref.id, request.auth.uid),
    pickupPinCiphertext: encryptPin(pickupPin, QUICKBOX_PIN_ENCRYPTION_KEY.value()),
    dropoffPinCiphertext: encryptPin(dropoffPin, QUICKBOX_PIN_ENCRYPTION_KEY.value()),
    pickupPinAttempts: 0, dropoffPinAttempts: 0, createdAt: FieldValue.serverTimestamp(),
  });
  await createBatch.commit();
  return { deliveryId: ref.id, priceMinor, courierFeeMinor, platformFeeMinor, status: "awaiting_payment" };
});

export const acceptDelivery = onCall({ region: "europe-west1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to accept a delivery.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const uid = request.auth.uid;
  const userProfile = await db.collection("users").doc(uid).get();
  if (userProfile.data()?.role !== "courier") throw new HttpsError("permission-denied", "Courier account required.");
  const deliveryRef = db.collection("deliveries").doc(deliveryId);
  const offerRef = db.collection("deliveryOffers").doc(`${uid}_${deliveryId}`);
  await db.runTransaction(async (tx) => {
    const [deliverySnap, offerSnap, courierSnap] = await Promise.all([
      tx.get(deliveryRef), tx.get(offerRef), tx.get(db.collection("couriers").doc(uid)),
    ]);
    if (!deliverySnap.exists) throw new HttpsError("not-found", "Delivery not found.");
    const courier = courierSnap.data();
    const offer = offerSnap.data();
    if (!courier || courier.approved !== true || courier.available !== true) {
      throw new HttpsError("permission-denied", "An approved, available courier account is required.");
    }
    if (typeof courier.mollieOrganizationId !== "string" || !courier.mollieOrganizationId.startsWith("org_") || courier.mollieSettlementStatus !== "enabled") {
      throw new HttpsError("failed-precondition", "Complete Mollie business verification before accepting paid jobs.");
    }
    if (!offer || offer.status !== "offered" || !offer.expiresAt || offer.expiresAt.toMillis() <= Date.now()) {
      throw new HttpsError("deadline-exceeded", "This delivery offer has expired.");
    }
    const delivery = deliverySnap.data()!;
    if (delivery.status !== "searching" || delivery.courierUid) {
      throw new HttpsError("already-exists", "This delivery has already been assigned.");
    }
    if (delivery.refundStatus === "processing") throw new HttpsError("failed-precondition", "A refund is being processed for this delivery.");
    tx.update(deliveryRef, { courierUid: uid, status: "accepted", acceptedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    tx.update(offerRef, { status: "accepted", updatedAt: FieldValue.serverTimestamp() });
    tx.update(db.collection("couriers").doc(uid), { available: false, updatedAt: FieldValue.serverTimestamp() });
    const walletRef = db.collection("wallets").doc(uid);
    tx.set(walletRef, { pendingMinor: FieldValue.increment(Number(delivery.courierFeeMinor ?? 0)), currency: "EUR", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.create(db.collection("ledger").doc(`${deliveryId}_courier_pending`), {
      uid, deliveryId, type: "courier_pending", amountMinor: Number(delivery.courierFeeMinor),
      currency: "EUR", provider: "mollie", providerPaymentId: delivery.molliePaymentId ?? null,
      createdAt: FieldValue.serverTimestamp(),
    });
  });
  return { deliveryId, status: "accepted" };
});

export const verifyDeliveryHandover = onCall({ region: "europe-west1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const phase = request.data?.phase;
  const pin = requireText(request.data?.pin, "Six-digit handover PIN", 6);
  if (!/^\d{6}$/.test(pin) || (phase !== "pickup" && phase !== "dropoff")) {
    throw new HttpsError("invalid-argument", "Enter the six-digit PIN for the requested handover.");
  }
  const uid = request.auth.uid;
  const proofPath = requireText(request.data?.proofPath, "Photo proof path", 500);
  const phaseName = phase === "pickup" ? "pickup" : "dropoff";
  const expectedPrefix = `deliveryProofs/${deliveryId}/${phaseName}/`;
  if (!proofPath.startsWith(expectedPrefix)) throw new HttpsError("invalid-argument", "The proof photo path is invalid.");
  const proofFile = getStorage().bucket().file(proofPath);
  let proofMetadata;
  try { [proofMetadata] = await proofFile.getMetadata(); }
  catch { throw new HttpsError("failed-precondition", "Upload the handover photo before verifying the PIN."); }
  const custom = proofMetadata.metadata ?? {};
  if (custom.uid !== uid || custom.deliveryId !== deliveryId || custom.phase !== phaseName
    || !String(proofMetadata.contentType ?? "").startsWith("image/") || Number(proofMetadata.size ?? 0) > 10 * 1024 * 1024) {
    throw new HttpsError("permission-denied", "The uploaded proof photo does not match this handover.");
  }
  const ref = db.collection("deliveries").doc(deliveryId);
  const secretRef = db.collection("deliverySecrets").doc(deliveryId);
  const pinIsValid = await db.runTransaction(async (tx) => {
    const [snap, secretSnap] = await Promise.all([tx.get(ref), tx.get(secretRef)]);
    if (!snap.exists || !secretSnap.exists) throw new HttpsError("not-found", "Delivery or handover secret not found.");
    const delivery = snap.data()!;
    const secrets = secretSnap.data()!;
    if (delivery.courierUid !== uid) throw new HttpsError("permission-denied", "Only the assigned courier can verify this handover.");
    if (delivery.paymentStatus !== "paid") throw new HttpsError("failed-precondition", "The customer payment has not been confirmed.");
    const expectedStatus = phase === "pickup" ? "accepted" : "collected";
    const nextStatus = phase === "pickup" ? "collected" : "delivered";
    const hashField = phase === "pickup" ? "pickupPinHash" : "dropoffPinHash";
    const attemptsField = phase === "pickup" ? "pickupPinAttempts" : "dropoffPinAttempts";
    const ciphertextField = phase === "pickup" ? "pickupPinCiphertext" : "dropoffPinCiphertext";
    if (delivery.status !== expectedStatus) throw new HttpsError("failed-precondition", "This handover is not available at the current delivery stage.");
    if (Number(secrets[attemptsField] ?? 0) >= 10) throw new HttpsError("resource-exhausted", "Too many incorrect PIN attempts. Contact QuickBox support.");
    if (secrets[hashField] !== pinDigest(pin, deliveryId, delivery.customerUid)) {
      tx.update(secretRef, { [attemptsField]: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
      return false;
    }
    tx.update(ref, {
      status: nextStatus,
      [phase === "pickup" ? "pickupVerifiedAt" : "deliveredAt"]: FieldValue.serverTimestamp(),
      [phase === "pickup" ? "pickupProofPath" : "dropoffProofPath"]: proofPath,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(secretRef, { [hashField]: FieldValue.delete(), [attemptsField]: FieldValue.delete(), [ciphertextField]: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
    return true;
  });
  if (!pinIsValid) throw new HttpsError("permission-denied", "The handover PIN is incorrect.");
  return { deliveryId, status: phase === "pickup" ? "collected" : "delivered" };
});

export const cancelDelivery = onCall({
  region: "europe-west1", secrets: [MOLLIE_API_KEY],
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const ref = db.collection("deliveries").doc(deliveryId);
  const claim = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Delivery not found.");
    const data = snap.data()!;
    if (data.customerUid !== request.auth!.uid) throw new HttpsError("permission-denied", "Only the customer can cancel this request.");
    if (data.status === "cancelled") return { data, alreadyCancelled: true };
    if (data.status !== "searching") throw new HttpsError("failed-precondition", "An assigned delivery cannot be cancelled here. Contact support.");
    if (data.refundStatus === "processing" && data.refundOperationId !== "customer_cancel") {
      throw new HttpsError("failed-precondition", "Another refund operation is already in progress.");
    }
    if (data.paymentStatus === "paid") tx.update(ref, { refundStatus: "processing", refundOperationId: "customer_cancel", updatedAt: FieldValue.serverTimestamp() });
    return { data, alreadyCancelled: false };
  });
  const data = claim.data;
  if (claim.alreadyCancelled) return { deliveryId, status: "cancelled" };
  let refund: Record<string, any> | null = null;
  const refundRemaining = Math.max(0, Number(data.priceMinor) - Number(data.refundAmountMinor ?? 0));
  if (data.paymentStatus === "paid" && data.molliePaymentId && refundRemaining > 0) {
    refund = await mollieRequest(`/payments/${data.molliePaymentId}/refunds`, "POST", {
      amount: { currency: "EUR", value: (refundRemaining / 100).toFixed(2) },
      description: `QuickBox cancellation ${deliveryId.slice(-8)}`,
    }, undefined, stableIdempotencyKey(`refund:cancel:${deliveryId}`));
    await db.collection("ledger").doc(`${deliveryId}_customer_cancel_refund`).set({
      uid: data.customerUid, deliveryId, type: "customer_refund",
      amountMinor: refundRemaining, currency: "EUR", provider: "mollie",
      providerRefundId: refund.id, createdAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    await db.collection("ledger").doc(`${deliveryId}_platform_fee_reversed`).set({
      uid: "platform", deliveryId, type: "platform_commission_reversed",
      amountMinor: -Number(data.platformFeeMinor ?? 0), currency: "EUR",
      provider: "mollie", providerRefundId: refund.id, createdAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  }
  await ref.update({
    status: "cancelled", refundStatus: refund?.status ?? data.refundStatus ?? null,
    refundAmountMinor: Number(data.refundAmountMinor ?? 0) + refundRemaining,
    refundOperationId: FieldValue.delete(),
    cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
  await db.collection("deliverySecrets").doc(deliveryId).delete();
  return { deliveryId, status: "cancelled", refundStatus: refund?.status ?? null };
});


/** Mirror courier GPS to assigned active jobs so customers can read a delivery-scoped
 * location without being granted access to the courier's entire profile. */
export const mirrorCourierLocationToDeliveries = onDocumentUpdated({
  document: "couriers/{courierUid}", region: "europe-west1",
}, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!after || !after.location || (before?.location?.latitude === after.location.latitude
    && before?.location?.longitude === after.location.longitude)) return;
  const active = await db.collection("deliveries")
    .where("courierUid", "==", event.params.courierUid)
    .where("status", "in", ["accepted", "collected"])
    .get();
  if (active.empty) return;
  const batch = db.batch();
  for (const delivery of active.docs) {
    batch.update(delivery.ref, {
      courierLocation: after.location,
      courierLocationUpdatedAt: FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
});


/** Expire stale courier offers and fan the still-unassigned request out to the
 * next nearest available couriers. Runs once per minute via Cloud Scheduler. */
export const expireAndRedispatchOffers = onSchedule({
  schedule: "every 1 minutes",
  region: "europe-west1",
  timeZone: "Europe/Amsterdam",
}, async () => {
  const now = Timestamp.now();
  const expired = await db.collection("deliveryOffers")
    .where("status", "==", "offered")
    .where("expiresAt", "<=", now)
    .limit(400)
    .get();
  if (expired.empty) return;
  const deliveryIds = new Set<string>();
  const expiryBatch = db.batch();
  for (const offer of expired.docs) {
    expiryBatch.update(offer.ref, { status: "expired", updatedAt: FieldValue.serverTimestamp() });
    const id = offer.data().deliveryId;
    if (typeof id === "string") deliveryIds.add(id);
  }
  await expiryBatch.commit();

  for (const deliveryId of deliveryIds) {
    const deliveryRef = db.collection("deliveries").doc(deliveryId);
    const deliverySnap = await deliveryRef.get();
    if (!deliverySnap.exists || deliverySnap.data()?.status !== "searching") continue;
    const delivery = deliverySnap.data()!;
    if (!(delivery.pickupPoint instanceof GeoPoint)) continue;
    const [allOffers, couriers] = await Promise.all([
      db.collection("deliveryOffers").where("deliveryId", "==", deliveryId).get(),
      db.collection("couriers").where("approved", "==", true).where("available", "==", true).get(),
    ]);
    const stillActive = allOffers.docs.some((offer) => {
      const data = offer.data();
      return data.status === "offered" && data.expiresAt instanceof Timestamp && data.expiresAt.toMillis() > Date.now();
    });
    if (stillActive) continue;
    const alreadyOffered = new Set(allOffers.docs.map((offer) => offer.data().courierUid));
    const candidates = couriers.docs.flatMap((courierDoc) => {
      if (alreadyOffered.has(courierDoc.id) || typeof courierDoc.data().mollieOrganizationId !== "string" || courierDoc.data().mollieSettlementStatus !== "enabled") return [];
      const location = courierDoc.data().location;
      if (!(location instanceof GeoPoint)) return [];
      const distance = distanceMetres(delivery.pickupPoint as GeoPoint, location);
      return distance <= RADIUS_METRES ? [{ uid: courierDoc.id, distance }] : [];
    }).sort((a, b) => a.distance - b.distance).slice(0, MAX_OFFERS);
    if (candidates.length === 0) {
      await deliveryRef.update({ dispatchStatus: "no_more_couriers", dispatchUpdatedAt: FieldValue.serverTimestamp() });
      continue;
    }
    const batch = db.batch();
    for (const candidate of candidates) {
      batch.create(db.collection("deliveryOffers").doc(`${candidate.uid}_${deliveryId}`), {
        courierUid: candidate.uid, deliveryId, status: "offered",
        distanceMetres: Math.round(candidate.distance),
        createdAt: FieldValue.serverTimestamp(),
        expiresAt: Timestamp.fromMillis(Date.now() + 120_000),
      });
    }
    batch.update(deliveryRef, {
      dispatchStatus: "offers_resent",
      offersSent: FieldValue.increment(candidates.length),
      dispatchUpdatedAt: FieldValue.serverTimestamp(),
    });
    await batch.commit();
  }
});


function stableIdempotencyKey(seed: string) {
  const bytes = createHash("sha256").update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function encryptPin(pin: string, encodedKey: string) {
  const key = Buffer.from(encodedKey, "base64");
  if (key.length !== 32) throw new HttpsError("failed-precondition", "QuickBox PIN encryption key must be a base64-encoded 32-byte key.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(pin, "utf8"), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: encrypted.toString("base64") };
}
function decryptPin(value: { iv: string; tag: string; data: string }, encodedKey: string) {
  const key = Buffer.from(encodedKey, "base64");
  if (key.length !== 32) throw new HttpsError("failed-precondition", "QuickBox PIN encryption key is invalid.");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(value.iv, "base64"));
  decipher.setAuthTag(Buffer.from(value.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(value.data, "base64")), decipher.final()]).toString("utf8");
}
async function mollieRequest(path: string, method: string, body?: Record<string, unknown>, token?: string, idempotencyKey?: string) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token ?? MOLLIE_API_KEY.value()}`,
    Accept: "application/hal+json",
    "Content-Type": "application/json",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const response = await fetch(`https://api.mollie.com/v2${path}`, {
    method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, any>;
  if (!response.ok) {
    logger.error("Mollie API request failed", { path, status: response.status, detail: payload.detail ?? payload.title });
    throw new HttpsError("failed-precondition", `Mollie could not complete the request (${response.status}). Check QuickBox's Mollie account configuration.`);
  }
  return payload;
}

export const getHandoverPins = onCall({
  region: "europe-west1", secrets: [QUICKBOX_PIN_ENCRYPTION_KEY],
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const snap = await db.collection("deliveries").doc(deliveryId).get();
  if (!snap.exists) throw new HttpsError("not-found", "Delivery not found.");
  const data = snap.data()!;
  if (data.customerUid !== request.auth.uid) throw new HttpsError("permission-denied", "Only the customer can view handover PINs.");
  if (data.paymentStatus !== "paid" || !["searching", "accepted", "collected"].includes(data.status)) {
    throw new HttpsError("failed-precondition", "Handover PINs are available after payment is confirmed.");
  }
  const secretSnap = await db.collection("deliverySecrets").doc(deliveryId).get();
  if (!secretSnap.exists) throw new HttpsError("not-found", "Handover PINs are no longer available. Contact support if you need help.");
  const secrets = secretSnap.data()!;
  if (!secrets.pickupPinCiphertext && !secrets.dropoffPinCiphertext) throw new HttpsError("not-found", "Both handover PINs have already been used. Contact support if you need help.");
  return {
    pickupPin: secrets.pickupPinCiphertext ? decryptPin(secrets.pickupPinCiphertext, QUICKBOX_PIN_ENCRYPTION_KEY.value()) : null,
    dropoffPin: secrets.dropoffPinCiphertext ? decryptPin(secrets.dropoffPinCiphertext, QUICKBOX_PIN_ENCRYPTION_KEY.value()) : null,
  };
});

export const createMollieCheckout = onCall({
  region: "europe-west1", secrets: [MOLLIE_API_KEY, MOLLIE_PROFILE_ID],
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const ref = db.collection("deliveries").doc(deliveryId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Delivery not found.");
  const delivery = snap.data()!;
  if (delivery.customerUid !== request.auth.uid) throw new HttpsError("permission-denied", "Only the customer can pay for this delivery.");
  if (delivery.paymentStatus === "paid") return { paid: true, deliveryId };
  if (delivery.mollieCheckoutUrl && delivery.molliePaymentId && ["open", "pending"].includes(delivery.paymentStatus)) {
    return { checkoutUrl: delivery.mollieCheckoutUrl, paymentId: delivery.molliePaymentId };
  }
  if (delivery.status !== "awaiting_payment") throw new HttpsError("failed-precondition", "This delivery is not awaiting payment.");
  const profileId = MOLLIE_PROFILE_ID.value();
  if (!profileId.startsWith("pfl_")) throw new HttpsError("failed-precondition", "QuickBox Mollie profile ID is not configured.");
  const amount = { currency: "EUR", value: (Number(delivery.priceMinor) / 100).toFixed(2) };
  const webhookUrl = `https://europe-west1-${process.env.GCLOUD_PROJECT}.cloudfunctions.net/mollieWebhook`;
  const paymentAttempt = Number(delivery.paymentAttempt ?? 0) + 1;
  const payment = await mollieRequest("/payments", "POST", {
    amount,
    profileId,
    description: `QuickBox delivery ${deliveryId.slice(-8)}`,
    redirectUrl: `${QUICKBOX_APP_URL.value()}/?payment=return&deliveryId=${encodeURIComponent(deliveryId)}`,
    webhookUrl,
    metadata: { deliveryId, customerUid: request.auth.uid },
  }, undefined, stableIdempotencyKey(`checkout:${deliveryId}:${paymentAttempt}`));
  const checkoutUrl = payment._links?.checkout?.href;
  if (!payment.id || !checkoutUrl) throw new HttpsError("internal", "Mollie did not return a checkout URL.");
  await ref.update({
    molliePaymentId: payment.id, mollieCheckoutUrl: checkoutUrl,
    paymentStatus: payment.status, paymentMode: payment.mode, paymentAttempt,
    paymentUpdatedAt: FieldValue.serverTimestamp(),
  });
  return { checkoutUrl, paymentId: payment.id };
});

export const mollieWebhook = onRequest({
  region: "europe-west1", secrets: [MOLLIE_API_KEY, QUICKBOX_PIN_ENCRYPTION_KEY],
}, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("Method not allowed"); return; }
  const rawForm = req.rawBody ? new URLSearchParams(req.rawBody.toString("utf8")) : null;
  const paymentId = String(req.body?.id ?? req.query.id ?? rawForm?.get("id") ?? "");
  if (!/^tr_[A-Za-z0-9]+$/.test(paymentId)) { res.status(400).send("Invalid payment ID"); return; }
  try {
    const payment = await mollieRequest(`/payments/${paymentId}`, "GET");
    const deliveryId = String(payment.metadata?.deliveryId ?? "");
    if (!deliveryId) { res.status(200).send("Ignored: no QuickBox delivery metadata"); return; }
    const ref = db.collection("deliveries").doc(deliveryId);
    const snap = await ref.get();
    if (!snap.exists) { res.status(404).send("Delivery not found"); return; }
    const delivery = snap.data()!;
    const expectedValue = (Number(delivery.priceMinor) / 100).toFixed(2);
    if (payment.metadata?.deliveryId !== deliveryId || payment.metadata?.customerUid !== delivery.customerUid
      || payment.amount?.currency !== "EUR" || Number(payment.amount?.value).toFixed(2) !== expectedValue) {
      res.status(400).send("Payment metadata or amount does not match this delivery"); return;
    }
    if (delivery.molliePaymentId && delivery.molliePaymentId !== paymentId) { res.status(200).send("Ignored: superseded payment"); return; }
    if (payment.status === "paid") {
      await db.runTransaction(async (tx) => {
        const fresh = await tx.get(ref);
        if (!fresh.exists) return;
        const data = fresh.data()!;
        if (data.paymentStatus === "paid") return;
        tx.update(ref, {
          molliePaymentId: paymentId, paymentStatus: "paid", paymentPaidAt: FieldValue.serverTimestamp(),
          status: data.status === "awaiting_payment" ? "searching" : data.status,
          updatedAt: FieldValue.serverTimestamp(),
        });
        const courierUid = data.courierUid;
        if (courierUid) {
          const walletRef = db.collection("wallets").doc(courierUid);
          tx.set(walletRef, {
            pendingMinor: FieldValue.increment(Number(data.courierFeeMinor ?? 0)),
            currency: "EUR", updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        }
        tx.create(db.collection("ledger").doc(`${deliveryId}_customer_charge`), {
          uid: data.customerUid, deliveryId, type: "customer_payment", amountMinor: -Number(data.priceMinor),
          currency: "EUR", provider: "mollie", providerPaymentId: paymentId, createdAt: FieldValue.serverTimestamp(),
        });
        tx.create(db.collection("ledger").doc(`${deliveryId}_platform_fee`), {
          uid: "platform", deliveryId, type: "platform_commission", amountMinor: Number(data.platformFeeMinor),
          currency: "EUR", provider: "mollie", providerPaymentId: paymentId, createdAt: FieldValue.serverTimestamp(),
        });
        if (courierUid) tx.create(db.collection("ledger").doc(`${deliveryId}_courier_pending`), {
          uid: courierUid, deliveryId, type: "courier_pending", amountMinor: Number(data.courierFeeMinor),
          currency: "EUR", provider: "mollie", providerPaymentId: paymentId, createdAt: FieldValue.serverTimestamp(),
        });
      });
    } else if (["failed", "canceled", "expired"].includes(payment.status)) {
      await ref.update({ paymentStatus: payment.status, paymentUpdatedAt: FieldValue.serverTimestamp() });
    } else {
      await ref.update({ paymentStatus: payment.status, paymentUpdatedAt: FieldValue.serverTimestamp() });
    }
    res.status(200).send("OK");
  } catch (error) {
    logger.error("Mollie webhook processing failed", { paymentId, error });
    res.status(500).send("Webhook processing failed");
  }
});

export const routeCourierAfterDelivery = onDocumentUpdated({
  document: "deliveries/{deliveryId}", region: "europe-west1",
  secrets: [MOLLIE_API_KEY, MOLLIE_ORGANIZATION_ID, MOLLIE_CLIENT_ID, MOLLIE_CLIENT_SECRET, QUICKBOX_PIN_ENCRYPTION_KEY],
}, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after || after.status !== "delivered" || after.paymentStatus !== "paid" || after.payoutStatus === "routed") return;
  const firstCompletion = before.status !== "delivered";
  const explicitRetry = before.payoutStatus !== "retry_requested" && after.payoutStatus === "retry_requested";
  if (!firstCompletion && !explicitRetry) return;
  const courierUid = String(after.courierUid ?? "");
  const courierSnap = await db.collection("couriers").doc(courierUid).get();
  const courierData = courierSnap.data() ?? {};
  const organizationId = courierData.mollieOrganizationId;
  if (typeof organizationId !== "string" || !organizationId.startsWith("org_")) {
    await event.data!.after.ref.update({ payoutStatus: "blocked_missing_mollie_account" });
    logger.warn("Courier cannot receive marketplace route: Mollie organization missing", { deliveryId: event.params.deliveryId });
    return;
  }
  if (!courierData.mollieRefreshTokenCiphertext) {
    await event.data!.after.ref.update({ payoutStatus: "blocked_missing_mollie_authorization" });
    return;
  }
  const refreshToken = decryptPin(courierData.mollieRefreshTokenCiphertext, QUICKBOX_PIN_ENCRYPTION_KEY.value());
  const oauthCredentials = Buffer.from(`${MOLLIE_CLIENT_ID.value()}:${MOLLIE_CLIENT_SECRET.value()}`).toString("base64");
  const refreshed = await fetch("https://api.mollie.com/oauth2/tokens", {
    method: "POST", headers: { Authorization: `Basic ${oauthCredentials}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
  });
  const refreshedToken = await refreshed.json() as Record<string, any>;
  if (!refreshed.ok || !refreshedToken.access_token) throw new Error("Could not refresh courier Mollie authorization.");
  const capsResponse = await fetch("https://api.mollie.com/v2/capabilities", {
    headers: { Authorization: `Bearer ${refreshedToken.access_token}`, Accept: "application/hal+json" },
  });
  const caps = await capsResponse.json() as Record<string, any>;
  if (!capsResponse.ok) throw new Error("Could not check courier Mollie settlement capability.");
  const settlement = (caps._embedded?.capabilities ?? []).find((item: Record<string, any>) => item.name === "settlements");
  await courierSnap.ref.update({
    mollieSettlementStatus: settlement?.status ?? "pending",
    mollieSettlementRequirements: settlement?.requirements ?? [],
    ...(refreshedToken.refresh_token ? { mollieRefreshTokenCiphertext: encryptPin(refreshedToken.refresh_token, QUICKBOX_PIN_ENCRYPTION_KEY.value()) } : {}),
    mollieStatusCheckedAt: FieldValue.serverTimestamp(),
  });
  if (settlement?.status !== "enabled") {
    await event.data!.after.ref.update({ payoutStatus: "blocked_mollie_settlements" });
    return;
  }
  const paymentId = String(after.molliePaymentId ?? "");
  if (!paymentId) throw new Error("Paid delivery has no Mollie payment ID.");
  const routeRef = db.collection("paymentRoutes").doc(event.params.deliveryId);
  const existing = await routeRef.get();
  if (existing.data()?.status === "routed") return;
  await routeRef.set({ status: "routing", deliveryId: event.params.deliveryId, courierUid, paymentId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  const platformOrganizationId = MOLLIE_ORGANIZATION_ID.value();
  if (!platformOrganizationId.startsWith("org_")) throw new Error("QuickBox Mollie organization ID is not configured.");
  const courierAmount = { currency: "EUR", value: (Number(after.courierFeeMinor) / 100).toFixed(2) };
  const platformAmount = { currency: "EUR", value: (Number(after.platformFeeMinor) / 100).toFixed(2) };
  const courierDescription = `QuickBox courier earnings ${event.params.deliveryId.slice(-8)}`;
  const platformDescription = `QuickBox platform commission ${event.params.deliveryId.slice(-8)}`;
  const existingRoutes = await mollieRequest(`/payments/${paymentId}/routes`, "GET");
  const routes = existingRoutes._embedded?.routes ?? [];
  const courierRoute = routes.find((route: Record<string, any>) =>
    route.description === courierDescription && route.destination?.organizationId === organizationId
      && route.amount?.value === courierAmount.value && route.amount?.currency === "EUR")
    ?? await mollieRequest(`/payments/${paymentId}/routes`, "POST", {
      amount: courierAmount, destination: { type: "organization", organizationId },
      description: courierDescription,
    }, undefined, stableIdempotencyKey(`route:courier:${event.params.deliveryId}`));
  const platformRoute = routes.find((route: Record<string, any>) =>
    route.description === platformDescription && route.destination?.organizationId === platformOrganizationId
      && route.amount?.value === platformAmount.value && route.amount?.currency === "EUR")
    ?? await mollieRequest(`/payments/${paymentId}/routes`, "POST", {
      amount: platformAmount, destination: { type: "organization", organizationId: platformOrganizationId },
      description: platformDescription,
    }, undefined, stableIdempotencyKey(`route:platform:${event.params.deliveryId}`));
  await db.runTransaction(async (tx) => {
    const currentRoute = await tx.get(routeRef);
    if (currentRoute.data()?.status === "routed") return;
    const walletRef = db.collection("wallets").doc(courierUid);
    tx.set(routeRef, {
      status: "routed", courierRouteId: courierRoute.id, platformRouteId: platformRoute.id,
      courierOrganizationId: organizationId, courierAmountMinor: Number(after.courierFeeMinor),
      platformAmountMinor: Number(after.platformFeeMinor), routedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    tx.set(walletRef, {
      pendingMinor: FieldValue.increment(-Number(after.courierFeeMinor)),
      routedMinor: FieldValue.increment(Number(after.courierFeeMinor)),
      currency: "EUR", updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    tx.create(db.collection("ledger").doc(`${event.params.deliveryId}_courier_routed`), {
      uid: courierUid, deliveryId: event.params.deliveryId, type: "courier_routed",
      amountMinor: Number(after.courierFeeMinor), currency: "EUR",
      provider: "mollie", providerRouteId: courierRoute.id, createdAt: FieldValue.serverTimestamp(),
    });
    tx.update(event.data!.after.ref, { payoutStatus: "routed", payoutRoutedAt: FieldValue.serverTimestamp() });
  });
});

export const startCourierMollieConnect = onCall({
  region: "europe-west1", secrets: [MOLLIE_CLIENT_ID, MOLLIE_REDIRECT_URI],
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const uid = request.auth.uid;
  const userSnap = await db.collection("users").doc(uid).get();
  const courierRef = db.collection("couriers").doc(uid);
  const courierSnap = await courierRef.get();
  if (userSnap.data()?.role !== "courier" || !courierSnap.exists) throw new HttpsError("permission-denied", "Courier account required.");
  const businessName = requireText(request.data?.businessName, "Registered business name", 160);
  const registrationNumber = requireText(request.data?.registrationNumber, "Business registration number", 80);
  if (request.data?.registeredBusiness !== true) throw new HttpsError("failed-precondition", "Mollie Marketplace onboarding is for registered legal entities, not private individuals.");
  const state = randomBytes(32).toString("hex");
  await db.collection("mollieConnectStates").doc(state).create({
    uid, businessName, registrationNumber, createdAt: FieldValue.serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 10 * 60 * 1000),
  });
  const url = new URL("https://my.mollie.com/oauth2/authorize");
  url.searchParams.set("client_id", MOLLIE_CLIENT_ID.value());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("landing_page", "signup");
  url.searchParams.set("locale", "en_US");
  url.searchParams.set("redirect_uri", MOLLIE_REDIRECT_URI.value());
  url.searchParams.set("scope", "organizations.read onboarding.read onboarding.write");
  url.searchParams.set("state", state);
  return { authorizationUrl: url.toString() };
});

export const mollieConnectCallback = onRequest({
  region: "europe-west1", secrets: [MOLLIE_CLIENT_ID, MOLLIE_CLIENT_SECRET, MOLLIE_REDIRECT_URI, QUICKBOX_PIN_ENCRYPTION_KEY],
}, async (req, res) => {
  const code = String(req.query.authorization_code ?? req.query.code ?? "");
  const state = String(req.query.state ?? "");
  if (!code || !/^[a-f0-9]{64}$/.test(state)) { res.status(400).send("Invalid Mollie authorization response."); return; }
  const stateRef = db.collection("mollieConnectStates").doc(state);
  const stateSnap = await stateRef.get();
  if (!stateSnap.exists || (stateSnap.data()?.expiresAt as Timestamp).toMillis() <= Date.now()) {
    res.status(400).send("This Mollie connection link has expired. Return to QuickBox and try again."); return;
  }
  try {
    const credentials = Buffer.from(`${MOLLIE_CLIENT_ID.value()}:${MOLLIE_CLIENT_SECRET.value()}`).toString("base64");
    const tokenResponse = await fetch("https://api.mollie.com/oauth2/tokens", {
      method: "POST", headers: { Authorization: `Basic ${credentials}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: MOLLIE_REDIRECT_URI.value() }),
    });
    const token = await tokenResponse.json() as Record<string, any>;
    if (!tokenResponse.ok || !token.access_token) throw new Error("Mollie token exchange failed.");
    const organization = await fetch("https://api.mollie.com/v2/organizations/me", {
      headers: { Authorization: `Bearer ${token.access_token}`, Accept: "application/hal+json" },
    });
    const org = await organization.json() as Record<string, any>;
    if (!organization.ok || typeof org.id !== "string" || !org.id.startsWith("org_")) throw new Error("Could not retrieve the connected Mollie organization.");
    const capabilityResponse = await fetch("https://api.mollie.com/v2/capabilities", {
      headers: { Authorization: `Bearer ${token.access_token}`, Accept: "application/hal+json" },
    });
    const capabilityData = await capabilityResponse.json() as Record<string, any>;
    if (!capabilityResponse.ok) throw new Error("Could not verify the courier's Mollie settlement capability.");
    const settlementCapability = (capabilityData._embedded?.capabilities ?? []).find((item: Record<string, any>) => item.name === "settlements");
    const stateData = stateSnap.data()!;
    await db.collection("couriers").doc(stateData.uid).update({
      businessName: stateData.businessName, businessRegistrationNumber: stateData.registrationNumber,
      mollieOrganizationId: org.id, mollieConnectedAt: FieldValue.serverTimestamp(),
      mollieConnectionStatus: "connected",
      mollieSettlementStatus: settlementCapability?.status ?? "pending",
      mollieSettlementRequirements: settlementCapability?.requirements ?? [],
      mollieRefreshTokenCiphertext: token.refresh_token ? encryptPin(String(token.refresh_token), QUICKBOX_PIN_ENCRYPTION_KEY.value()) : null,
      available: false, updatedAt: FieldValue.serverTimestamp(),
    });
    await stateRef.delete();
    res.redirect(302, `${QUICKBOX_APP_URL.value()}/?mollie=connected`);
  } catch (error) {
    logger.error("Mollie Connect callback failed", { error });
    res.status(502).send("Mollie could not complete courier onboarding. Return to QuickBox and try again.");
  }
});

export const createSupportTicket = onCall({ region: "europe-west1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to contact support.");
  const subject = requireText(request.data?.subject, "Subject", 120);
  const message = requireText(request.data?.message, "Message", 2000);
  const deliveryId = typeof request.data?.deliveryId === "string" ? request.data.deliveryId : null;
  if (deliveryId) {
    const delivery = await db.collection("deliveries").doc(deliveryId).get();
    if (!delivery.exists || ![delivery.data()?.customerUid, delivery.data()?.courierUid].includes(request.auth.uid)) {
      throw new HttpsError("permission-denied", "You cannot open a support case for this delivery.");
    }
  }
  const ticket = await db.collection("supportTickets").add({
    uid: request.auth.uid, deliveryId, subject, message, status: "open",
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
  return { ticketId: ticket.id, status: "open" };
});

export const updateSupportTicket = onCall({ region: "europe-west1" }, async (request) => {
  if (!request.auth || request.auth.token.admin !== true) throw new HttpsError("permission-denied", "Administrator access is required.");
  const ticketId = requireText(request.data?.ticketId, "Ticket ID", 128);
  const status = request.data?.status;
  if (!["open", "in_review", "resolved"].includes(status)) throw new HttpsError("invalid-argument", "Invalid support status.");
  await db.collection("supportTickets").doc(ticketId).update({
    status, adminNote: typeof request.data?.adminNote === "string" ? request.data.adminNote.slice(0, 1000) : "",
    reviewedBy: request.auth.uid, updatedAt: FieldValue.serverTimestamp(),
  });
  return { ticketId, status };
});

export const getDeliveryProofUrl = onCall({ region: "europe-west1" }, async (request) => {
  if (!request.auth || request.auth.token.admin !== true) throw new HttpsError("permission-denied", "Administrator access is required.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const phase = request.data?.phase;
  if (phase !== "pickup" && phase !== "dropoff") throw new HttpsError("invalid-argument", "Invalid proof phase.");
  const snap = await db.collection("deliveries").doc(deliveryId).get();
  if (!snap.exists) throw new HttpsError("not-found", "Delivery not found.");
  const path = snap.data()?.[phase === "pickup" ? "pickupProofPath" : "dropoffProofPath"];
  if (typeof path !== "string") throw new HttpsError("not-found", "No photo evidence was uploaded for this handover.");
  const [url] = await getStorage().bucket().file(path).getSignedUrl({ action: "read", expires: Date.now() + 5 * 60 * 1000 });
  return { url };
});

export const adminRefundMolliePayment = onCall({
  region: "europe-west1", secrets: [MOLLIE_API_KEY],
}, async (request) => {
  if (!request.auth || request.auth.token.admin !== true) throw new HttpsError("permission-denied", "Administrator access is required.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const refundId = requireText(request.data?.refundId, "Refund request ID", 128);
  const reason = requireText(request.data?.reason, "Refund reason", 500);
  const amountMinor = Number(request.data?.amountMinor);
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 1) throw new HttpsError("invalid-argument", "A valid refund amount is required.");
  const ref = db.collection("deliveries").doc(deliveryId);
  const delivery = await ref.get();
  if (!delivery.exists) throw new HttpsError("not-found", "Delivery not found.");
  const data = delivery.data()!;
  if (!data.molliePaymentId || data.paymentStatus !== "paid") throw new HttpsError("failed-precondition", "There is no completed payment to refund.");
  const remainingRefundable = Number(data.priceMinor) - Number(data.refundAmountMinor ?? 0);
  if (data.status !== "searching" || data.courierUid || data.payoutStatus === "routed" || amountMinor !== remainingRefundable) {
    throw new HttpsError("failed-precondition", "Automated refunds are limited to the full remaining amount before a courier accepts the job. Other cases require manual review.");
  }
  const refundRef = db.collection("refundRequests").doc(refundId);
  const prior = await refundRef.get();
  if (prior.exists && prior.data()?.providerRefundId) return { refundId, providerRefundId: prior.data()!.providerRefundId };
  const claim = await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (!current.exists) throw new HttpsError("not-found", "Delivery not found.");
    const fresh = current.data()!;
    if (!fresh.molliePaymentId || fresh.paymentStatus !== "paid") throw new HttpsError("failed-precondition", "There is no completed payment to refund.");
    const remaining = Number(fresh.priceMinor) - Number(fresh.refundAmountMinor ?? 0);
    if (fresh.status !== "searching" || fresh.courierUid || fresh.payoutStatus === "routed" || amountMinor !== remaining) {
      throw new HttpsError("failed-precondition", "Automated refunds are limited to the full remaining amount before a courier accepts the job. Other cases require manual review.");
    }
    if (fresh.refundStatus === "processing" && fresh.refundOperationId !== refundId) throw new HttpsError("failed-precondition", "Another refund operation is already in progress.");
    tx.update(ref, { refundStatus: "processing", refundOperationId: refundId, updatedAt: FieldValue.serverTimestamp() });
    return fresh;
  });
  await refundRef.set({ deliveryId, amountMinor, reason, status: "processing", requestedBy: request.auth.uid, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  const refund = await mollieRequest(`/payments/${data.molliePaymentId}/refunds`, "POST", {
    amount: { currency: "EUR", value: (amountMinor / 100).toFixed(2) }, description: reason,
  }, undefined, stableIdempotencyKey(`refund:admin:${refundId}`));
  await refundRef.set({ providerRefundId: refund.id, status: refund.status, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await ref.update({
    status: "cancelled", refundStatus: refund.status,
    refundAmountMinor: Number(claim.refundAmountMinor ?? 0) + amountMinor,
    refundOperationId: FieldValue.delete(),
    cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
  await db.collection("deliverySecrets").doc(deliveryId).delete();
  await db.collection("ledger").doc(`${refundId}_customer_refund`).create({
    uid: data.customerUid, deliveryId, type: "customer_refund", amountMinor,
    currency: "EUR", provider: "mollie", providerRefundId: refund.id, createdAt: FieldValue.serverTimestamp(),
  });
  await db.collection("ledger").doc(`${deliveryId}_platform_fee_reversed`).set({
    uid: "platform", deliveryId, type: "platform_commission_reversed",
    amountMinor: -Number(data.platformFeeMinor ?? 0), currency: "EUR",
    provider: "mollie", providerRefundId: refund.id, createdAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  return { refundId, providerRefundId: refund.id, status: refund.status };
});


export const dispatchPaidDelivery = onDocumentUpdated({
  document: "deliveries/{deliveryId}", region: "europe-west1",
}, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after || before.paymentStatus === "paid" || after.paymentStatus !== "paid"
    || after.status !== "searching") return;
  const pickupPoint = after.pickupPoint;
  if (!(pickupPoint instanceof GeoPoint)) {
    await event.data!.after.ref.update({ dispatchStatus: "pickup_location_missing", dispatchUpdatedAt: FieldValue.serverTimestamp() });
    return;
  }
  const couriers = await db.collection("couriers")
    .where("approved", "==", true).where("available", "==", true).get();
  const nearby = couriers.docs.flatMap((courierDoc) => {
    const courier = courierDoc.data();
    if (typeof courier.mollieOrganizationId !== "string" || !courier.mollieOrganizationId.startsWith("org_") || courier.mollieSettlementStatus !== "enabled") return [];
    const location = courier.location;
    if (!(location instanceof GeoPoint)) return [];
    const distance = distanceMetres(pickupPoint, location);
    return distance <= RADIUS_METRES ? [{ uid: courierDoc.id, distance }] : [];
  }).sort((a, b) => a.distance - b.distance).slice(0, MAX_OFFERS);
  if (nearby.length === 0) {
    await event.data!.after.ref.update({ dispatchStatus: "no_eligible_connected_couriers", dispatchUpdatedAt: FieldValue.serverTimestamp() });
    return;
  }
  const batch = db.batch();
  for (const courier of nearby) {
    batch.create(db.collection("deliveryOffers").doc(`${courier.uid}_${event.params.deliveryId}`), {
      courierUid: courier.uid, deliveryId: event.params.deliveryId, status: "offered",
      distanceMetres: Math.round(courier.distance), createdAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + 120_000),
    });
  }
  batch.update(event.data!.after.ref, {
    dispatchStatus: "offers_sent", offersSent: nearby.length, dispatchUpdatedAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();
});


export const refreshDeliveryPayment = onCall({
  region: "europe-west1", secrets: [MOLLIE_API_KEY],
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const ref = db.collection("deliveries").doc(deliveryId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Delivery not found.");
  const data = snap.data()!;
  if (data.customerUid !== request.auth.uid) throw new HttpsError("permission-denied", "Only the customer can check this payment.");
  if (!data.molliePaymentId) throw new HttpsError("failed-precondition", "No Mollie payment has been created for this delivery.");
  const payment = await mollieRequest(`/payments/${data.molliePaymentId}`, "GET");
  const expectedValue = (Number(data.priceMinor) / 100).toFixed(2);
  if (payment.metadata?.deliveryId !== deliveryId || payment.metadata?.customerUid !== data.customerUid
    || payment.amount?.currency !== "EUR" || Number(payment.amount?.value).toFixed(2) !== expectedValue) {
    throw new HttpsError("failed-precondition", "The Mollie payment does not match this delivery.");
  }
  if (payment.status === "paid" && data.paymentStatus !== "paid") {
    await db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      if (!current.exists || current.data()?.paymentStatus === "paid") return;
      const fresh = current.data()!;
      tx.update(ref, { paymentStatus: "paid", paymentPaidAt: FieldValue.serverTimestamp(),
        status: fresh.status === "awaiting_payment" ? "searching" : fresh.status, updatedAt: FieldValue.serverTimestamp() });
      tx.create(db.collection("ledger").doc(`${deliveryId}_customer_charge`), {
        uid: fresh.customerUid, deliveryId, type: "customer_payment", amountMinor: -Number(fresh.priceMinor),
        currency: "EUR", provider: "mollie", providerPaymentId: payment.id, createdAt: FieldValue.serverTimestamp(),
      });
      tx.create(db.collection("ledger").doc(`${deliveryId}_platform_fee`), {
        uid: "platform", deliveryId, type: "platform_commission", amountMinor: Number(fresh.platformFeeMinor),
        currency: "EUR", provider: "mollie", providerPaymentId: payment.id, createdAt: FieldValue.serverTimestamp(),
      });
    });
  } else if (["failed", "canceled", "expired"].includes(payment.status)) {
    await ref.update({ paymentStatus: payment.status, paymentUpdatedAt: FieldValue.serverTimestamp() });
  }
  return { status: payment.status, deliveryId };
});


export const refreshCourierMollieStatus = onCall({
  region: "europe-west1", secrets: [MOLLIE_CLIENT_ID, MOLLIE_CLIENT_SECRET, QUICKBOX_PIN_ENCRYPTION_KEY],
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const uid = request.auth.uid;
  const user = await db.collection("users").doc(uid).get();
  if (user.data()?.role !== "courier") throw new HttpsError("permission-denied", "Courier account required.");
  const ref = db.collection("couriers").doc(uid);
  const snap = await ref.get();
  const encrypted = snap.data()?.mollieRefreshTokenCiphertext;
  if (typeof encrypted !== "object" || !encrypted) throw new HttpsError("failed-precondition", "Connect your Mollie business account first.");
  const refreshToken = decryptPin(encrypted, QUICKBOX_PIN_ENCRYPTION_KEY.value());
  const credentials = Buffer.from(`${MOLLIE_CLIENT_ID.value()}:${MOLLIE_CLIENT_SECRET.value()}`).toString("base64");
  const response = await fetch("https://api.mollie.com/oauth2/tokens", {
    method: "POST", headers: { Authorization: `Basic ${credentials}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
  });
  const token = await response.json() as Record<string, any>;
  if (!response.ok || !token.access_token) throw new HttpsError("failed-precondition", "Mollie authorization has expired. Reconnect your account.");
  const capResponse = await fetch("https://api.mollie.com/v2/capabilities", {
    headers: { Authorization: `Bearer ${token.access_token}`, Accept: "application/hal+json" },
  });
  const capData = await capResponse.json() as Record<string, any>;
  if (!capResponse.ok) throw new HttpsError("failed-precondition", "Mollie could not return the settlement status.");
  const settlement = (capData._embedded?.capabilities ?? []).find((item: Record<string, any>) => item.name === "settlements");
  await ref.update({
    mollieSettlementStatus: settlement?.status ?? "pending",
    mollieSettlementRequirements: settlement?.requirements ?? [],
    ...(token.refresh_token ? { mollieRefreshTokenCiphertext: encryptPin(String(token.refresh_token), QUICKBOX_PIN_ENCRYPTION_KEY.value()) } : {}),
    mollieStatusCheckedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
  if (settlement?.status === "enabled") {
    const blocked = await db.collection("deliveries").where("courierUid", "==", uid).where("status", "==", "delivered").get();
    const batch = db.batch();
    for (const delivery of blocked.docs) {
      if (delivery.data().paymentStatus === "paid" && delivery.data().payoutStatus !== "routed") {
        batch.update(delivery.ref, { payoutStatus: "retry_requested", updatedAt: FieldValue.serverTimestamp() });
      }
    }
    if (!blocked.empty) await batch.commit();
  }
  return { settlementStatus: settlement?.status ?? "pending", requirements: settlement?.requirements ?? [] };
});
