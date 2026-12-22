import { addDoc, collection, doc, onSnapshot, orderBy, query, serverTimestamp, updateDoc, where, type DocumentData, type Unsubscribe } from "firebase/firestore";
import { db } from "./firebase";
export type DeliveryStatus = "searching" | "accepted" | "collected" | "delivered" | "cancelled";
export type DeliveryRecord = {
  id: string; customerUid: string; item: string; category: string; pickupAddress: string;
  dropoffAddress: string; note: string; priceMinor: number; courierFeeMinor: number;
  platformFeeMinor: number; status: DeliveryStatus; courierUid: string | null; createdAt?: unknown;
};
function requireDb() {
  if (!db) throw new Error("Firebase is not configured. Add the web app values to .env.local.");
  return db;
}
function fromSnapshot(id: string, data: DocumentData): DeliveryRecord { return { id, ...data } as DeliveryRecord; }
export function watchCustomerDeliveries(uid: string, onData: (items: DeliveryRecord[]) => void, onError: (error: Error) => void): Unsubscribe {
  const q = query(collection(requireDb(), "deliveries"), where("customerUid", "==", uid), orderBy("createdAt", "desc"));
  return onSnapshot(q, (snapshot) => onData(snapshot.docs.map((item) => fromSnapshot(item.id, item.data()))), onError);
}
export function watchOpenDeliveries(onData: (items: DeliveryRecord[]) => void, onError: (error: Error) => void): Unsubscribe {
  const q = query(collection(requireDb(), "deliveries"), where("status", "==", "searching"), orderBy("createdAt", "desc"));
  return onSnapshot(q, (snapshot) => onData(snapshot.docs.map((item) => fromSnapshot(item.id, item.data()))), onError);
}
export async function createDelivery(input: { customerUid: string; item: string; category: string; pickupAddress: string; dropoffAddress: string; note: string; priceMinor: number; }) {
  const priceMinor = Math.round(input.priceMinor);
  const platformFeeMinor = Math.round(priceMinor * 0.2);
  const courierFeeMinor = priceMinor - platformFeeMinor;
  return addDoc(collection(requireDb(), "deliveries"), {
    ...input, priceMinor, courierFeeMinor, platformFeeMinor, status: "searching",
    courierUid: null, pickupPoint: null, dropoffPoint: null,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
}
export async function acceptDelivery(deliveryId: string, courierUid: string) {
  await updateDoc(doc(requireDb(), "deliveries", deliveryId), { courierUid, status: "accepted", updatedAt: serverTimestamp() });
}
export async function advanceDelivery(deliveryId: string, status: Extract<DeliveryStatus, "collected" | "delivered">) {
  await updateDoc(doc(requireDb(), "deliveries", deliveryId), { status, updatedAt: serverTimestamp() });
}
