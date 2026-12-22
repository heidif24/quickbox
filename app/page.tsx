"use client";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, Bike, Box, Check, CheckCircle2, ChevronRight, Compass, CreditCard, Euro, LocateFixed, MapPin, Package, Plus, Route, Send, ShieldCheck, ShoppingBag, Sparkles, Wallet } from "lucide-react";

type Status = "searching"|"accepted"|"collected"|"delivered"|"cancelled";
type Delivery = {id:string;item:string;category:string;from:string;to:string;note:string;fee:number;courierFee:number;status:Status;createdAt:number;courier?:string;pickupCode:string;dropCode:string};
type Payout = {id:string;amount:number;status:"processing";createdAt:number};
type Data = {deliveries:Delivery[];balance:number;totalEarned:number;payouts:Payout[];available:boolean;location:string};
const KEY="quickbox-demo-v1";
const blank:Data={deliveries:[],balance:0,totalEarned:0,payouts:[],available:false,location:"Location not shared"};
const money=(n:number)=>new Intl.NumberFormat("en-IE",{style:"currency",currency:"EUR"}).format(n);
const idShort=(s:string)=>s.slice(-6).toUpperCase();
const statusText:Record<Status,string>={searching:"Finding courier",accepted:"Courier assigned",collected:"On the way",delivered:"Delivered",cancelled:"Cancelled"};

