# Orbit model gateway

The canonical gateway lives in [yanzaaa/orbit-gateway](https://github.com/yanzaaa/orbit-gateway); `gateway/` in this repository is kept in sync with it.

## Overview

`gateway/` is a separate Node.js 24+ prototype, not part of the installer. It accepts access tokens signed by a configured identity provider, verifies their issuer and audience against its JWKS, and forwards explicitly allowed models to fixed OpenAI-compatible upstreams using server-only keys. It has persistent per-subject and global daily request limits, an output-token cap, a request-size limit, and a concurrency limit. It listens on loopback unless `ORBIT_HOST` is `0.0.0.0` or `::` (as in the Docker image). `GET /healthz` is an unauthenticated liveness check. `npm ci --prefix gateway` installs its dependencies; `npm test --prefix gateway` runs local mock tests.

To run it locally, set `ORBIT_ISSUER`, `ORBIT_AUDIENCE`, `ORBIT_JWKS_URL`, `ORBIT_UPSTREAM_URL` (base ending in `/v1`), `ORBIT_UPSTREAM_KEY`, `ORBIT_MODEL`, `ORBIT_DB_PATH`, `ORBIT_USER_DAILY_LIMIT`, `ORBIT_GLOBAL_DAILY_LIMIT`, `ORBIT_MAX_OUTPUT_TOKENS`, and `ORBIT_CONCURRENCY` in the server's environment, then run `npm start --prefix gateway`. `ORBIT_PORT` is optional and defaults to 8787. `ORBIT_PAID_DAILY_LIMIT` optionally sets the paid daily request limit and otherwise defaults to the free limit. `ORBIT_GLOBAL_DAILY_LIMIT` caps free-tier traffic only, so paying users are never locked out by free sign-ups. `ORBIT_USER_CONCURRENCY` (default 2) limits how many requests one account can have open at once. Requests whose client disconnects before a reply are still counted, because the provider has already been billed; only gateway or provider failures are refunded. The gateway also serves a public home and pricing page and legal pages (`/legal/terms`, `/legal/privacy`, `/legal/refunds`, `/legal/acceptable-use`), configured with `ORBIT_OPERATOR_NAME`, `ORBIT_SUPPORT_EMAIL`, `ORBIT_LEGAL_JURISDICTION`, and `ORBIT_DOWNLOAD_URL`; see `gateway/.env.example`. Use access tokens intended for this gateway's configured audience, not arbitrary login ID tokens. Do not put keys in source, the desktop installer, or chat.

For Supabase Auth, `ORBIT_SUPABASE_URL` may be set to the HTTPS project origin instead of the three explicit issuer/audience/JWKS variables. The gateway derives the Auth issuer and JWKS URL and requires the `authenticated` audience and role; anonymous-user tokens are rejected. The project must use asymmetric signing keys exposed in JWKS, and email verification and signup abuse controls must be configured separately. Supabase project tokens are scoped to that project, not uniquely to this gateway; review project-wide authorization before sharing the issuer.

For multiple upstreams, set `ORBIT_MODELS_JSON` instead of `ORBIT_UPSTREAM_URL`, `ORBIT_UPSTREAM_KEY`, and `ORBIT_MODEL`. Its JSON array contains public gateway IDs, upstream model IDs, fixed base URLs and names of environment variables holding the keys. For example, after checking account access, pricing, and regional availability:

```json
[
  {"id":"ergo","model":"us.amazon.ergo-1.0","url":"https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1","keyEnv":"ORBIT_BEDROCK_API_KEY"},
  {"id":"free-router","model":"openrouter/free","url":"https://openrouter.ai/api/v1","keyEnv":"ORBIT_OPENROUTER_KEY"}
]
```

Set `ORBIT_BEDROCK_API_KEY` and `ORBIT_OPENROUTER_KEY` only in the server environment, never in the JSON, app, or source. `paidOnly: true` restricts a model to accounts with an active paid entitlement.

To use IAM access keys instead of a Bedrock API key, replace `"keyEnv":"..."` with `"auth":"aws-sigv4"` on a Bedrock model, and set `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (optionally `AWS_SESSION_TOKEN`) on the server. The gateway signs each request with SigV4 for service `bedrock`; the region comes from the `bedrock-runtime.<region>` URL or an optional `"region"` field. Use a dedicated IAM user allowed only `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream`. Both methods bill the same AWS account, so an account-level Bedrock restriction blocks both. On EC2, prefer an instance role: set `ORBIT_AWS_CREDENTIALS=instance` instead of access keys and the gateway loads and refreshes temporary role credentials from IMDSv2 (set the instance's metadata hop limit to 2 so the Docker container can reach it). `deploy/ec2-user-data.sh` in the gateway deploy repo provisions this setup with Caddy HTTPS.

Model availability, licenses, privacy policies, free quotas and prices depend on each provider. Ergo's [Bedrock model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html) specifies cross-region inference profiles and paid inference; credits may or may not apply. This integration is tested with mock endpoints, not real provider accounts. Only standard chat fields and function tools are forwarded; provider-specific extensions and server-side tools are rejected.

NVIDIA's [hosted NIM API](https://docs.api.nvidia.com/nim/reference/llm-apis) also uses `https://integrate.api.nvidia.com/v1`; add a separate allowlisted model entry and server-side key after checking which models and service your NVIDIA credits cover. Credits, model terms, and production access vary by account and are not verified by Orbit.

For an optional local spending safeguard, set `ORBIT_USER_DAILY_BUDGET_MICROUSD` and `ORBIT_GLOBAL_DAILY_BUDGET_MICROUSD` to positive integer amounts in millionths of a US dollar; `ORBIT_PAID_DAILY_BUDGET_MICROUSD` optionally overrides the user budget for paid accounts. With `ORBIT_MODELS_JSON`, add a positive integer `reservationMicrousd` to **every** model; for the single-model configuration set `ORBIT_MODEL_RESERVATION_MICROUSD`. The gateway atomically reserves that full amount before each forwarded request, including requests that later fail, and rejects requests exceeding the per-account or global UTC-day reservation budget. Reservations are not refunded or reconciled against actual bills. When enabled, only text messages and function calls are accepted; multimodal content is rejected. Existing usage before enabling reservations is not backfilled.

Set each reservation conservatively using the provider's current maximum charge for the entire allowed request, including up to 256 KiB of input JSON, maximum output tokens, hidden overhead and any applicable fees. Verify the provider's pricing and response limits yourself. **This is not a guaranteed monetary cap**: operator estimates, provider behavior and prices can be wrong or change, and other use of the provider account is not included. Set provider-side hard limits where available and independent billing alerts.

The prototype has an operator-managed, expiring paid entitlement stored in the gateway database, not in client-supplied token claims. Upgrading or downgrading does not reset daily usage; both tiers share the global limit. Authenticated `GET /v1/account` reports the current tier and UTC-day request usage, not the global remaining capacity. For a local experiment only, an operator with access to the database can run `node gateway/entitlement-admin.mjs grant` with `ORBIT_DB_PATH` and `ORBIT_ISSUER` set, and provide JSON on standard input containing the identity provider's exact `subject` and a future `expiresAt` Unix timestamp in seconds. Use `revoke` with a `subject` to remove it. A manual grant does not charge a customer or verify a payment. Restrict database and operator access; this is not a public administration API.

Optional **Stripe billing** is enabled when `ORBIT_STRIPE_SECRET_KEY` (`sk_test_` while testing, `sk_live_` to charge real cards), `ORBIT_STRIPE_WEBHOOK_SECRET`, `ORBIT_BILLING_RETURN_URL`, and `ORBIT_PLANS_JSON` are set. `ORBIT_PLANS_JSON` lists monthly plans (`"mode":"subscription"` with a `dailyLimit`) and one-time credit packs (`"mode":"payment"` with `credits`; one credit per request beyond the daily allowance, credits do not expire). Prices come from the Stripe price IDs. Public `GET /v1/plans` returns the catalog the app shows under **Settings → Orbit account**. Authenticated `POST /v1/billing/checkout` (with a plan id) and `/v1/billing/portal` return Stripe-hosted URLs; enable the Stripe customer portal so subscribers can cancel or change cards. `POST /v1/billing/webhook` verifies Stripe's signature and then retrieves the current subscription or checkout before updating an entitlement. Subscribe the webhook to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, and `invoice.payment_failed`. Authenticated `POST /v1/billing/reconcile` refreshes known subscriptions and saved checkouts. Refunds are not automated: issue them in Stripe and adjust credits with `entitlement-admin.mjs`. The legacy single-plan variables (`ORBIT_STRIPE_TEST_SECRET`, `ORBIT_STRIPE_PRICE_ID`) still work.

## Managed service: users only sign up or sign in

To ship Orbit so end users never see API keys, deploy the gateway and bundle its public settings:

1. Deploy `gateway/` with HTTPS and a persistent disk. `gateway/Dockerfile` builds the image and `render.yaml` is a Render Blueprint (health check `/healthz`, disk at `/data`). Set the variables from `gateway/.env.example` as server secrets.
2. From the desktop app directory, run `Copy-Item .\orbit-service.example.json .\orbit-service.json` once, then `notepad .\orbit-service.json`. Replace the three quoted example values:

   | Field | Value |
   | --- | --- |
   | `supabaseUrl` | Your Supabase project URL, e.g. `https://project-ref.supabase.co` (no `/auth/v1`). |
   | `publishableKey` | The `sb_publishable_...` key from the Supabase project's API Keys page. |
   | `gatewayUrl` | Your deployed HTTPS gateway URL with `/v1` appended. |

   This file is bundled into the installer and must contain only public settings. Store AWS and other provider secrets in the gateway environment, not here.

3. Run `npm run check:service` to check the file locally. Then run `npm run dist` to build the installer. When `orbit-service.json` is bundled, Orbit hides the service fields and opens sign-in on first launch; users enter only email and password.
4. Before distributing, test the installer with a fresh Windows user or VM: create a test account, verify its email, sign in, and send one model request. The local file check does not contact Supabase or the gateway.

## Self-hosting checklist

Running your own public Orbit service is supported, but you are the operator. Before inviting users:

1. **Identity:** use a Supabase project with email verification, account recovery and abuse controls (for example CAPTCHA). Set `captchaSiteKey` in the site config to publish the `/verify` page the desktop app uses when CAPTCHA is on.
2. **Billing (optional):** create Stripe prices, set the webhook secret and test the full checkout, portal and webhook flow in test mode before switching to `sk_live_` keys.
3. **Hosting:** HTTPS, secrets only in the server environment, backups of the SQLite volume, monitoring and a tested recovery process. SQLite suits a single instance.
4. **Models and costs:** use a provider whose terms allow a multi-user service, set conservative reservations and per-user/global daily budgets, and set provider-side limits and billing alerts. Reservations are not a guaranteed monetary cap.
5. **Legal:** the bundled legal pages are templates. Have them reviewed for your jurisdiction and set `ORBIT_OPERATOR_NAME`, `ORBIT_SUPPORT_EMAIL` and `ORBIT_LEGAL_JURISDICTION`.

Request limits and budgets are safeguards, not guarantees: monitor provider bills independently.
