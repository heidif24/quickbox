import { initializeApp } from "firebase-admin/app";
import { FieldValue, GeoPoint, Timestamp, getFirestore } from "firebase-admin/firestore";
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import { logger } from "firebase-functions";
import { getMessaging } from "firebase-admin/messaging";
import { getStorage } from "firebase-admin/storage";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";

initializeApp();
const db = getFirestore();
const RADIUS_METRES = 8_000;
const MAX_OFFERS = 8;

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
import { createHash, randomInt } from "node:crypto";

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

export const createDelivery = onCall({ region: "europe-west1" }, async (request) => {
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
  await ref.create({
    customerUid: request.auth.uid, item, category, pickupAddress, dropoffAddress, note,
    priceMinor, courierFeeMinor, platformFeeMinor, status: "searching", courierUid: null,
    pickupPoint: new GeoPoint(pickupPoint.latitude, pickupPoint.longitude), dropoffPoint: null,
    pickupPinHash: pinDigest(pickupPin, ref.id, request.auth.uid),
    dropoffPinHash: pinDigest(dropoffPin, ref.id, request.auth.uid),
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    dispatchStatus: "queued",
  });
  return { deliveryId: ref.id, pickupPin, dropoffPin, priceMinor, courierFeeMinor, platformFeeMinor };
});

export const acceptDelivery = onCall({ region: "europe-west1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to accept a delivery.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const uid = request.auth.uid;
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
    if (!offer || offer.status !== "offered" || !offer.expiresAt || offer.expiresAt.toMillis() <= Date.now()) {
      throw new HttpsError("deadline-exceeded", "This delivery offer has expired.");
    }
    const delivery = deliverySnap.data()!;
    if (delivery.status !== "searching" || delivery.courierUid) {
      throw new HttpsError("already-exists", "This delivery has already been assigned.");
    }
    tx.update(deliveryRef, { courierUid: uid, status: "accepted", acceptedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    tx.update(offerRef, { status: "accepted", updatedAt: FieldValue.serverTimestamp() });
  });
  return { deliveryId, status: "accepted" };
});

export const verifyDeliveryHandover = onCall({ region: "europe-west1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const phase = request.data?.phase;
  const pin = requireText(request.data?.pin, "Six-digit handover PIN", 6);
  if (!/^\\d{6}$/.test(pin) || (phase !== "pickup" && phase !== "dropoff")) {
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
  const pinIsValid = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Delivery not found.");
    const delivery = snap.data()!;
    if (delivery.courierUid !== uid) throw new HttpsError("permission-denied", "Only the assigned courier can verify this handover.");
    const expectedStatus = phase === "pickup" ? "accepted" : "collected";
    const nextStatus = phase === "pickup" ? "collected" : "delivered";
    const hashField = phase === "pickup" ? "pickupPinHash" : "dropoffPinHash";
    const attemptsField = phase === "pickup" ? "pickupPinAttempts" : "dropoffPinAttempts";
    if (delivery.status !== expectedStatus) throw new HttpsError("failed-precondition", "This handover is not available at the current delivery stage.");
    if (Number(delivery[attemptsField] ?? 0) >= 10) throw new HttpsError("resource-exhausted", "Too many incorrect PIN attempts. Contact QuickBox support.");
    if (delivery[hashField] !== pinDigest(pin, deliveryId, delivery.customerUid)) {
      tx.update(ref, { [attemptsField]: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
      return false;
    }
    tx.update(ref, {
      status: nextStatus,
      [phase === "pickup" ? "pickupVerifiedAt" : "deliveredAt"]: FieldValue.serverTimestamp(),
      [hashField]: FieldValue.delete(),
      [attemptsField]: FieldValue.delete(),
      [phase === "pickup" ? "pickupProofPath" : "dropoffProofPath"]: proofPath,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
  if (!pinIsValid) throw new HttpsError("permission-denied", "The handover PIN is incorrect.");
  return { deliveryId, status: phase === "pickup" ? "collected" : "delivered" };
});

export const cancelDelivery = onCall({ region: "europe-west1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const deliveryId = requireText(request.data?.deliveryId, "Delivery ID", 128);
  const ref = db.collection("deliveries").doc(deliveryId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Delivery not found.");
    const data = snap.data()!;
    if (data.customerUid !== request.auth!.uid) throw new HttpsError("permission-denied", "Only the customer can cancel this request.");
    if (data.status !== "searching") throw new HttpsError("failed-precondition", "An assigned delivery cannot be cancelled here.");
    tx.update(ref, { status: "cancelled", cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  });
  return { deliveryId, status: "cancelled" };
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
      if (alreadyOffered.has(courierDoc.id)) return [];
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