export default function Home(){
 const [data,setData]=useState<Data>(blank),[ready,setReady]=useState(false);
 const [role,setRole]=useState<"customer"|"courier">("customer");
 const [tab,setTab]=useState<"overview"|"deliveries"|"wallet">("overview");
 const [toast,setToast]=useState("");
 const [locating,setLocating]=useState(false);
 const [amount,setAmount]=useState("");
 const [form,setForm]=useState({item:"",category:"Parcel",from:"",to:"",note:"",fee:"5.50"});
 useEffect(()=>{try{const raw=localStorage.getItem(KEY);if(raw)setData({...blank,...JSON.parse(raw)});}catch{}setReady(true)},[]);
 useEffect(()=>{if(ready)localStorage.setItem(KEY,JSON.stringify(data));},[data,ready]);
 useEffect(()=>{if(!toast)return;const t=setTimeout(()=>setToast(""),3200);return()=>clearTimeout(t)},[toast]);
 const active=data.deliveries.filter(d=>["searching","accepted","collected"].includes(d.status));
 const openOffers=data.deliveries.filter(d=>d.status==="searching");
 const myJobs=data.deliveries.filter(d=>d.courier==="You");
 const completed=data.deliveries.filter(d=>d.status==="delivered");
 const offersCount=useMemo(()=>openOffers.length,[openOffers.length]);
 function say(s:string){setToast(s)}
 function patch(id:string,changes:Partial<Delivery>){setData(p=>({...p,deliveries:p.deliveries.map(d=>d.id===id?{...d,...changes}:d)}))}
 function create(e:FormEvent){e.preventDefault();if(!form.item.trim()||!form.from.trim()||!form.to.trim()){say("Add an item and both addresses to continue.");return}const fee=Math.max(2,Number(form.fee)||5.5);const d:Delivery={id:crypto.randomUUID(),item:form.item.trim(),category:form.category,from:form.from.trim(),to:form.to.trim(),note:form.note.trim(),fee,courierFee:Number((fee*.8).toFixed(2)),status:"searching",createdAt:Date.now(),pickupCode:String(Math.floor(1000+Math.random()*9000)),dropCode:String(Math.floor(1000+Math.random()*9000))};setData(p=>({...p,deliveries:[d,...p.deliveries]}));setForm({item:"",category:"Parcel",from:"",to:"",note:"",fee:"5.50"});setTab("deliveries");say("Request posted. Nearby couriers can now see it.")}
 function accept(d:Delivery){patch(d.id,{status:"accepted",courier:"You"});say("Accepted. Collection details are unlocked.")}
 function collect(d:Delivery){patch(d.id,{status:"collected"});say("Collection confirmed. Safe journey!")}
 function finish(d:Delivery){patch(d.id,{status:"delivered"});setData(p=>({...p,balance:Number((p.balance+d.courierFee).toFixed(2)),totalEarned:Number((p.totalEarned+d.courierFee).toFixed(2))}));say("Completed. Demo earnings added to your wallet.")}
 function availability(){setData(p=>({...p,available:!p.available}));say(data.available?"You are now offline.":"You are available for nearby delivery requests.")}
 function locate(){if(!navigator.geolocation){say("This browser does not support location.");return}setLocating(true);navigator.geolocation.getCurrentPosition(pos=>{setData(p=>({...p,location:pos.coords.latitude.toFixed(4)+", "+pos.coords.longitude.toFixed(4)}));setLocating(false);say("Location updated on this device.");},()=>{setLocating(false);say("Location permission was not granted.");},{enableHighAccuracy:true,timeout:10000})}
 function withdraw(){const n=Number(amount);if(!n||n<=0||n>data.balance){say("Enter an amount within your available balance.");return}setData(p=>({...p,balance:Number((p.balance-n).toFixed(2)),payouts:[{id:crypto.randomUUID(),amount:n,status:"processing",createdAt:Date.now()},...p.payouts]}));setAmount("");say("Demo withdrawal recorded. No real bank transfer was made.")}
 function samples(){const t=Date.now();const list:Delivery[]=[{id:crypto.randomUUID(),item:"Books · small parcel",category:"Parcel",from:"Nijmegen Central Station",to:"Nijmegen-Oost",note:"Keep dry, please.",fee:5.5,courierFee:4.4,status:"searching",createdAt:t,pickupCode:"4821",dropCode:"7316"},{id:crypto.randomUUID(),item:"One bag of groceries",category:"Shopping",from:"Nijmegen city centre",to:"Hatert",note:"One light bag. No chilled items.",fee:6.5,courierFee:5.2,status:"searching",createdAt:t-50000,pickupCode:"1934",dropCode:"8250"}];setData(p=>({...p,deliveries:[...list,...p.deliveries]}));say("Two sample delivery offers added.")}
 const visible=role==="customer"?data.deliveries:[...myJobs,...openOffers];
 if(!ready)return <main className="shell"><div className="brand"><span className="brandmark"><Box/></span>quickbox</div></main>;
 return <main className="shell">
  <header className="topbar"><div className="brand"><span className="brandmark"><Box size={21}/></span>quickbox <span className="pill">LOCAL DELIVERY NETWORK</span></div><div style={{display:"flex",alignItems:"center",gap:11}}><span className="pill">● DEMO MODE</span><div className="roles"><button className={role==="customer"?"active":""} onClick={()=>{setRole("customer");setTab("overview")}}>Customer</button><button className={role==="courier"?"active":""} onClick={()=>{setRole("courier");setTab("overview")}}>Courier</button></div></div></header>
  <div className="layout">
   <aside className="sidebar"><div className="side-label">Workspace</div>
    <button className={"navbtn "+(tab==="overview"?"active":"")} onClick={()=>setTab("overview")}><Compass size={17}/> Overview</button>
    <button className={"navbtn "+(tab==="deliveries"?"active":"")} onClick={()=>setTab("deliveries")}><Package size={17}/> {role==="customer"?"My requests":"Delivery offers"}{role==="courier"&&offersCount>0&&<span className="tag" style={{marginLeft:"auto"}}>{offersCount}</span>}</button>
    <button className={"navbtn "+(tab==="wallet"?"active":"")} onClick={()=>setTab("wallet")}><Wallet size={17}/> {role==="customer"?"Payments":"Earnings & wallet"}</button>
    <div className="side-label" style={{marginTop:18}}>The idea</div><div style={{padding:"9px 12px",fontSize:11,lineHeight:1.7,color:"#87938b"}}>Deliveries that move with people. A local network powered by everyday journeys.</div>
    <div style={{margin:"14px 5px 4px",padding:13,background:"#f5f8f2",borderRadius:13}}><div style={{display:"flex",alignItems:"center",gap:7,fontSize:11,fontWeight:800}}><ShieldCheck size={15} color="#638b43"/> Built for trust</div><p style={{fontSize:10,lineHeight:1.6,color:"#849087",margin:"7px 0 0"}}>Collection codes, delivery confirmation and transparent courier earnings.</p></div>
   </aside>
   <section className="main">
    <div className="hero"><div className="hero-copy"><div className="eyebrow">{role==="customer"?"YOUR NEIGHBOURHOOD, CONNECTED":"EARN ALONG YOUR WAY"}</div><h1>{role==="customer"?"Send something. Someone's nearby.":"A little detour. A little extra."}</h1><p>{role==="customer"?"QuickBox connects your delivery with nearby people who are available to collect and bring it to you.":"Turn everyday journeys into extra earnings. Go online when it suits you and choose deliveries that work for you."}</p></div><div className="hero-art"><div className="orbit"/><Bike size={74} strokeWidth={1.2}/></div></div>
    <div className="statgrid">
     <Stat label={role==="customer"?"Your requests":"Open offers"} value={role==="customer"?data.deliveries.length:openOffers.length} icon={<Package size={16}/>}/>
     <Stat label={role==="customer"?"In progress":"Completed deliveries"} value={role==="customer"?active.length:completed.length} icon={<Route size={16}/>}/>
     <Stat label={role==="customer"?"Delivered":"Your earnings"} value={role==="customer"?completed.length:money(data.totalEarned)} icon={<Euro size={16}/>}/>
    </div>
    {tab==="overview"&&role==="customer"&&<section className="panel"><div className="panelhead"><div><div className="paneltitle">Create a delivery</div><div className="small muted" style={{marginTop:4}}>Tell us what needs moving and where it should go.</div></div><span className="tag">About 1 minute</span></div>
     <form className="formgrid" onSubmit={create}>
      <Field label="WHAT ARE YOU SENDING?"><input className="control" placeholder="e.g. Small parcel, documents, groceries" value={form.item} onChange={e=>setForm({...form,item:e.target.value})}/></Field>
      <Field label="DELIVERY TYPE"><select className="control" value={form.category} onChange={e=>setForm({...form,category:e.target.value})}><option>Parcel</option><option>Documents</option><option>Shopping</option><option>Other small item</option></select></Field>
      <Field label="COLLECTION ADDRESS"><input className="control" placeholder="Where is the item now?" value={form.from} onChange={e=>setForm({...form,from:e.target.value})}/></Field>
      <Field label="DELIVERY ADDRESS"><input className="control" placeholder="Where should it go?" value={form.to} onChange={e=>setForm({...form,to:e.target.value})}/></Field>
      <Field label="NOTE FOR COURIER (OPTIONAL)"><input className="control" placeholder="Size, access instructions, handling..." value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></Field>
      <Field label="DELIVERY PRICE (€)"><input className="control" type="number" min="2" step=".5" value={form.fee} onChange={e=>setForm({...form,fee:e.target.value})}/></Field>
      <div className="full" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}><div className="small muted">Courier receives approximately 80% · platform retains 20% (demo).</div><button className="btn primary" type="submit"><Plus size={15}/> Find a courier <ArrowRight size={15}/></button></div>
     </form>
    </section>}
    {tab==="overview"&&role==="courier"&&<><section className="panel"><div className="panelhead"><div><div className="paneltitle">Your courier status</div><div className="small muted" style={{marginTop:4}}>Go available when you are ready to accept a delivery.</div></div><span className={"tag "+(data.available?"":"gray")}>{data.available?"● Available":"○ Offline"}</span></div>
      <div className="availability"><div><div style={{fontSize:13,fontWeight:800}}>{data.available?"You're visible for nearby requests":"You're currently offline"}</div><div className="small muted" style={{marginTop:4}}>{data.available?"New matching requests will appear below.":"Switch on availability whenever it suits you."}</div></div><button className={"switch "+(data.available?"on":"")} onClick={availability} aria-label="Toggle availability"><span/></button></div>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginTop:13,gap:10,flexWrap:"wrap"}}><div className="small muted" style={{display:"flex",alignItems:"center",gap:6}}><LocateFixed size={14}/>{data.location}</div><button className="btn outline" onClick={locate} disabled={locating}><MapPin size={14}/>{locating?"Locating...":"Update my location"}</button></div>
     </section><section className="panel"><div className="panelhead"><div><div className="paneltitle">Delivery opportunities</div><div className="small muted" style={{marginTop:4}}>Choose only requests that suit you.</div></div><button className="btn ghost" onClick={samples}><Sparkles size={14}/> Load demo offers</button></div>
      {!data.available&&<div className="notice" style={{marginBottom:12}}>Switch availability on to start receiving offers. You can explore sample requests in demo mode.</div>}
      {openOffers.length===0?<Empty title="No open deliveries right now" text="New requests will appear here when customers post them."/>:openOffers.map(d=><div className="job" key={d.id}><div className="jobicon"><Package size={19}/></div><div className="jobmain"><div className="jobtitle">{d.item}</div><div className="jobroute">{d.from} → {d.to}</div><div style={{marginTop:7}}><span className="tag">{d.category}</span></div></div><div style={{textAlign:"right"}}><div className="jobprice">{money(d.courierFee)}</div><button className="btn primary" style={{marginTop:7,padding:"8px 11px"}} onClick={()=>accept(d)} disabled={!data.available}>Accept <ChevronRight size={13}/></button></div></div>)}
     </section></>}
    {tab==="overview"&&<section className="panel"><div className="panelhead"><div><div className="paneltitle">{role==="customer"?"Recent delivery activity":"Your active deliveries"}</div><div className="small muted" style={{marginTop:4}}>Stay up to date with every handover.</div></div><button className="btn ghost" onClick={()=>setTab("deliveries")}>View all <ArrowRight size={13}/></button></div>
     {(role==="customer"?data.deliveries:myJobs).slice(0,3).length===0?<Empty title="Nothing here yet" text={role==="customer"?"Create your first delivery request above.":"Accept an offer to see it here."}/>: (role==="customer"?data.deliveries:myJobs).slice(0,3).map(d=><DeliveryRow key={d.id} d={d}/>)}
    </section>}
    {tab==="deliveries"&&<section className="panel"><div className="panelhead"><div><div className="paneltitle">{role==="customer"?"Your delivery requests":"Delivery offers"}</div><div className="small muted" style={{marginTop:4}}>{role==="customer"?"Track every request from collection to completion.":"Accept, collect and complete deliveries at your own pace."}</div></div>{role==="courier"&&<button className="btn ghost" onClick={samples}><Sparkles size={14}/> Demo offers</button>}</div>
     {visible.length===0?<Empty title="No deliveries to show" text="Create a request or load demo offers to explore the flow."/>:visible.map(d=><div key={d.id} style={{padding:"12px 0",borderBottom:"1px solid #edf1ed"}}><DeliveryRow d={d}/>
      {role==="courier"&&d.status==="searching"&&<button className="btn primary" style={{marginTop:9}} onClick={()=>accept(d)} disabled={!data.available}>Accept delivery <ArrowRight size={13}/></button>}
      {role==="courier"&&d.courier==="You"&&<div style={{display:"flex",gap:8,marginTop:10,flexWrap:"wrap"}}>{d.status==="accepted"&&<button className="btn primary" onClick={()=>collect(d)}><Check size={14}/> Confirm collection · {d.pickupCode}</button>}{d.status==="collected"&&<button className="btn dark" onClick={()=>finish(d)}><CheckCircle2 size={14}/> Confirm delivery · {d.dropCode}</button>}{d.status==="delivered"&&<span className="tag">Earnings added · {money(d.courierFee)}</span>}</div>}
     </div>)}
    </section>}
    {tab==="wallet"&&<section className="panel"><div className="panelhead"><div><div className="paneltitle">{role==="courier"?"Your earnings":"Payment history"}</div><div className="small muted" style={{marginTop:4}}>A clear record of completed deliveries and payouts.</div></div><Wallet size={20}/></div>
     {role==="courier"?<><div className="walletcard"><div className="small" style={{color:"#668052",fontWeight:800}}>AVAILABLE DEMO BALANCE</div><div className="walletamount">{money(data.balance)}</div><div className="small muted">Total earned: {money(data.totalEarned)}</div></div><div style={{display:"flex",gap:9,marginTop:15,flexWrap:"wrap"}}><input className="control" style={{maxWidth:180}} type="number" min=".01" step=".01" placeholder="Amount (€)" value={amount} onChange={e=>setAmount(e.target.value)}/><button className="btn dark" onClick={withdraw} disabled={data.balance<=0}><ArrowUpRight size={15}/> Request withdrawal</button></div><div className="notice" style={{marginTop:13}}>Demo wallet only. Real identity checks, regulated marketplace payouts and instant bank withdrawals require a connected payment provider and verified courier onboarding.</div><h3 className="paneltitle" style={{marginTop:22}}>Payout history</h3>{data.payouts.length===0?<p className="small muted">No withdrawals yet.</p>:data.payouts.map(p=><div className="job" key={p.id}><div className="jobicon"><ArrowUpRight size={17}/></div><div className="jobmain"><div className="jobtitle">Withdrawal request</div><div className="jobroute">{new Date(p.createdAt).toLocaleString()}</div></div><div style={{textAlign:"right"}}><div className="jobprice">{money(p.amount)}</div><span className="tag orange">Demo · processing</span></div></div>)}</>:<Empty title="No customer payments yet" text="Checkout will be enabled when a marketplace payment provider is connected."/>}
    </section>}
    <div className="notice" style={{marginTop:15,display:"flex",gap:9,alignItems:"flex-start"}}><ShieldCheck size={16} style={{flexShrink:0,marginTop:1}}/><span><strong>Prototype notice:</strong> Interactive local demo. Data is stored in this browser only; it is not a live multi-user service. Real GPS dispatch, identity verification, secure payments, payouts, notifications and production storage require backend integrations and operational setup.</span></div>
   </section>
  </div>
  {toast&&<div className="toast">{toast}</div>}
 </main>
}
function Stat({label,value,icon}:{label:string;value:string|number;icon:ReactNode}){return <div className="statcard"><div className="stat-top"><span>{label}</span>{icon}</div><div className="stat-value">{value}</div><div className="small muted">Across this demo workspace</div></div>}
function Field({label,children}:{label:string;children:ReactNode}){return <div className="field"><label>{label}</label>{children}</div>}
function Empty({title,text}:{title:string;text:string}){return <div className="empty"><div className="emptyicon"><Package size={22}/></div><div style={{fontWeight:800,fontSize:13,color:"#55645a"}}>{title}</div><div className="small" style={{marginTop:5}}>{text}</div></div>}
function DeliveryRow({d}:{d:Delivery}){const Icon=d.category==="Shopping"?ShoppingBag:d.category==="Documents"?Send:Package;return <div className="job"><div className="jobicon"><Icon size={18}/></div><div className="jobmain"><div className="jobtitle">{d.item}</div><div className="jobroute">{d.from} → {d.to}</div><div style={{marginTop:6}}><span className={"tag "+(d.status==="delivered"?"":"gray")}>{statusText[d.status]}</span></div></div><div style={{textAlign:"right"}}><div className="jobprice">{money(d.fee)}</div><div className="jobroute">QB-{idShort(d.id)}</div></div></div>}
