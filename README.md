# QuickBox

**Deliveries that move with people.**

QuickBox is a peer-to-peer local delivery marketplace. Customers pay for a delivery through Mollie's hosted checkout; approved, connected couriers receive nearby offers, accept jobs, verify collection and delivery with one-time PINs and photo evidence, and share live GPS while a job is active.

## Implemented application capabilities

- Responsive customer and courier workspaces with Firebase email/password authentication.
- Server-owned delivery creation, courier assignment, cancellation and handover state transitions.
- Server-calculated EUR delivery amount split: 80% courier earnings and 20% QuickBox commission.
- Mollie hosted checkout creation, payment-status retrieval and a webhook that independently fetches the payment from Mollie before marking it paid.
- Delivery dispatch starts only after the Mollie payment is confirmed.
- Courier Mollie Connect OAuth flow; the connected Mollie organization ID is stored against the courier profile.
- Delayed Mollie marketplace routing after delivery completion: courier earnings are routed to the connected courier organization and QuickBox commission is explicitly routed to QuickBox's own organization.
- One-time collection and delivery PINs, encrypted at rest with AES-256-GCM and hashed for verification. PINs are released only to the customer after payment.
- Photo evidence required for both handovers and reviewable through time-limited admin links.
- Nearby dispatch to approved, available, Mollie-connected couriers within 8 km, with push notifications and two-minute offer expiry/retry.
- Customer-facing courier location updates mirrored onto the active delivery.
- Customer cancellation automatically requests a full Mollie refund for an unassigned paid delivery.
- Admin support-ticket handling, delivery monitoring, photo review, and pre-delivery refunds.
- Server-managed wallet and ledger records.

## Mollie marketplace model and eligibility

QuickBox uses **Mollie Connect for Marketplaces**, not the Platforms model. QuickBox owns the shopper payment and therefore has first-line responsibility for refunds, disputes and chargebacks. Funds are held in Mollie's marketplace holding balance and are routed after the delivery is completed. Delayed routing requires Mollie to enable split payments and gross settlement for the marketplace account.

Mollie's Marketplace onboarding accepts legal entities only; private individuals cannot be connected sellers. Couriers therefore need a registered legal entity accepted by Mollie and must pass Mollie's KYB checks before they can accept paid work. Do not assume an unincorporated sole proprietorship qualifies: confirm the exact legal form with Mollie before recruiting couriers. The courier onboarding UI and backend enforce this gate. A successful OAuth connection alone does not guarantee the seller's settlement capability is enabled; Mollie verification remains authoritative.

Mollie is available to registered businesses based in the EEA, Switzerland or the UK, and requires an eligible bank account. QuickBox's operating company must be established in a supported market and approved by Mollie. A business based only in Nigeria is not eligible for a Mollie account.

See [docs/LAUNCH_CHECKLIST.md](docs/LAUNCH_CHECKLIST.md) for the deployment, payment and test-mode acceptance checklist.

## Firebase setup

1. Create a Firebase project and enable Email/Password Authentication.
2. Create Cloud Firestore and Firebase Storage.
3. Register a Firebase Web App and configure the six public Firebase variables in Vercel from `.env.example`.
4. Enable Firebase Cloud Messaging and create a Web Push VAPID key if browser push notifications are required.
5. Install Firebase CLI, authenticate as a project owner, and select the project with `firebase use --add`.
6. Upgrade the Firebase project to Blaze and set budget alerts. Cloud Functions, Cloud Scheduler and production storage require billing.
7. Generate the PIN encryption key: `openssl rand -base64 32`.
8. Set the server-side Firebase Functions secrets (never put these in Vercel or NEXT_PUBLIC variables):
   - `MOLLIE_API_KEY` (start with a Mollie test key)
   - `MOLLIE_PROFILE_ID` (the QuickBox profile that owns marketplace payments)
   - `MOLLIE_CLIENT_ID`
   - `MOLLIE_CLIENT_SECRET`
   - `MOLLIE_REDIRECT_URI` (exact deployed `mollieConnectCallback` function URL, also registered in the Mollie OAuth app)
   - `MOLLIE_ORGANIZATION_ID` (QuickBox marketplace organization ID)
   - `QUICKBOX_PIN_ENCRYPTION_KEY` (base64-encoded 32-byte key)
9. Set `QUICKBOX_APP_URL` in `functions/.env.<project-id>` to the verified QuickBox web origin.
10. In Mollie, register the Connect OAuth app, obtain partner access, request **delayed split payments and gross settlement**, and ensure the marketplace account is approved. Configure the callback URL and enable the marketplace routing features.
11. Deploy: `firebase deploy --only functions,firestore:rules,firestore:indexes,storage`.
12. Configure Vercel's public Firebase environment variables and redeploy.
13. Bootstrap the first administrator from a trusted environment with Google Application Default Credentials:
    `cd functions && QUICKBOX_ADMIN_UID="AUTH_USER_UID" npm run set-admin`.

Set each secret using `firebase functions:secrets:set SECRET_NAME`. Do not commit secret values, service-account JSON files, or payment credentials.

## Payment lifecycle

1. Customer creates a delivery. It remains `awaiting_payment` and is not dispatched.
2. The customer is redirected to Mollie's hosted checkout.
3. Mollie calls the webhook. QuickBox retrieves the payment directly from Mollie and verifies its status and delivery metadata.
4. Only a confirmed `paid` payment changes the delivery to `searching` and triggers courier dispatch.
5. The courier accepts, collects and delivers, providing the matching customer PIN and photo at each handover.
6. Once delivery is marked complete, a Cloud Function creates two delayed routes: the courier's 80% share to the connected courier organization, and QuickBox's 20% commission to QuickBox's own organization.
7. Mollie controls the subsequent settlement from each Mollie balance to its verified bank account. QuickBox does not claim that a routed amount is an instant bank withdrawal.

Refunds after funds have been routed or after delivery completion are deliberately blocked from the automated refund button and require manual review. This avoids refunding money without reversing the corresponding marketplace route.

## Security boundaries

- Browser clients cannot create, assign, cancel or complete delivery documents directly.
- Payment state is verified by fetching the payment from Mollie; a browser redirect is never treated as proof of payment.
- The browser never receives Mollie API credentials.
- PIN plaintext is encrypted at rest; the server stores a separate hash for comparison.
- Firestore wallet, ledger, support, refund and routing records are server-managed.
- Courier marketplace payout eligibility requires an organization ID returned by Mollie Connect; the client cannot set it.
- Administrator access uses Firebase custom claims.

## Remaining launch gates

The code integration is not equivalent to a live, approved payment service. Before accepting real money:
- Mollie must approve QuickBox as a marketplace, enable delayed split payments and gross settlement, and verify the QuickBox business and bank account.
- Each courier receiving routed earnings must complete eligible registered-business onboarding and Mollie KYB.
- Firebase project secrets, rules, indexes, Storage and Functions must be deployed.
- The test-mode end-to-end path must pass, including successful/failed checkout, duplicate webhooks, cancellations, photo handovers, refund and delayed routing.
- Production monitoring, abuse/rate limits, privacy and retention policy, consumer terms, courier contracts, insurance, tax and country-specific legal review must be completed.

The application intentionally starts with Mollie test credentials. Do not replace them with live credentials until the marketplace account and routing capabilities have been approved.

No Supabase service or dependency is used.

