# QuickBox

**Deliveries that move with people.**

QuickBox is a route-aware local delivery marketplace concept. Customers post an item, collection point and destination. Available couriers can review delivery offers, voluntarily accept a job, confirm collection and delivery, and track their earnings.

## Run locally

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Included in this clean rebuild

- Customer and courier workspaces with a responsive interface
- Customer delivery request creation (parcels, documents, shopping and other small items)
- Courier availability switch and browser geolocation permission flow
- Delivery offers and voluntary acceptance
- Collection and delivery state transitions with handover codes
- Courier earnings ledger and demo withdrawal requests
- Customer request tracking and courier job history
- Local browser persistence for demonstrations

## Important: prototype, not live marketplace

The current build is an interactive **single-browser demo**. Records are stored in browser localStorage. It does not yet provide real multi-user accounts, server-side dispatch, continuous live GPS, real payment collection, bank payouts, push notifications, courier identity checks or production data storage. The demo wallet never moves real money.

A real launch needs these integrations and controls:

1. Authentication and durable database (e.g. Supabase/Postgres), row-level security and realtime subscriptions.
2. Server-side geospatial dispatch and offer expiry. Never trust client-submitted courier availability or location.
3. Marketplace payment provider with verified connected accounts and split settlement/payout support.
4. Identity, age, right-to-work and courier eligibility checks.
5. Proof-of-pickup/dropoff, audit logs, dispute/refund flows and fraud controls.
6. GDPR privacy notices, location minimisation, retention/deletion workflows and access controls.
7. Legal review of platform-worker classification, consumer terms, DAC7, insurance and applicable delivery/food rules in each launch country.

Do not represent the demo wallet or browser location as a live operational service. Payment-provider credentials must remain server-side and must never be committed to Git.

## Product direction

The intended matching flow is: customer request -> eligible nearby available couriers are notified -> courier accepts -> pickup verification -> delivery verification -> payment capture and provider-managed courier payout. The prototype demonstrates the user journey; the production backend and regulated payment integration are the next engineering phase.
