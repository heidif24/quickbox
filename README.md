# QuickBox

**Deliveries that move with people.**

QuickBox is a local peer-to-peer delivery marketplace. Customers create a request with a pickup address and location point. Approved couriers can receive nearby offers, accept one, confirm collection and delivery, and later receive earnings through a verified marketplace payment provider.

## Implemented in this build

- Responsive customer and courier workspaces
- Firebase Authentication with email/password registration and sign-in
- Cloud Firestore user and courier profiles
- Live customer delivery tracking
- Courier approval gate and online/offline state
- Browser geolocation for courier position and customer pickup point
- Cloud Function dispatch to the nearest approved, online couriers within 8 km (up to eight offers)
- Firestore offer stream and delivery status transitions
- Firestore security rules and composite indexes

## Firebase setup

1. Create a Firebase project.
2. Enable Authentication → Email/Password.
3. Create a Cloud Firestore database.
4. Register a Firebase Web App and copy the values from .env.example into .env.local (or deployment environment variables).
5. Install the Firebase CLI and select the project with firebase use --add.
6. Deploy Firestore rules and indexes: firebase deploy --only firestore:rules,firestore:indexes
7. Deploy Cloud Functions: cd functions, npm install, npm run build, then firebase deploy --only functions.

Cloud Functions deployment requires a Firebase project on the Blaze billing plan. Set budget alerts before enabling production traffic.

## Security and trust boundaries

- Users can create only their own account and customer delivery records.
- Courier profiles are created unavailable and unapproved. An administrator must approve them; a courier cannot approve themselves.
- Only approved couriers can change availability or accept deliveries.
- Nearby dispatch runs in trusted Cloud Functions and uses pickup and courier GeoPoints.
- Wallets and ledger entries are server-managed and not writable by clients.
- Never commit .env.local, Firebase Admin service-account credentials, private keys or payment-provider secrets.

## Not yet production-complete

- FCM push notifications and offer expiry enforcement
- Map address autocomplete, route estimates and drop-off geocoding
- Pickup/dropoff PIN verification and photo proof
- Marketplace checkout, refunds, courier wallet ledger and bank payouts
- Admin console, identity/right-to-work checks, insurance and country-specific legal review
- Automated security-rule tests and a production deployment

No Supabase dependency or service is used. The current main branch is not changed; work remains on rebuild/quickbox-v2 until review.


## Administrator setup

The administrator workspace is available at `/admin`. It requires a Firebase Authentication custom claim named `admin`; a profile field alone never grants administrative access.

To bootstrap the first administrator from a trusted machine with Google Application Default Credentials configured:

```bash
cd functions
npm install
QUICKBOX_ADMIN_UID="FIREBASE_AUTH_USER_UID" npm run set-admin
```

Then sign out and sign in again. The administrator can review courier applications at `/admin`. The approval action is a callable Cloud Function and verifies the administrator custom claim on the server.
