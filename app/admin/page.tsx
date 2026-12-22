"use client";

import { useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { collection, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { ArrowLeft, CheckCircle2, ShieldCheck, Users } from "lucide-react";
import Link from "next/link";
import { auth, db, firebaseConfigured, functions } from "@/lib/firebase";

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
