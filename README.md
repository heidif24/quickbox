# QuickBox

**Deliveries that move with people.**

QuickBox is a local peer-to-peer delivery marketplace. Customers create a delivery request; approved couriers can see eligible open jobs, accept one, verify collection and delivery, and receive earnings through a provider-managed marketplace payout flow.

## Product development status

The clean rebuild is being developed in stages. The current visual workspace is an interactive prototype. The Firebase foundation is being added; the app is not yet a live multi-user service until a Firebase project is configured and authentication, Firestore listeners, trusted dispatch functions and payment integrations are completed and deployed.

## Stack

- Next.js 15, React 19 and TypeScript
- Firebase Authentication for customer and courier accounts
- Cloud Firestore for profiles, courier availability, delivery records and live status
- Cloud Functions for trusted courier dispatch, atomic job acceptance and payment webhooks
- Firebase Cloud Messaging for courier offer notifications
- Firebase Hosting or Vercel for web delivery

No Supabase dependency or service is used.

## Firebase setup

1. Create a Firebase project in the Firebase Console.
2. Enable Authentication → Email/Password.
3. Create a Cloud Firestore database.
4. Register a Web App in Project settings.
5. Copy .env.example to .env.local and enter the Web App configuration values.
6. Deploy rules and indexes with: firebase deploy --only firestore:rules,firestore:indexes
7. Deploy Cloud Functions after the functions package has been built.

The values in .env.local are Firebase Web App configuration, not privileged Admin SDK credentials. Never commit .env.local, service-account JSON, private keys, payment secrets or webhook secrets.

## Firestore model

- users/{uid} — account profile fields owned by the authenticated user.
- couriers/{uid} — courier vehicle, availability and location; approval is admin-controlled.
- deliveries/{deliveryId} — customer request, price split, courier assignment and lifecycle.
- deliveryOffers/{offerId} — server-created courier-specific offers.
- wallets/{uid} and ledger/{entryId} — server-managed balances and immutable ledger entries.

All money is stored as integer minor units (for example, euro cents), never floating-point currency values.

## Security boundaries

- A customer can create a request only for their own UID.
- A courier cannot approve their own account.
- Only approved couriers can accept jobs.
- Wallets and ledger entries are read-only to clients; trusted server code alone writes financial records.
- Real payment collection and payouts must be handled by a marketplace payment provider after identity verification and country eligibility checks.

## Run locally

Run npm install, then npm run dev. Open http://localhost:3000.

The prototype demonstrates the interface only. Firebase configuration and backend deployment are required before this becomes a live multi-user app.
