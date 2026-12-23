"use client";

import { useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { collection, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { ArrowLeft, CheckCircle2, ShieldCheck, Users } from "lucide-react";
import Link from "next/link";
import { auth, db, firebaseConfigured, functions } from "@/lib/firebase";

type Delivery = { id: string; item: string; pickupAddress: string; dropoffAddress: string; status: string; priceMinor?: number; paymentStatus?: string; payoutStatus?: string; molliePaymentId?: string; courierUid?: string | null; pickupProofPath?: string; dropoffProofPath?: string; };
type SupportTicket = { id: string; uid: string; deliveryId?: string | null; subject: string; message: string; status: string; createdAt?: { toDate?: () => Date }; };
type Courier = {
  id: string;
  displayName?: string;
  vehicleType?: string;
  email?: string;
  createdAt?: { toDate?: () => Date };
};

export default function AdminPage() {
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState<Courier[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [busyUid, setBusyUid] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!auth) { setReady(true); return; }
    return onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setIsAdmin(false);
      if (!nextUser) { setReady(true); return; }
      try {
        const token = await nextUser.getIdTokenResult(true);
        setIsAdmin(token.claims.admin === true);
      } catch {
        setError("Could not verify administrator access.");
      } finally {
        setReady(true);
      }
    });
  }, []);

  useEffect(() => {
    if (!user || !isAdmin || !db) { setPending([]); return; }
    return onSnapshot(
      query(collection(db, "couriers"), where("approved", "==", false), orderBy("createdAt", "desc")),
      (snapshot) => setPending(snapshot.docs.map((item) => ({ id: item.id, ...item.data() } as Courier))),
      (reason) => setError(reason.message),
    );
  }, [user, isAdmin]);

  useEffect(() => {
    if (!user || !isAdmin || !db) { setDeliveries([]); return; }
    return onSnapshot(
      query(collection(db, "deliveries"), orderBy("createdAt", "desc"), limit(50)),
      (snapshot) => setDeliveries(snapshot.docs.map((item) => ({ id: item.id, ...item.data() } as Delivery))),
      (reason) => setError(reason.message),
    );
  }, [user, isAdmin]);

  useEffect(() => {
    if (!user || !isAdmin || !db) { setTickets([]); return; }
    return onSnapshot(
      query(collection(db, "supportTickets"), orderBy("createdAt", "desc"), limit(50)),
      (snapshot) => setTickets(snapshot.docs.map((item) => ({ id: item.id, ...item.data() } as SupportTicket))),
      (reason) => setError(reason.message),
    );
  }, [user, isAdmin]);

  async function viewProof(deliveryId: string, phase: "pickup" | "dropoff") {
    if (!functions) return;
    try {
      const result = await httpsCallable(functions, "getDeliveryProofUrl")({ deliveryId, phase });
      const data = result.data as { url: string };
      window.open(data.url, "_blank", "noopener,noreferrer");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not open photo evidence."); }
  }

  async function refund(delivery: Delivery) {
    if (!functions) return;
    const amount = window.prompt(`Full remaining refund in EUR (maximum €${((delivery.priceMinor ?? 0) / 100).toFixed(2)})`);
    if (!amount) return;
    const amountMinor = Math.round(Number(amount) * 100);
    const reason = window.prompt("Reason for refund");
    if (!reason) return;
    try {
      const result = await httpsCallable(functions, "adminRefundMolliePayment")({
        deliveryId: delivery.id, refundId: crypto.randomUUID(), amountMinor, reason,
      });
      const data = result.data as { status: string };
      setMessage(`Refund submitted to Mollie (${data.status}).`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not submit refund."); }
  }

  async function updateTicket(ticketId: string, status: "in_review" | "resolved") {
    if (!functions) return;
    try {
      await httpsCallable(functions, "updateSupportTicket")({ ticketId, status });
      setMessage(`Support ticket updated: ${status}.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update support ticket."); }
  }

  async function approve(uid: string) {
    if (!functions) return;
    setBusyUid(uid); setError(""); setMessage("");
    try {
      const action = httpsCallable<{ uid: string }, { uid: string; approved: boolean }>(functions, "approveCourier");
      await action({ uid });
      setMessage("Courier approved. They can now go online.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not approve this courier.");
    } finally {
      setBusyUid("");
    }
  }

  if (!firebaseConfigured) return <main className="shell"><section className="panel" style={{ marginTop: 50 }}>Connect Firebase before opening the administrator workspace.</section></main>;
  if (!ready) return <main className="shell"><p className="muted">Checking administrator access…</p></main>;

  return <main className="shell auth-shell">
    <header className="topbar">
      <div className="brand"><span className="brandmark"><ShieldCheck size={20}/></span>quickbox <span className="pill">ADMINISTRATION</span></div>
      <Link href="/" className="btn outline"><ArrowLeft size={14}/> Back to app</Link>
    </header>
    <section className="panel" style={{ marginTop: 28 }}>
      <div className="panelhead"><div><div className="paneltitle">Live delivery operations</div><div className="small muted" style={{ marginTop: 4 }}>Recent requests currently awaiting a courier or in progress.</div></div><span className="tag">{deliveries.length} active</span></div>
      {deliveries.length === 0 ? <div className="empty">No deliveries recorded yet.</div> : deliveries.map((delivery) => <div className="job" key={delivery.id} style={{ padding: "12px 0", borderBottom: "1px solid #edf1ed" }}>
        <div className="jobicon"><Users size={18}/></div><div className="jobmain"><div className="jobtitle">{delivery.item}</div><div className="jobroute">{delivery.pickupAddress} → {delivery.dropoffAddress}</div><div className="small muted">QB-{delivery.id.slice(-6).toUpperCase()} · Courier: {delivery.courierUid || "Not assigned"} · Payment: {delivery.paymentStatus || "unpaid"} · Payout: {delivery.payoutStatus || "not routed"}</div>
          <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 8 }}>
            {delivery.pickupProofPath && <button className="btn outline" onClick={() => viewProof(delivery.id, "pickup")}>Collection photo</button>}
            {delivery.dropoffProofPath && <button className="btn outline" onClick={() => viewProof(delivery.id, "dropoff")}>Delivery photo</button>}
            {delivery.paymentStatus === "paid" && delivery.status === "searching" && !delivery.courierUid && delivery.payoutStatus !== "routed" && <button className="btn outline" onClick={() => refund(delivery)}>Refund</button>}
          </div>
        </div><div style={{ textAlign: "right" }}><span className="tag gray">{delivery.status}</span><div className="small muted" style={{ marginTop: 5 }}>{typeof delivery.priceMinor === "number" ? (delivery.priceMinor / 100).toFixed(2) + " EUR" : ""}</div></div>
      </div>)}
    </section>
    <section className="panel" style={{ marginTop: 28 }}>
      <div className="panelhead"><div><div className="paneltitle">Customer and courier support</div><div className="small muted" style={{ marginTop: 4 }}>Review and resolve support requests.</div></div><span className="tag">{tickets.filter((ticket) => ticket.status !== "resolved").length} open</span></div>
      {tickets.length === 0 ? <div className="empty">No support tickets have been submitted.</div> : tickets.map((ticket) => <div className="job" key={ticket.id} style={{ padding: "12px 0", borderBottom: "1px solid #edf1ed" }}>
        <div className="jobicon"><ShieldCheck size={18}/></div><div className="jobmain"><div className="jobtitle">{ticket.subject}</div><div className="jobroute">{ticket.message}</div><div className="small muted">Ticket {ticket.id} · User {ticket.uid} {ticket.deliveryId ? `· Delivery QB-${ticket.deliveryId.slice(-6).toUpperCase()}` : ""}</div></div><div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}><span className="tag gray">{ticket.status}</span>{ticket.status === "open" && <button className="btn outline" onClick={() => updateTicket(ticket.id, "in_review")}>Review</button>}{ticket.status !== "resolved" && <button className="btn primary" onClick={() => updateTicket(ticket.id, "resolved")}>Resolve</button>}</div>
      </div>)}
    </section>
    <section className="panel" style={{ marginTop: 28 }}>
      <div className="panelhead">
        <div><div className="paneltitle">Courier review</div><div className="small muted" style={{ marginTop: 4 }}>Review new courier profiles before allowing them to receive delivery requests.</div></div>
        <span className="tag"><Users size={13}/> {pending.length} awaiting review</span>
      </div>
      {!user ? <div className="notice">Sign in to your QuickBox administrator account, then return to this page.</div>
        : !isAdmin ? <div className="notice">This account does not have QuickBox administrator privileges.</div>
        : pending.length === 0 ? <div className="empty"><CheckCircle2 size={22}/><div>No courier applications are waiting for review.</div></div>
        : pending.map((courier) => <div key={courier.id} className="job" style={{ padding: "15px 0", borderBottom: "1px solid #edf1ed" }}>
          <div className="jobicon"><Users size={18}/></div>
          <div className="jobmain"><div className="jobtitle">{courier.displayName || "Courier applicant"}</div><div className="jobroute">{courier.vehicleType || "Vehicle not specified"} · UID {courier.id}</div><div className="small muted">{courier.createdAt?.toDate?.().toLocaleString() || "Application date unavailable"}</div></div>
          <button className="btn primary" disabled={busyUid === courier.id} onClick={() => approve(courier.id)}>{busyUid === courier.id ? "Approving…" : "Approve courier"}</button>
        </div>)}
      {message && <div className="notice" style={{ marginTop: 14 }}>{message}</div>}
      {error && <div className="notice" role="alert" style={{ marginTop: 14 }}>{error}</div>}
    </section>
    <p className="small muted" style={{ marginTop: 12 }}>Administrator access is controlled by Firebase custom claims. Never grant admin access through a client-side profile field.</p>
  </main>;
}
