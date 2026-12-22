import { initializeApp } from "firebase-admin/app";
import { FieldValue, GeoPoint, Timestamp, getFirestore } from "firebase-admin/firestore";
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import { logger } from "firebase-functions";
import { getMessaging } from "firebase-admin/messaging";
import { HttpsError, onCall } from "firebase-functions/v2/https";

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
      notification: {
        title: "A QuickBox delivery is nearby",
        body: `${String(delivery.item ?? "New delivery")} · ${Math.round(Number(offer.distanceMetres ?? 0))} m away`,
      },
      data: {
        deliveryId: offer.deliveryId,
        url: "/",
      },
      webpush: {
        notification: { requireInteraction: true },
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
