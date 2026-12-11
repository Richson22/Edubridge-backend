# EduBridge Backend

Node.js API foundation for the EduBridge React app, using Express and MongoDB through Mongoose.

## Requirements

- Node.js 20 or newer
- MongoDB running locally, or a MongoDB connection URI

## Run locally

1. Install the backend dependencies:

   ```sh
   npm install
   ```

2. Copy `.env.example` to `.env`, set `MONGODB_URI`, generate a long random `JWT_SECRET`, and add your Paystack secret key. Keep `.env` private and never commit it.
3. Start MongoDB.
4. Start the API:

   ```sh
   npm run dev
   ```

The API listens on port `4000` by default. `GET /api/health` returns the API and MongoDB readiness status. `CLIENT_ORIGINS` must include the local Vite origins and the production frontend origin. The frontend proxies API requests through its own origin so browser session cookies work on mobile and desktop.

## Email and password recovery

Transactional email is sent through Resend. Set `RESEND_API_KEY` and `RESEND_FROM_EMAIL` in the backend `.env`; the sender address must belong to a domain verified in Resend. Keep the API key private. Password reset requests stay unavailable until both settings are configured.

Reset links are one-time use and expire after one hour. The reset page uses the first origin in `CLIENT_ORIGINS`.

Generate a signing secret with Node.js:

```sh
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

## Paystack payments

The backend uses Paystack's server-side transaction initialization and verification. Set `PAYSTACK_MODE=live` with a live secret key (`sk_live_...`) for production, or set `PAYSTACK_MODE=test` with a test secret key (`sk_test_...`) for test transactions. The key must remain in the backend `.env`; never put it in frontend variables or source control. Payments remain unavailable until `PAYSTACK_SECRET_KEY` is configured.

Set the Paystack webhook URL to `https://<your-api-domain>/api/payments/webhook`. The frontend origin must also be listed in `CLIENT_ORIGINS` so the backend can create the payment callback URL.

Wallet top-ups add a 2% fee to the Paystack charge while crediting only the amount requested. Service purchases do not add a processing fee. Services are unavailable until an admin sets a price and enables them in the Admin dashboard.

## Admin access

Register the account normally, then promote that registered email from the backend folder:

```sh
npm run admin:promote -- admin@example.com
```

## Authentication

- `POST /api/auth/register` accepts `{ "name", "email", "password" }`.
- `POST /api/auth/login` accepts `{ "email", "password", "rememberMe" }`.
- `POST /api/auth/forgot-password` sends a one-time reset link when the email belongs to an active account.
- `POST /api/auth/reset-password` accepts `{ "token", "password" }` to set a new password.
- `POST /api/auth/logout` clears the session cookie.
- `GET /api/auth/me` returns the current signed-in user.

Sessions use signed JWTs in HttpOnly, SameSite=Lax cookies. Each browser tab sends a random tab ID, so logging in or out in one tab does not replace another tab's session. Passwords are hashed before storage. Public registration always creates a student account; do not accept a role from the client. Admin roles must be granted through a trusted administrative process.

## API features

- Student registration, login, and cookie-based sessions.
- Persisted student-to-admin support conversations with unread tracking and delivery/read receipts in both directions.
- Students can edit or cancel in-progress service requests; cancellation credits the paid amount to their EduBridge Wallet atomically.
- Student dashboard totals show confirmed wallet top-ups and service payments, including Paystack purchases and excluding refunded payments.
- MongoDB-backed wallets, service requests, payments, and transaction complaints.
- Paystack checkout and server-side verification for wallet funding and service purchases.
- Admin endpoints for student status, service prices, order processing, completion remarks visible to students, and completed document uploads.
