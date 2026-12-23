# QuickBox launch checklist

This checklist is deliberately split between code readiness and account-owner actions. Do not switch Mollie to live mode until every required test is green.

## 1. Business and Mollie eligibility

- [ ] QuickBox operating company is registered in a Mollie-supported country (EEA, Switzerland or UK) and has an eligible bank account.
- [ ] Mollie has approved the QuickBox business and website.
- [ ] QuickBox has a Mollie partner account and a registered Connect OAuth application.
- [ ] Mollie has approved QuickBox for Connect for Marketplaces.
- [ ] Mollie has enabled delayed split payments and gross settlement for the marketplace.
- [ ] QuickBox's Mollie organization ID is recorded.
- [ ] Mollie confirms the legal forms that courier organizations may use. Marketplace onboarding is for legal entities; do not assume a private individual or unincorporated sole proprietorship can be connected.
- [ ] A test API key and OAuth app credentials are available.

## 2. Firebase project

- [ ] Create/select the production Firebase project.
- [ ] Enable Email/Password Authentication.
- [ ] Create Firestore in `europe-west1`.
- [ ] Enable Firebase Storage and Cloud Messaging.
- [ ] Upgrade to Blaze and configure budget alerts.
- [ ] Register the Firebase Web App and add its six public configuration values to Vercel.
- [ ] Generate a 32-byte PIN encryption key: `openssl rand -base64 32`.
- [ ] Set Firebase Functions secrets: `MOLLIE_API_KEY`, `MOLLIE_PROFILE_ID`, `MOLLIE_CLIENT_ID`, `MOLLIE_CLIENT_SECRET`, `MOLLIE_REDIRECT_URI`, `MOLLIE_ORGANIZATION_ID`, and `QUICKBOX_PIN_ENCRYPTION_KEY`.
- [ ] Set `QUICKBOX_APP_URL` in `functions/.env.<project-id>` to the stable, verified HTTPS QuickBox domain.
- [ ] Register that exact `MOLLIE_REDIRECT_URI` in the Mollie OAuth app.
- [ ] Bootstrap the first administrator using the trusted Admin SDK script.

## 3. Deploy

- [ ] Deploy Firestore rules and indexes, Storage rules, and Cloud Functions:
  `firebase deploy --only functions,firestore:rules,firestore:indexes,storage`.
- [ ] Add the public Firebase web configuration and VAPID key to the correct Vercel project.
- [ ] Deploy the Next.js app to a stable HTTPS domain.
- [ ] Confirm the Mollie webhook URL is publicly reachable:
  `https://europe-west1-<project-id>.cloudfunctions.net/mollieWebhook`.
- [ ] Confirm the Mollie OAuth callback is publicly reachable and exactly matches the registered redirect URI.
- [ ] Verify the admin account can access `/admin`.

## 4. Test-mode acceptance tests

- [ ] Create a delivery and confirm it remains undispatched until Mollie reports `paid`.
- [ ] Complete a Mollie test checkout and verify the webhook fetches the payment and validates amount, currency, customer and delivery metadata.
- [ ] Replay the webhook and confirm no duplicate ledger entries or dispatch offers.
- [ ] Test failed, cancelled and expired payments; verify no courier offer is created.
- [ ] Verify only approved couriers with Mollie settlement capability `enabled` receive offers.
- [ ] Verify one courier can accept a delivery and concurrent accept attempts cannot double-assign it.
- [ ] Verify collection and delivery PINs and both photo uploads.
- [ ] Verify customer location updates while a courier is assigned.
- [ ] Complete a delivery and verify both delayed routes: courier share and QuickBox commission.
- [ ] Retry a webhook and payout event; verify no duplicate payment, routes, wallet changes or ledger entries.
- [ ] Test customer cancellation and full refund before courier assignment.
- [ ] Test admin full refund before assignment; verify partial or post-delivery refunds are blocked for manual review.
- [ ] Verify support tickets and signed proof-photo review in the admin workspace.
- [ ] Verify a courier with pending/disabled Mollie settlements cannot go online or accept jobs, then refresh status after completing Mollie's requirements.
- [ ] Test on desktop and mobile, including location permissions and push notifications.

## 5. Legal, operational and go-live

- [ ] Publish terms of service, privacy notice, refund/cancellation policy and courier agreement.
- [ ] Confirm courier classification, insurance, tax, consumer protection and privacy/retention obligations for the launch country.
- [ ] Define who handles chargebacks and customer disputes. Under Mollie Connect Marketplaces, QuickBox owns the payment and has first-line chargeback responsibility.
- [ ] Set up monitoring and alerts for failed webhooks, failed routes, stuck payouts, scheduled-function failures and Firebase quota/billing.
- [ ] Review Mollie fees and the effect of gross settlement on QuickBox cash flow.
- [ ] Obtain explicit Mollie approval for live marketplace processing.
- [ ] Replace test API key with live key only after test-mode acceptance tests pass.
- [ ] Run one controlled low-value live transaction, route and refund test before broad launch.

## Important financial distinction

A successful delayed route credits the courier's connected Mollie balance. It is not an instant bank withdrawal. Mollie controls the subsequent bank settlement schedule. QuickBox's 20% commission is gross commission; Mollie processing fees and any monthly gross-settlement invoice reduce QuickBox's net proceeds.
