"use client";

import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { getMessaging, getToken, isSupported } from "firebase/messaging";
import { db, firebaseApp } from "@/lib/firebase";

export async function enableCourierNotifications(uid: string): Promise<void> {
  const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY;
  if (!firebaseApp || !db) throw new Error("Firebase is not configured.");
  if (!vapidKey) throw new Error("Add NEXT_PUBLIC_FIREBASE_VAPID_KEY to the deployment environment first.");
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !(await isSupported())) {
    throw new Error("This browser does not support QuickBox push notifications.");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notification permission was not granted.");

  const config = firebaseApp.options;
  const params = new URLSearchParams({
    apiKey: config.apiKey ?? "",
    authDomain: config.authDomain ?? "",
    projectId: config.projectId ?? "",
    storageBucket: config.storageBucket ?? "",
    messagingSenderId: config.messagingSenderId ?? "",
    appId: config.appId ?? "",
  });
  const registration = await navigator.serviceWorker.register(
    `/firebase-messaging-sw.js?${params.toString()}`,
    { scope: "/" },
  );
  const token = await getToken(getMessaging(firebaseApp), {
    vapidKey,
    serviceWorkerRegistration: registration,
  });
  if (!token) throw new Error("Firebase did not return a notification token.");

  await setDoc(doc(db, "deviceTokens", uid), {
    uid,
    token,
    updatedAt: serverTimestamp(),
  }, { merge: true });
}
