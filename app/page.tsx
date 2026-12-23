"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  createUserWithEmailAndPassword, onAuthStateChanged, signInWithEmailAndPassword,
  signOut, updateProfile, type User,
} from "firebase/auth";
import {
  addDoc, collection, deleteDoc, doc, GeoPoint, getDoc, onSnapshot, orderBy, query,
  runTransaction, serverTimestamp, updateDoc, where,
} from "firebase/firestore";
import {
  ArrowRight, Bike, Box, CheckCircle2, Compass, LocateFixed, LogOut,
  MapPin, Package, Plus, Route, ShieldCheck, Wallet,
} from "lucide-react";
import { auth, db, firebaseConfigured, getFirebaseSetupMessage, functions, storage } from "@/lib/firebase";
import { httpsCallable } from "firebase/functions";
import { ref as storageRef, uploadBytes } from "firebase/storage";
import { enableCourierNotifications } from "@/lib/notifications";

type Role = "customer" | "courier";
type Status = "awaiting_payment" | "searching" | "accepted" | "collected" | "delivered" | "cancelled";
type Delivery = {
  id: string; customerUid: string; item: string; category: string;
  pickupAddress: string; dropoffAddress: string; note: string;
  priceMinor: number; courierFeeMinor: number; platformFeeMinor: number;
  status: Status; paymentStatus?: string; payoutStatus?: string; courierUid: string | null; courierLocation?: GeoPoint | null; createdAt?: { toDate?: () => Date };
};
type Profile = { uid: string; displayName: string; email: string; role: Role };
type CourierProfile = { approved: boolean; available: boolean; vehicleType?: string; location?: GeoPoint | null; mollieOrganizationId?: string; businessName?: string; businessRegistrationNumber?: string; mollieConnectionStatus?: string; mollieSettlementStatus?: string };
const money = (minor: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(minor / 100);
const statusLabel: Record<Status, string> = {
  searching: "Finding a courier", accepted: "Courier assigned", collected: "On the way",
  delivered: "Delivered", cancelled: "Cancelled", awaiting_payment: "Awaiting payment",
};

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [courier, setCourier] = useState<CourierProfile | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [assigned, setAssigned] = useState<Delivery[]>([]);
  const [authReady, setAuthReady] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [tab, setTab] = useState<"overview" | "deliveries" | "wallet">("overview");
  const [authMode, setAuthMode] = useState<"login" | "register">("register");
  const [role, setRole] = useState<Role>("customer");
  const [authForm, setAuthForm] = useState({ name: "", email: "", password: "" });
  const [form, setForm] = useState({ item: "", category: "Parcel", pickup: "", dropoff: "", note: "", price: "5.50" });
  const [pickupPoint, setPickupPoint] = useState<GeoPoint | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [handoverPins, setHandoverPins] = useState<{ deliveryId: string; pickupPin: string | null; dropoffPin: string | null } | null>(null);
  const [businessName, setBusinessName] = useState("");
  const [businessRegistrationNumber, setBusinessRegistrationNumber] = useState("");
  const [businessRegistered, setBusinessRegistered] = useState(false);
  const [wallet, setWallet] = useState<{ pendingMinor?: number; routedMinor?: number } | null>(null);
  const [supportSubject, setSupportSubject] = useState("");
  const [supportMessage, setSupportMessage] = useState("");
  const hasActiveAssignment = assigned.some((item) => item.status === "accepted" || item.status === "collected");

  useEffect(() => {
    if (!auth) { setAuthReady(true); return; }
    return onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      setProfileReady(!nextUser);
      setProfile(null);
      setCourier(null);
      setDeliveries([]);
      setAssigned([]);
      setHandoverPins(null);
    });
  }, []);

  useEffect(() => {
    if (!user || !db) return;
    return onSnapshot(doc(db, "users", user.uid), (snap) => {
      setProfile(snap.exists() ? snap.data() as Profile : null);
      setProfileReady(true);
    }, (reason) => { setError(reason.message); setProfileReady(true); });
  }, [user]);

  useEffect(() => {
    if (!user || profile?.role !== "courier" || !db) { setCourier(null); return; }
    return onSnapshot(doc(db, "couriers", user.uid), (snap) => {
      setCourier(snap.exists() ? snap.data() as CourierProfile : null);
    }, (reason) => setError(reason.message));
  }, [user, profile?.role]);


  useEffect(() => {
    if (!user || profile?.role !== "courier" || !db) { setWallet(null); return; }
    return onSnapshot(doc(db, "wallets", user.uid), (snap) => setWallet(snap.exists() ? snap.data() as { pendingMinor?: number; routedMinor?: number } : null));
  }, [user, profile?.role]);

  useEffect(() => {
    if (courier?.businessName) setBusinessName((current) => current || courier.businessName || "");
    if (courier?.businessRegistrationNumber) setBusinessRegistrationNumber((current) => current || courier.businessRegistrationNumber || "");
    if (courier?.mollieOrganizationId) setBusinessRegistered(true);
  }, [courier?.businessName, courier?.businessRegistrationNumber, courier?.mollieOrganizationId]);

  useEffect(() => {
    if (!user || !profile || !db) return;
    const firestore = db;
    if (profile.role === "customer") {
      return onSnapshot(
        query(collection(firestore, "deliveries"), where("customerUid", "==", user.uid), orderBy("createdAt", "desc")),
        (snap) => setDeliveries(snap.docs.map((item) => ({ id: item.id, ...item.data() } as Delivery))),
        (reason) => setError(reason.message),
      );
    }
    if (!courier?.approved) { setDeliveries([]); setAssigned([]); return; }
    const stopOpen = courier?.available ? onSnapshot(
      query(collection(db, "deliveryOffers"), where("courierUid", "==", user.uid), where("status", "==", "offered"), orderBy("createdAt", "desc")),
      async (snap) => {
        const found = await Promise.all(snap.docs.map(async (offer) => {
          const deliveryId = String(offer.data().deliveryId);
          const deliverySnap = await getDoc(doc(firestore, "deliveries", deliveryId));
          return deliverySnap.exists() ? ({ id: deliverySnap.id, ...deliverySnap.data() } as Delivery) : null;
        }));
        setDeliveries(found.filter((item): item is Delivery => item !== null));
      },
      (reason) => setError(reason.message),
    ) : null;
    const stopAssigned = onSnapshot(
      query(collection(db, "deliveries"), where("courierUid", "==", user.uid), orderBy("createdAt", "desc")),
      (snap) => setAssigned(snap.docs.map((item) => ({ id: item.id, ...item.data() } as Delivery))),
      (reason) => setError(reason.message),
    );
    return () => { stopOpen?.(); stopAssigned(); };
  }, [user, profile, courier?.approved, courier?.available]);

  useEffect(() => {
    if (!user || profile?.role !== "courier" || !courier?.approved || (!courier.available && !hasActiveAssignment) || !db) return;
    if (!navigator.geolocation) {
      setError("This browser does not support live courier location.");
      return;
    }
    const firestore = db;
    let lastSavedAt = 0;
    let lastLatitude = Number.NaN;
    let lastLongitude = Number.NaN;
    const watchId = navigator.geolocation.watchPosition((position) => {
      const { latitude, longitude } = position.coords;
      const movedMetres = Number.isNaN(lastLatitude) ? Number.POSITIVE_INFINITY :
        Math.hypot((latitude - lastLatitude) * 111_320,
          (longitude - lastLongitude) * 111_320 * Math.cos(latitude * Math.PI / 180));
      if (Date.now() - lastSavedAt < 20_000 && movedMetres < 80) return;
      lastSavedAt = Date.now();
      lastLatitude = latitude;
      lastLongitude = longitude;
      void updateDoc(doc(firestore, "couriers", user.uid), {
        location: new GeoPoint(latitude, longitude),
        updatedAt: serverTimestamp(),
      }).catch((reason) => setError(reason instanceof Error ? reason.message : "Could not refresh your location."));
    }, () => setError("Live location permission was lost. You have been taken offline only if you switch availability off."), {
      enableHighAccuracy: true, maximumAge: 10_000, timeout: 15_000,
    });
    return () => navigator.geolocation.clearWatch(watchId);
  }, [user, profile?.role, courier?.approved, courier?.available, hasActiveAssignment]);


  useEffect(() => {
    if (!user || !functions) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("payment") !== "return") return;
    const deliveryId = params.get("deliveryId");
    if (!deliveryId) return;
    window.history.replaceState({}, "", window.location.pathname);
    void (async () => {
      try {
        const refresh = await httpsCallable(functions, "refreshDeliveryPayment")({ deliveryId });
        const status = (refresh.data as { status: string }).status;
        if (status !== "paid") { setError(`Payment is currently ${status}. Refresh the delivery list shortly to check again.`); return; }
        const pins = await httpsCallable(functions, "getHandoverPins")({ deliveryId });
        setHandoverPins({ deliveryId, ...(pins.data as { pickupPin: string | null; dropoffPin: string | null }) });
        setTab("deliveries"); say("Payment confirmed. Your handover PINs are ready.");
      } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not verify the payment return."); }
    })();
  }, [user]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const isCourier = profile?.role === "courier";
  const active = deliveries.filter((item) => ["searching", "accepted", "collected"].includes(item.status));
  const jobs = useMemo(() => [...assigned, ...deliveries].filter((item, index, all) => all.findIndex((x) => x.id === item.id) === index), [assigned, deliveries]);
  const completed = jobs.filter((item) => item.status === "delivered");
  const say = (message: string) => { setToast(message); setError(""); };

  async function submitAuth(event: FormEvent) {
    event.preventDefault();
    if (!auth) return;
    setBusy(true); setError("");
    try {
      if (authMode === "register") {
        const credential = await createUserWithEmailAndPassword(auth, authForm.email.trim(), authForm.password);
        await updateProfile(credential.user, { displayName: authForm.name.trim() });
        const firestore = db;
        if (!firestore) throw new Error("Firebase Firestore is not configured.");
        await runTransaction(firestore, async (transaction) => {
          transaction.set(doc(firestore, "users", credential.user.uid), {
            uid: credential.user.uid, displayName: authForm.name.trim(),
            email: credential.user.email ?? authForm.email.trim(), role,
            createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
          });
          if (role === "courier") {
            transaction.set(doc(firestore, "couriers", credential.user.uid), {
              uid: credential.user.uid, displayName: authForm.name.trim(),
              available: false, approved: false, vehicleType: "bicycle",
              location: null, geohash: null, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
            });
          }
        });
        say(role === "courier" ? "Account created. Courier approval is required before accepting jobs." : "Your customer account is ready.");
      } else {
        await signInWithEmailAndPassword(auth, authForm.email.trim(), authForm.password);
        say("Welcome back.");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "We could not complete that request.");
    } finally { setBusy(false); }
  }

  function capturePickupLocation() {
    if (!navigator.geolocation) { setError("This browser does not support location."); return; }
    navigator.geolocation.getCurrentPosition((position) => {
      setPickupPoint(new GeoPoint(position.coords.latitude, position.coords.longitude));
      say("Pickup location captured. Nearby courier matching can use this point.");
    }, () => setError("Location permission was not granted."), { enableHighAccuracy: true, timeout: 12000 });
  }

  async function createRequest(event: FormEvent) {
    event.preventDefault();
    if (!user || !db) return;
    if (!form.item.trim() || !form.pickup.trim() || !form.dropoff.trim()) {
      setError("Add the item, collection address and delivery address."); return;
    }
    if (!pickupPoint) {
      setError("Capture your current pickup location so QuickBox can find nearby couriers."); return;
    }
    const priceMinor = Math.round(Number(form.price) * 100);
    if (!Number.isFinite(priceMinor) || priceMinor < 200) { setError("The delivery price must be at least €2.00."); return; }
    setBusy(true); setError("");
    try {
      if (!functions) throw new Error("QuickBox delivery services are not configured.");
      const create = httpsCallable(functions, "createDelivery");
      const result = await create({
        item: form.item.trim(), category: form.category,
        pickupAddress: form.pickup.trim(), dropoffAddress: form.dropoff.trim(),
        note: form.note.trim(), priceMinor,
        pickupPoint: { latitude: pickupPoint.latitude, longitude: pickupPoint.longitude },
      });
      const created = result.data as { deliveryId: string };
      const checkout = await httpsCallable(functions, "createMollieCheckout")({ deliveryId: created.deliveryId });
      const checkoutData = checkout.data as { checkoutUrl?: string; paid?: boolean };
      if (checkoutData.checkoutUrl) { window.location.assign(checkoutData.checkoutUrl); return; }
      if (checkoutData.paid) {
        await httpsCallable(functions, "refreshDeliveryPayment")({ deliveryId: created.deliveryId });
        const pinResult = await httpsCallable(functions, "getHandoverPins")({ deliveryId: created.deliveryId });
        setHandoverPins({ deliveryId: created.deliveryId, ...(pinResult.data as { pickupPin: string | null; dropoffPin: string | null }) });
        setTab("deliveries"); say("Payment confirmed. Your handover PINs are ready."); return;
      }
      throw new Error("Mollie did not return a checkout URL.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not create the request."); }
    finally { setBusy(false); }
  }

  async function accept(item: Delivery) {
    const firestore = db;
    if (!user || !firestore) return;
    setBusyId(item.id); setError("");
    try {
      if (!functions) throw new Error("QuickBox delivery services are not configured.");
      await httpsCallable(functions, "acceptDelivery")({ deliveryId: item.id });
      say("Delivery accepted. The customer will see the assignment live.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not accept this delivery."); }
    finally { setBusyId(""); }
  }

  async function advance(item: Delivery, status: "collected" | "delivered", file: File) {
    if (!functions || !storage || !user) return;
    if (!file.type.startsWith("image/") || file.size > 10 * 1024 * 1024) { setError("Choose an image smaller than 10 MB."); return; }
    const pin = window.prompt(status === "collected" ? "Enter the customer's collection PIN" : "Enter the customer's delivery PIN");
    if (!pin) return;
    setBusyId(item.id); setError("");
    try {
      const phase = status === "collected" ? "pickup" : "dropoff";
      const path = `deliveryProofs/${item.id}/${phase}/${user.uid}-${Date.now()}`;
      await uploadBytes(storageRef(storage, path), file, { contentType: file.type, customMetadata: { uid: user.uid, deliveryId: item.id, phase } });
      await httpsCallable(functions, "verifyDeliveryHandover")({
        deliveryId: item.id, phase, pin: pin.trim(), proofPath: path,
      });
      say(status === "collected" ? "Collection PIN and photo verified." : "Delivery PIN and photo verified. Delivery completed.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update the delivery."); }
    finally { setBusyId(""); }
  }

  async function toggleAvailability() {
    if (!user || !db || !courier?.approved) return;
    if (!courier.available && (!courier.mollieOrganizationId || courier.mollieSettlementStatus !== "enabled")) { setError("Complete Mollie business verification and enable settlements before going online."); return; }
    if (!courier.available && !courier.location) {
      setError("Update your current location before going online."); return;
    }
    try {
      await updateDoc(doc(db, "couriers", user.uid), { available: !courier.available, updatedAt: serverTimestamp() });
      say(courier.available ? "You are now offline." : "You are now available.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update availability."); }
  }

  async function enableNotifications() {
    if (!user) return;
    setNotificationBusy(true); setError("");
    try {
      await enableCourierNotifications(user.uid);
      say("Push notifications are enabled on this device.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not enable notifications.");
    } finally {
      setNotificationBusy(false);
    }
  }

  async function updateLocation() {
    if (!user || !db || !courier?.approved || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(async (position) => {
      try {
        await updateDoc(doc(db!, "couriers", user.uid), {
          location: new GeoPoint(position.coords.latitude, position.coords.longitude),
          updatedAt: serverTimestamp(),
        });
        say("Your current location has been updated.");
      } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update location."); }
    }, () => setError("Location permission was not granted."), { enableHighAccuracy: true, timeout: 12000 });
  }


  async function payDelivery(deliveryId: string) {
    if (!functions) return;
    setBusyId(deliveryId); setError("");
    try {
      const result = await httpsCallable(functions, "createMollieCheckout")({ deliveryId });
      const data = result.data as { checkoutUrl?: string; paid?: boolean };
      if (data.checkoutUrl) window.location.assign(data.checkoutUrl);
      else if (data.paid) {
        await httpsCallable(functions, "refreshDeliveryPayment")({ deliveryId });
        const pins = await httpsCallable(functions, "getHandoverPins")({ deliveryId });
        setHandoverPins({ deliveryId, ...(pins.data as { pickupPin: string | null; dropoffPin: string | null }) });
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not start payment."); }
    finally { setBusyId(""); }
  }

  async function checkPayment(deliveryId: string) {
    if (!functions) return;
    setBusyId(deliveryId); setError("");
    try {
      const result = await httpsCallable(functions, "refreshDeliveryPayment")({ deliveryId });
      const status = (result.data as { status: string }).status;
      if (status === "paid") {
        const pins = await httpsCallable(functions, "getHandoverPins")({ deliveryId });
        setHandoverPins({ deliveryId, ...(pins.data as { pickupPin: string | null; dropoffPin: string | null }) });
        say("Payment confirmed. Your handover PINs are ready.");
      } else {
        setError(`Mollie reports payment status: ${status}. You can try again shortly.`);
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not refresh payment status."); }
    finally { setBusyId(""); }
  }

  async function refreshCourierMollie() {
    if (!functions) return;
    setBusy(true); setError("");
    try {
      const result = await httpsCallable(functions, "refreshCourierMollieStatus")({});
      const status = (result.data as { settlementStatus: string }).settlementStatus;
      say(`Mollie settlement capability: ${status}.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not refresh Mollie status."); }
    finally { setBusy(false); }
  }

  async function revealPins(deliveryId: string) {
    if (!functions) return;
    try {
      const result = await httpsCallable(functions, "getHandoverPins")({ deliveryId });
      setHandoverPins({ deliveryId, ...(result.data as { pickupPin: string | null; dropoffPin: string | null }) });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not retrieve handover PINs."); }
  }

  async function connectCourierMollie() {
    if (!functions) return;
    setBusy(true); setError("");
    try {
      const result = await httpsCallable(functions, "startCourierMollieConnect")({
        businessName: businessName.trim(), registrationNumber: businessRegistrationNumber.trim(),
        registeredBusiness: businessRegistered,
      });
      const data = result.data as { authorizationUrl: string };
      window.location.assign(data.authorizationUrl);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not start Mollie onboarding."); }
    finally { setBusy(false); }
  }

  async function submitSupportTicket() {
    if (!functions) return;
    setBusy(true); setError("");
    try {
      await httpsCallable(functions, "createSupportTicket")({ subject: supportSubject.trim(), message: supportMessage.trim() });
      setSupportSubject(""); setSupportMessage("");
      say("Your support request has been sent.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not send your support request."); }
    finally { setBusy(false); }
  }

  async function cancel(item: Delivery) {
    if (!functions) return;
    try {
      const result = await httpsCallable(functions, "cancelDelivery")({ deliveryId: item.id });
      const refundStatus = (result.data as { refundStatus?: string | null }).refundStatus;
      say(refundStatus ? `Request cancelled. Mollie refund status: ${refundStatus}.` : "Request cancelled.");
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not cancel this request."); }
  }

  if (!firebaseConfigured || !auth || !db) {
    return <main className="shell"><div className="brand"><span className="brandmark"><Box size={21}/></span>quickbox</div><section className="panel" style={{ maxWidth: 680, margin: "70px auto" }}><div className="paneltitle">Connect QuickBox to Firebase</div><p className="muted small" style={{ lineHeight: 1.8 }}>{getFirebaseSetupMessage()}</p><p className="small muted">Create a Firebase project, enable Email/Password Authentication and Cloud Firestore, then add the six values to your deployment environment. The app will show its sign-in screen once configured.</p></section></main>;
  }

  if (!authReady || (user && !profileReady)) return <main className="shell"><div className="brand"><span className="brandmark"><Box size={21}/></span>quickbox</div><p className="muted">Loading your secure workspace…</p></main>;

  if (!user || !profile) {
    return <main className="shell auth-shell">
      <header className="topbar"><div className="brand"><span className="brandmark"><Box size={21}/></span>quickbox <span className="pill">LOCAL DELIVERY NETWORK</span></div><span className="pill">FIREBASE CONNECTED</span></header>
      <section className="auth-card panel">
        <div className="eyebrow">DELIVERIES THAT MOVE WITH PEOPLE</div>
        <h1 className="auth-title">{authMode === "register" ? "Join your local delivery network." : "Welcome back."}</h1>
        <p className="muted small">Create an account to send items or earn by delivering along your everyday route.</p>
        <div className="roles" style={{ display: "inline-flex", margin: "16px 0" }}>
          <button className={authMode === "register" ? "active" : ""} onClick={() => setAuthMode("register")}>Create account</button>
          <button className={authMode === "login" ? "active" : ""} onClick={() => setAuthMode("login")}>Sign in</button>
        </div>
        <form className="formgrid" onSubmit={submitAuth}>
          {authMode === "register" && <div className="field full"><label>YOUR NAME</label><input className="control" required autoComplete="name" value={authForm.name} onChange={(event) => setAuthForm({ ...authForm, name: event.target.value })} placeholder="Full name"/></div>}
          {authMode === "register" && <div className="field full"><label>ACCOUNT TYPE</label><select className="control" value={role} onChange={(event) => setRole(event.target.value as Role)}><option value="customer">Customer — I need deliveries</option><option value="courier">Courier — I want to earn</option></select></div>}
          <div className="field full"><label>EMAIL ADDRESS</label><input className="control" type="email" required autoComplete="email" value={authForm.email} onChange={(event) => setAuthForm({ ...authForm, email: event.target.value })} placeholder="you@example.com"/></div>
          <div className="field full"><label>PASSWORD</label><input className="control" type="password" required minLength={8} autoComplete={authMode === "register" ? "new-password" : "current-password"} value={authForm.password} onChange={(event) => setAuthForm({ ...authForm, password: event.target.value })} placeholder="At least 8 characters"/></div>
          {error && <div className="notice full" role="alert">{error}</div>}
          <div className="full"><button className="btn primary" type="submit" disabled={busy}>{busy ? "Please wait…" : authMode === "register" ? "Create my account" : "Sign in"} <ArrowRight size={15}/></button></div>
        </form>
        <p className="small muted" style={{ marginTop: 17 }}>Courier accounts start in review. Approval is required before going online or accepting delivery jobs.</p>
      </section>
    </main>;
  }

  const ownItems = isCourier ? jobs : deliveries;
  return <main className="shell">
    <header className="topbar">
      <div className="brand"><span className="brandmark"><Box size={21}/></span>quickbox <span className="pill">MARKETPLACE PREVIEW</span></div>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}><span className="pill">{isCourier ? "COURIER" : "CUSTOMER"}</span><button className="btn outline" onClick={() => { if (auth) void signOut(auth); }}><LogOut size={14}/> Sign out</button></div>
    </header>
    <div className="layout">
      <aside className="sidebar">
        <div className="side-label">Workspace</div>
        <button className={"navbtn " + (tab === "overview" ? "active" : "")} onClick={() => setTab("overview")}><Compass size={17}/> Overview</button>
        <button className={"navbtn " + (tab === "deliveries" ? "active" : "")} onClick={() => setTab("deliveries")}><Package size={17}/> {isCourier ? "Delivery offers" : "My requests"}</button>
        <button className={"navbtn " + (tab === "wallet" ? "active" : "")} onClick={() => setTab("wallet")}><Wallet size={17}/> {isCourier ? "Earnings & wallet" : "Payments"}</button>
        <div className="side-label" style={{ marginTop: 18 }}>Signed in as</div>
        <div style={{ padding: "9px 12px", fontSize: 12, fontWeight: 700 }}>{profile.displayName || profile.email}</div>
        <div style={{ margin: "14px 5px 4px", padding: 13, background: "#f5f8f2", borderRadius: 13 }}><div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 11, fontWeight: 800 }}><ShieldCheck size={15} color="#638b43"/> Account security</div><p className="small muted" style={{ lineHeight: 1.6 }}>Your account and delivery records are protected by Firebase Authentication and Firestore rules.</p></div>
      </aside>
      <section className="main">
        <div className="hero"><div className="hero-copy"><div className="eyebrow">{isCourier ? "EARN ALONG YOUR WAY" : "YOUR NEIGHBOURHOOD, CONNECTED"}</div><h1>{isCourier ? "A little detour. A little extra." : "Send something. Someone's nearby."}</h1><p>{isCourier ? "Choose delivery opportunities that fit your route. Your jobs and status update live." : "Post a delivery request and follow its progress from collection to arrival."}</p></div><div className="hero-art"><div className="orbit"/>{isCourier ? <Bike size={74} strokeWidth={1.2}/> : <Package size={74} strokeWidth={1.2}/>}</div></div>
        <div className="statgrid">
          <Stat label={isCourier ? "Open offers" : "Your requests"} value={isCourier ? deliveries.length : ownItems.length} icon={<Package size={16}/>}/>
          <Stat label={isCourier ? "Completed jobs" : "In progress"} value={isCourier ? completed.length : active.length} icon={<Route size={16}/>}/>
          <Stat label={isCourier ? "Courier status" : "Delivered"} value={isCourier ? (courier?.approved ? (courier.available ? "Online" : "Offline") : "In review") : ownItems.filter((item) => item.status === "delivered").length} icon={<CheckCircle2 size={16}/>}/>
        </div>

        {handoverPins && !isCourier && <div className="notice" style={{ marginTop: 14 }}><strong>Keep your handover PINs private.</strong><div className="small" style={{ marginTop: 6 }}>{handoverPins.pickupPin ? <>Collection PIN: <strong>{handoverPins.pickupPin}</strong></> : "Collection PIN already verified."} {handoverPins.dropoffPin ? <>· Delivery PIN: <strong>{handoverPins.dropoffPin}</strong></> : "Delivery PIN already verified."} Give each PIN to the courier only at the matching handover.</div></div>}

        {tab === "overview" && !isCourier && <section className="panel">
          <div className="panelhead"><div><div className="paneltitle">Create a delivery</div><div className="small muted" style={{ marginTop: 4 }}>Tell us what needs moving and where it should go.</div></div><span className="tag">About 1 minute</span></div>
          <form className="formgrid" onSubmit={createRequest}>
            <Field label="WHAT ARE YOU SENDING?"><input className="control" required placeholder="e.g. Small parcel, documents, groceries" value={form.item} onChange={(event) => setForm({ ...form, item: event.target.value })}/></Field>
            <Field label="DELIVERY TYPE"><select className="control" value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}><option>Parcel</option><option>Documents</option><option>Shopping</option><option>Other small item</option></select></Field>
            <div className="field"><label>COLLECTION ADDRESS</label><input className="control" required placeholder="Where is the item now?" value={form.pickup} onChange={(event) => setForm({ ...form, pickup: event.target.value })}/><button type="button" className="btn outline" style={{ alignSelf: "flex-start" }} onClick={capturePickupLocation}><LocateFixed size={14}/>{pickupPoint ? "Pickup coordinates captured" : "Use my current location"}</button><span className="small muted">Coordinates help QuickBox find couriers nearby. Address text alone cannot trigger nearby dispatch.</span></div>
            <Field label="DELIVERY ADDRESS"><input className="control" required placeholder="Where should it go?" value={form.dropoff} onChange={(event) => setForm({ ...form, dropoff: event.target.value })}/></Field>
            <Field label="NOTE FOR COURIER (OPTIONAL)"><input className="control" placeholder="Size, access instructions, handling…" value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })}/></Field>
            <Field label="DELIVERY PRICE (€)"><input className="control" type="number" min="2" step=".5" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })}/></Field>
            <div className="full" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}><div className="small muted">Courier share: 80% · QuickBox fee: 20%. Secure checkout is provided by Mollie. Delivery requests are dispatched after payment is confirmed.</div><button className="btn primary" type="submit" disabled={busy}><Plus size={15}/> Publish request <ArrowRight size={15}/></button></div>
          </form>
        </section>}

        {tab === "overview" && isCourier && <section className="panel">
          <div className="panelhead"><div><div className="paneltitle">Your courier status</div><div className="small muted" style={{ marginTop: 4 }}>Your account must be approved before you can go online.</div></div><span className={"tag " + (courier?.approved ? "" : "orange")}>{courier?.approved ? (courier.available ? "Available" : "Offline") : "Approval pending"}</span></div>
          {!courier?.approved ? <div className="notice">Your courier profile has been created and is awaiting review. You cannot receive or accept jobs until QuickBox approves your account.</div> : <><div className="availability"><div><div style={{ fontSize: 13, fontWeight: 800 }}>{courier.available ? "You are visible to customers" : "You are currently offline"}</div><div className="small muted" style={{ marginTop: 4 }}>Go online when you are ready to accept deliveries.</div></div><button className={"switch " + (courier.available ? "on" : "")} onClick={toggleAvailability} aria-label="Toggle availability"><span/></button></div><div style={{ marginTop: 13, display: "flex", gap: 9, flexWrap: "wrap" }}><button className="btn outline" onClick={updateLocation}><LocateFixed size={14}/> Update my location</button><button className="btn outline" onClick={enableNotifications} disabled={notificationBusy}>{notificationBusy ? "Enabling…" : "Enable job notifications"}</button></div></>}{courier?.mollieOrganizationId && <div className="notice" style={{ marginTop: 14 }}>Mollie connected · settlements: <strong>{courier.mollieSettlementStatus || "pending verification"}</strong>. You can go online once settlements are enabled.<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}><button className="btn outline" style={{ marginTop: 8 }} disabled={busy} onClick={refreshCourierMollie}>Refresh Mollie verification</button><button className="btn outline" style={{ marginTop: 8 }} disabled={busy || !businessName || !businessRegistrationNumber} onClick={connectCourierMollie}>Reconnect Mollie</button></div></div>}{!courier?.mollieOrganizationId && <div className="notice" style={{ marginTop: 14 }}><strong>Connect your registered courier business with Mollie</strong><p className="small" style={{ margin: "6px 0 10px" }}>Mollie Marketplace onboarding is restricted to legal entities; private individuals cannot be connected sellers. Ask Mollie to confirm that your registered business legal form is eligible before connecting it.</p><div className="formgrid"><Field label="REGISTERED BUSINESS NAME"><input className="control" value={businessName} onChange={(event) => setBusinessName(event.target.value)} placeholder="Registered business name"/></Field><Field label="BUSINESS REGISTRATION NUMBER"><input className="control" value={businessRegistrationNumber} onChange={(event) => setBusinessRegistrationNumber(event.target.value)} placeholder="Chamber of Commerce number"/></Field></div><label className="small" style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 10 }}><input type="checkbox" checked={businessRegistered} onChange={(event) => setBusinessRegistered(event.target.checked)}/> I confirm that these details belong to a registered legal entity eligible for Mollie Marketplace onboarding.</label><button className="btn primary" style={{ marginTop: 10 }} disabled={busy || !businessRegistered || !businessName.trim() || !businessRegistrationNumber.trim()} onClick={connectCourierMollie}>Connect with Mollie <ArrowRight size={13}/></button></div>}
        </section>}

        {(tab === "overview" || tab === "deliveries") && <section className="panel">
          <div className="panelhead"><div><div className="paneltitle">{isCourier ? (tab === "overview" ? "Your active deliveries" : "Delivery opportunities") : (tab === "overview" ? "Recent delivery activity" : "Your delivery requests")}</div><div className="small muted" style={{ marginTop: 4 }}>Updates arrive automatically from Firestore.</div></div>{tab === "overview" && <button className="btn ghost" onClick={() => setTab("deliveries")}>View all <ArrowRight size={13}/></button>}</div>
          {isCourier && !courier?.approved ? <Empty title="Courier approval required" text="Once approved, nearby delivery requests will appear here."/> : (tab === "deliveries" && isCourier ? deliveries : ownItems).length === 0 ? <Empty title="Nothing here yet" text={isCourier ? "New customer requests will appear when you are approved and online." : "Create your first delivery request above."}/> :
            (tab === "deliveries" && isCourier ? deliveries : ownItems).map((item) => <div key={item.id} style={{ padding: "12px 0", borderBottom: "1px solid #edf1ed" }}>
              <DeliveryRow item={item} isCourier={isCourier}/>
              {isCourier && item.status === "searching" && <button className="btn primary" style={{ marginTop: 9 }} disabled={!courier?.approved || !courier.available || busyId === item.id} onClick={() => accept(item)}>{busyId === item.id ? "Accepting…" : "Accept delivery"} <ArrowRight size={13}/></button>}
              {isCourier && item.courierUid === user.uid && item.status === "accepted" && <label className="btn primary" style={{ marginTop: 9, cursor: "pointer" }}>Verify collection + photo <input type="file" accept="image/*" capture="environment" hidden disabled={busyId === item.id} onChange={(event) => { const file = event.target.files?.[0]; if (file) void advance(item, "collected", file); event.currentTarget.value = ""; }}/><CheckCircle2 size={14}/></label>}
              {isCourier && item.courierUid === user.uid && item.status === "collected" && <label className="btn dark" style={{ marginTop: 9, cursor: "pointer" }}>Verify delivery + photo <input type="file" accept="image/*" capture="environment" hidden disabled={busyId === item.id} onChange={(event) => { const file = event.target.files?.[0]; if (file) void advance(item, "delivered", file); event.currentTarget.value = ""; }}/><CheckCircle2 size={14}/></label>}
              {!isCourier && item.status === "awaiting_payment" && item.paymentStatus && item.paymentStatus !== "unpaid" && <button className="btn outline" style={{ marginTop: 9 }} disabled={busyId === item.id} onClick={() => checkPayment(item.id)}>Check payment status</button>}
              {!isCourier && item.status === "awaiting_payment" && <button className="btn primary" style={{ marginTop: 9 }} disabled={busyId === item.id} onClick={() => payDelivery(item.id)}>{busyId === item.id ? "Opening checkout…" : "Pay securely with Mollie"}</button>}
              {!isCourier && item.paymentStatus === "paid" && ["searching","accepted","collected"].includes(item.status) && <button className="btn outline" style={{ marginTop: 9 }} onClick={() => revealPins(item.id)}>View handover PINs</button>}
              {!isCourier && item.status === "searching" && <button className="btn outline" style={{ marginTop: 9 }} onClick={() => cancel(item)}>Cancel request</button>}
            </div>)}
        </section>}

        {tab === "wallet" && <section className="panel"><div className="panelhead"><div><div className="paneltitle">{isCourier ? "Earnings & wallet" : "Payments"}</div><div className="small muted" style={{ marginTop: 4 }}>Mollie marketplace payment records.</div></div><Wallet size={20}/></div>{isCourier ? <div className="stats"><Stat label="PENDING DELIVERY" value={money(wallet?.pendingMinor ?? 0)} icon={<Wallet size={16}/>} /><Stat label="ROUTED TO MOLLIE" value={money(wallet?.routedMinor ?? 0)} icon={<CheckCircle2 size={16}/>} /></div> : <div className="notice">Customer payments are collected through Mollie's hosted checkout. Payment status and refunds are handled by QuickBox support.</div>}<p className="small muted" style={{ marginTop: 12 }}>“Routed to Mollie” means the amount has been transferred to your connected Mollie balance. Your bank settlement follows Mollie's payout schedule; it is not an instant QuickBox withdrawal.</p></section>}

        {tab === "overview" && <section className="panel"><div className="panelhead"><div><div className="paneltitle">QuickBox support</div><div className="small muted" style={{ marginTop: 4 }}>Send a question about an order or your account.</div></div><ShieldCheck size={18}/></div><div className="formgrid"><Field label="SUBJECT"><input className="control" value={supportSubject} onChange={(event) => setSupportSubject(event.target.value)} placeholder="What do you need help with?"/></Field><Field label="MESSAGE"><textarea className="control" rows={3} value={supportMessage} onChange={(event) => setSupportMessage(event.target.value)} placeholder="Describe the issue…"/></Field></div><button className="btn outline" style={{ marginTop: 10 }} disabled={busy || !supportSubject.trim() || !supportMessage.trim()} onClick={submitSupportTicket}>Send support request</button></section>}
        {error && <div className="notice" role="alert" style={{ marginTop: 12, borderColor: "#efc6c1", color: "#8b3c32" }}>{error}</div>}
        <div className="notice" style={{ marginTop: 15, display: "flex", gap: 9, alignItems: "flex-start" }}><ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 1 }}/><span><strong>QuickBox marketplace preview.</strong> Delivery creation, assignment and handover verification run through trusted Firebase Functions. Mollie checkout and delivery-linked routing are integrated; live processing remains disabled until the Mollie marketplace account is approved and configured.</span></div>
      </section>
    </div>
    {toast && <div className="toast">{toast}</div>}
  </main>;
}

function Stat({ label, value, icon }: { label: string; value: string | number; icon: React.ReactNode }) {
  return <div className="statcard"><div className="stat-top"><span>{label}</span>{icon}</div><div className="stat-value">{value}</div></div>;
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="field"><label>{label}</label>{children}</div>;
}
function Empty({ title, text }: { title: string; text: string }) {
  return <div className="empty"><div className="emptyicon"><Package size={22}/></div><div style={{ fontWeight: 800, fontSize: 13, color: "#55645a" }}>{title}</div><div className="small" style={{ marginTop: 5 }}>{text}</div></div>;
}
function DeliveryRow({ item, isCourier }: { item: Delivery; isCourier: boolean }) {
  const displayPrice = isCourier ? item.courierFeeMinor : item.priceMinor;
  const location = !isCourier && item.courierLocation && ["accepted", "collected"].includes(item.status)
    ? item.courierLocation : null;
  const mapUrl = location
    ? `https://www.openstreetmap.org/export/embed.html?bbox=${location.longitude - 0.006},${location.latitude - 0.004},${location.longitude + 0.006},${location.latitude + 0.004}&layer=mapnik&marker=${location.latitude},${location.longitude}`
    : "";
  return <div>
    <div className="job"><div className="jobicon"><Package size={18}/></div><div className="jobmain"><div className="jobtitle">{item.item}</div><div className="jobroute">{item.pickupAddress} → {item.dropoffAddress}</div>{location && <a className="jobroute" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${location.latitude}&mlon=${location.longitude}#map=16/${location.latitude}/${location.longitude}`}>Open live courier position ↗</a>}<div style={{ marginTop: 6 }}><span className={"tag " + (item.status === "delivered" ? "" : "gray")}>{statusLabel[item.status]}</span></div></div><div style={{ textAlign: "right" }}><div className="jobprice">{money(displayPrice)}</div><div className="jobroute">QB-{item.id.slice(-6).toUpperCase()}</div></div></div>
    {location && <div style={{ margin: "0 0 12px 48px", borderRadius: 12, overflow: "hidden", border: "1px solid #e7ece8" }}><iframe title="Live courier location" src={mapUrl} loading="lazy" referrerPolicy="no-referrer" style={{ width: "100%", height: 190, border: 0, display: "block" }}/><div className="small muted" style={{ padding: "7px 10px" }}>Courier position updates as their device shares GPS. Map tiles are provided by OpenStreetMap.</div></div>}
  </div>;
}
