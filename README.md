# QuickBox

**Deliveries that move with people.**

QuickBox is a peer-to-peer local delivery marketplace. Customers create delivery requests; approved couriers receive nearby offers, accept jobs, verify collection and delivery with one-time PINs, and share live GPS while a job is active.

## Current application capabilities

- Responsive customer and courier workspaces with Firebase email/password authentication.
- Customer delivery creation and courier acceptance through authenticated callable Cloud Functions.
- Server-calculated 80/20 offer split (courier share / platform share); the customer’s offer amount is validated server-side.
- Nearby dispatch to approved, available couriers within 8 km, with push notification support.
- Two-minute offer expiry and scheduled retry to the next nearby couriers.
- One-time collection and delivery PINs; only salted-context SHA-256 digests are stored, with a limit on incorrect attempts.
- Customer-facing courier location updates mirrored onto the assigned delivery; customers can open the current position in a map.
- Courier approval through Firebase custom claims and the administrator workspace.
- Firestore and Storage security rules.

## Firebase setup and deployment

1. Create a Firebase project and enable Email/Password Authentication.
2. Create a Cloud Firestore database and enable Firebase Storage.
3. Register a Firebase Web App and copy the public web configuration from `.env.example` into Vercel environment variables.
4. Enable Cloud Messaging and create a Web Push VAPID key if browser push notifications are required.
5. Install Firebase CLI, authenticate a project owner, and select the project: `firebase use --add`.
6. Set a budget alert and upgrade the Firebase project to Blaze; scheduled functions and production Cloud Functions require billing.
7. Deploy: `firebase deploy --only firestore:rules,firestore:indexes,storage,functions`.
8. Configure the Vercel project environment variables and redeploy the production deployment.
9. Bootstrap the first administrator from a trusted environment with Google Application Default Credentials:
   `cd functions && QUICKBOX_ADMIN_UID="AUTH_USER_UID" npm run set-admin`.

Required public Vercel variables are listed in `.env.example`. Never place Firebase Admin service-account credentials or payment secrets in client-side variables or commit them to Git.

## Important trust boundaries

- The browser cannot create, assign, cancel or complete delivery documents directly. Authenticated Cloud Functions own those lifecycle mutations.
- The server calculates the fee split; clients cannot alter the courier share or platform share.
- Collection and delivery PINs are generated server-side. Only their hashes are persisted.
- Courier accounts begin unavailable and unapproved. Approval requires an administrator custom claim.
- Customers read only their own deliveries; couriers read their offers and assigned deliveries.
- Wallet and ledger records remain server-managed. This release does not collect or transfer real money.

## Not yet cleared for public launch

- Payment provider onboarding, marketplace payment collection, webhook signature verification, refunds, chargeback/dispute handling, double-entry ledger, and bank payouts.
- Photo proof upload and review workflow.
- Expanded admin operations for delivery intervention, support cases, refunds and payout reconciliation. Photo evidence is captured and stored for each handover, but a dedicated review interface is not yet available.
- Emulator-based Firestore/Storage rules tests, automated browser end-to-end tests, production monitoring and live device testing.
- Country-specific legal, consumer-protection, tax, insurance, courier classification and privacy review.
- Actual Firebase project deployment and Vercel environment configuration must be completed by an authorised project owner.

The payment layer is intentionally not represented as operational. A marketplace payment provider must approve the business model and account, and payout/chargeback responsibility must be agreed before live payment activation.

No Supabase service or dependency is used.
