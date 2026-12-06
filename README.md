# Orbit

Orbit is an unofficial Windows Electron app that bundles the OpenCode CLI and starts its local server on `127.0.0.1`. Its first-party chat window uses the local OpenCode API; the upstream OpenCode web UI remains available as an advanced window for provider setup and other built-in features. Configuration, provider credentials, and session data are separate from any other OpenCode installation.

This is not an official OpenCode product. It does not include API credentials, conversation data, or model weights. On first launch, Orbit opens in a private, app-managed workspace. On Windows, use the menu button at the upper left to choose a different project folder; OpenCode can read and write files in any folder you select. The window starts maximized and can be restored using the standard window controls. Connect a model from the provider settings, and import supported Claude/Codex text exports when desired.

## Standalone runtime

The installer bundles OpenCode CLI 1.19.6 and does not depend on the creator's workspace, Node.js installation, or local OpenCode configuration. The app creates its own configuration, cache, session database, and credential store under its Electron user-data directory. Your selected project files remain in the folder you choose.

There is no shared API key in the app or installer. Use Orbit's **Settings** tab to add supported provider API keys or Amazon Bedrock AWS credentials. Standard provider keys use OpenCode's app-local `auth.json`; it must be readable while OpenCode runs, and Orbit encrypts it with Windows credential protection (DPAPI) on shutdown and restores it at launch. Bedrock credentials are DPAPI-encrypted at rest and passed only to Orbit's OpenCode process. Credentials are available to your Windows account while the app is running. If the app is force-terminated, a readable provider `auth.json` may remain until the next successful launch and shutdown. OAuth sign-in, MCP servers, skills, and plugins remain available through the OpenCode manager. The source is MIT-licensed and free to use; hosted model/API calls may cost money or be limited by a provider's free tier. Local models can avoid per-request hosted-model charges, but require compatible hardware, downloads, and electricity.

For Bedrock, select a region and save either a Bedrock long-term API key, a named AWS profile, or an access key pair (and session token when required). OpenCode gives the Bedrock API key precedence over a profile or access keys; remove it in Settings before switching methods. Profiles must already exist on this PC and temporary or SSO credentials must be refreshed separately. A saved configuration is not a connection test: the AWS account must permit the chosen model and region, including any required inference profile, model access and billing. Do not send credentials in chat.

After saving and restarting, open Settings and check whether it reports a saved Bedrock API key. Return to Chat, refresh the model list, select an Amazon Bedrock model available to your account and send a short test message. An actual model response verifies that model's access; a saved key or a catalog listing alone does not. Inference may use credits or incur charges. If it fails, check the key type, AWS region, model access and any required inference profile in the AWS console.

If Bedrock returns `ValidationException: Operation not allowed`, AWS identifies an account security restriction as a possible cause and recommends [contacting AWS Support](https://repost.aws/knowledge-center/bedrock-invokemodel-api-error). Applied model quotas of zero when the AWS defaults are nonzero can be another indicator of an account-level restriction. Ask support to check Bedrock runtime access for the affected account and region; don't share API keys.

For an OpenAI-compatible OpenLLM service, use **Settings → Open LLM / compatible provider**, enter its trusted API base URL and exact model IDs, then save its API key. BentoML OpenLLM's default local URL is `http://localhost:3000/v1`; start its server separately. For local servers with no authentication, leave the key blank and Orbit uses a placeholder; remote endpoints require a key. The URL determines where your prompts and key are sent. If existing OpenCode configuration uses `opencode.jsonc` or the newer `providers` format, use the advanced OpenCode manager instead.

For personal use, FreeLLMAPI's router can also be connected there: start it locally, add a provider's key in its dashboard, then enter its unified key, `http://localhost:3001/v1`, and the model IDs it exposes. Free provider quotas and terms vary. FreeLLMAPI describes its router as single-user and not for public exposure; do not treat it as a multi-user hosted service.

To connect GitHub, use **Settings → GitHub (read-only)**, create a fine-grained personal access token with only the repository access you need, and save it in Orbit. Orbit encrypts the token locally and sends it to GitHub through a local broker rather than passing the token to OpenCode. OpenCode and its tools can still use the broker to access the repositories allowed by the token. A saved token does not verify connectivity. Existing nonstandard MCP configuration may need the OpenCode manager instead.

For Windows browser and desktop use, open **Settings → MCP servers, browser, and desktop**, choose **Enable browser and desktop control**, read the warning, and allow Orbit to restart. The bundled tools can open HTTP(S) pages in your default browser, list and target visible windows, inspect a window, capture the screen, and use the mouse and keyboard. Where an app supports Windows accessibility, they can also set named, visible non-password text fields or activate named buttons and links without relying on screen coordinates. For a single left click on a supported control, Orbit captures its identity before approval and can activate that same control if another window covers it afterward; the approval describes this fallback. The model can also request accessibility activation directly. Accessibility activation is not a physical click and does not replace right-clicks, double-clicks, dragging or unsupported controls. If an inspection is truncated, the model can filter by part of an accessible name to find controls on longer pages. These actions replace the field value or activate the control, respectively, and use the selected approval level. They operate your real desktop and browser, including signed-in accounts; they are not a sandbox. Screen captures, window titles, and window content can be sent to the model provider. A vision-capable model may be needed for screen-based interaction; window accessibility information is limited and may not expose every app or page. Windows may refuse a focus change; if that happens, click the target window yourself and retry. Overlapping windows can also prevent coordinate-based actions.

The **Computer control level** selector applies to these bundled tools: **Ask before every action** is the default; **Allow screen reading; ask before actions** automatically shares requested screen and window content; **Allow all actions automatically** also lets the model interact without further prompts. Selecting either broader level requires confirmation, and the level persists across restarts until changed. **Disable control** stops the broker and resets the level to ask. Already approved actions may finish. Other OpenCode tools and independently installed MCP servers have their own permissions. Phone-access users can invoke the same tools, so automatic control also gives them that access. Windows may block input to elevated apps, the secure desktop, or locked sessions; control is not guaranteed for every app.

For visible physical actions, optionally enable **Animate cursor movement and typing** in the same settings. It is off by default and persists across restarts. Orbit stops if it detects the cursor moving during animated movement or dragging, or the target changing before a physical click. Accessibility activation and field replacement do not simulate mouse movement or typing. Cursor paths that cross gaps between displays may be blocked.

**Settings → Orbit account (experimental)** can create an email/password account or sign in to a configured Supabase project and Orbit gateway. The operator must supply the project URL, its publishable key, and the gateway's `/v1` URL; do not enter a Supabase secret key. Email confirmation may be required. On sign-in Orbit retrieves the available models, encrypts the session locally, and restarts. It refreshes the session when needed and sends it through a local broker to the configured gateway. Disconnect removes the local session but does not revoke other sessions. **Check usage** shows the tier and requests used today. **Sync test subscription** can recover a missed test webhook for a known subscription or saved checkout; use **Refresh account models** after a tier change. The checkout and subscription buttons are for Stripe test mode only. This feature and gateway are mock-tested only and no public Orbit service has been deployed.

## What it uses

- The bundled OpenCode CLI and the project folder you select.
- OpenCode's built-in provider setup and local session history, isolated from other OpenCode installations. Add API keys and Amazon Bedrock credentials in Orbit's **Settings** tab; use the OpenCode manager for OAuth sign-in and subscription-based accounts. This is not an Orbit cloud account or cross-device cloud sync.
- Opt-in bundled Windows browser and desktop controls, plus optional MCP servers and plugins configured through the OpenCode manager. Computer control is disabled by default.

The app's OpenCode server binds only to loopback and uses a fresh per-run password. The app collects no telemetry. Any MCP telemetry is controlled by that separately installed integration and its maintainer's policy.

Phone access is temporarily unavailable: the previous HTTP connection exposed its per-run password on ordinary networks. Do not expose or forward the loopback server. A secure, verified transport is required before phone access can return.

## Capabilities and limits

- **Code creation and editing:** available through the first-party chat; results and tool access depend on the selected model and integrations.
- **Files and images:** chat supports text, PDFs, and supported image attachments; format limits and image understanding depend on the selected model and provider. A connected text model can produce a sanitized SVG illustration; raster image generation is not included.
- **Documents and slides:** ask for the format you need in chat. Assistant responses can be saved as Markdown, printed/saved to PDF, or exported as a self-contained HTML slide deck. Content quality and format still depend on the selected model.
- **Audio:** record from the microphone or attach supported audio files. Recording is opt-in, previews locally, and is sent only after you press Send. Whether a model can understand or transcribe audio depends on that model/provider. Orbit can read assistant text aloud using the Windows system speech voices; generated audio files are not provided.
- **Video:** attach and preview supported MP4, WebM, and MOV clips locally. Video understanding depends on the selected model/provider and may not be supported. Video generation is not wired into this release.
- **Web browsing:** the opt-in computer tools operate the default Windows browser through desktop input and accessibility, rather than a separate browser automation profile.
- **Desktop control:** opt-in Windows mouse, keyboard, screen capture, and active-window inspection. These operate as your signed-in Windows user and are not a sandbox.
- **Chat history import:** on desktop, use **Import Claude conversations ZIP** for an export containing `conversations.json` (up to 100 MB compressed and 128 MB uncompressed), or import Claude/Codex/OpenAI JSON/JSONL files up to 5 MB. Up to 10,000 conversations are supported. Imported chats are searchable and sorted by last activity; Claude conversations without readable text remain visible and are labeled. Reimporting a Claude export updates matching chats without duplicating them when their identity can be established. Imported text is saved locally as readable JSON and can be reviewed read-only; continuing creates a new model session and sends its transcript only when you send a message. Attachments, images, and tool activity are not restored. Larger ZIP exports are not yet supported.
- **Claude memory ZIPs:** import Markdown collections in Settings. Documents are encrypted for the current Windows user, stay local, and can be deleted there. Review and explicitly add individual documents to a draft before sending; they are not chat history and are not automatically used.

## Development

Prerequisites: Windows 10/11 and Node.js/npm to run or build from source. No separate OpenCode installation or existing workspace is required.

```powershell
npm ci
npm test
npm start
```

For an interactive Windows mouse and keyboard check, set `ORBIT_DESKTOP_INTERACTIVE_TEST=1` and `ORBIT_DESKTOP_MANUAL_FOCUS=1`, then run `node --test --test-name-pattern="Windows tools interact with a disposable test window" test\computer-control-interactive.test.cjs`. Click the text box in the disposable test window and leave it focused until the test finishes. Set `ORBIT_DESKTOP_ANIMATION_TEST=1` as well to test the animated actions and supplementary Unicode input. This checks automatic control after a real user focus; it does not verify approval-dialog focus handoff.

To test accessible actions in an isolated Google Chrome profile, set `ORBIT_CHROME_INTERACTIVE_TEST=1` and run `node --test test\chrome-control-interactive.test.cjs`. Set `ORBIT_CHROME_PHYSICAL_TEST=1` as well to test animated clicking and typing in that page. Set `ORBIT_CHROME_BINARY` if Chrome is not installed at its standard Program Files location. The test opens a disposable local page; it does not use your Chrome profile.

Create a Windows installer and a portable executable with:

```powershell
npm run dist
```

The output is written to `release/`. The build bundles OpenCode CLI 1.19.6 and Orbit's Windows computer-control helper; it does not bundle model providers, Windows-MCP, or API credentials.

## Experimental model gateway

`gateway/` is a separate Node.js 24+ prototype, not part of the installer. It accepts access tokens signed by a configured identity provider, verifies their issuer and audience against its JWKS, and forwards explicitly allowed models to fixed OpenAI-compatible upstreams using server-only keys. It has persistent per-subject and global daily request limits, an output-token cap, a request-size limit, and a concurrency limit. It listens only on loopback. `npm ci --prefix gateway` installs its dependencies; `npm test --prefix gateway` runs local mock tests.

To run it locally, set `ORBIT_ISSUER`, `ORBIT_AUDIENCE`, `ORBIT_JWKS_URL`, `ORBIT_UPSTREAM_URL` (base ending in `/v1`), `ORBIT_UPSTREAM_KEY`, `ORBIT_MODEL`, `ORBIT_DB_PATH`, `ORBIT_USER_DAILY_LIMIT`, `ORBIT_GLOBAL_DAILY_LIMIT`, `ORBIT_MAX_OUTPUT_TOKENS`, and `ORBIT_CONCURRENCY` in the server's environment, then run `npm start --prefix gateway`. `ORBIT_PORT` is optional and defaults to 8787. `ORBIT_PAID_DAILY_LIMIT` optionally sets the paid daily request limit and otherwise defaults to the free limit. Use access tokens intended for this gateway's configured audience, not arbitrary login ID tokens. Do not put keys in source, the desktop installer, or chat.

For Supabase Auth, `ORBIT_SUPABASE_URL` may be set to the HTTPS project origin instead of the three explicit issuer/audience/JWKS variables. The gateway derives the Auth issuer and JWKS URL and requires the `authenticated` audience and role; anonymous-user tokens are rejected. The project must use asymmetric signing keys exposed in JWKS, and email verification and signup abuse controls must be configured separately. Supabase project tokens are scoped to that project, not uniquely to this gateway; review project-wide authorization before sharing the issuer.

For multiple upstreams, set `ORBIT_MODELS_JSON` instead of `ORBIT_UPSTREAM_URL`, `ORBIT_UPSTREAM_KEY`, and `ORBIT_MODEL`. Its JSON array contains public gateway IDs, upstream model IDs, fixed base URLs and names of environment variables holding the keys. For example, after checking account access, pricing, and regional availability:

```json
[
  {"id":"ergo","model":"us.amazon.ergo-1.0","url":"https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1","keyEnv":"ORBIT_BEDROCK_API_KEY"},
  {"id":"free-router","model":"openrouter/free","url":"https://openrouter.ai/api/v1","keyEnv":"ORBIT_OPENROUTER_KEY"}
]
```

Set `ORBIT_BEDROCK_API_KEY` and `ORBIT_OPENROUTER_KEY` only in the server environment, never in the JSON, app, or source. `paidOnly: true` restricts a model to accounts with an active paid entitlement. Model availability, licenses, privacy policies, free quotas and prices depend on each provider. Ergo's [Bedrock model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html) specifies cross-region inference profiles and paid inference; credits may or may not apply. This integration is tested with mock endpoints, not real provider accounts. Only standard chat fields and function tools are forwarded; provider-specific extensions and server-side tools are rejected.

NVIDIA's [hosted NIM API](https://docs.api.nvidia.com/nim/reference/llm-apis) also uses `https://integrate.api.nvidia.com/v1`; add a separate allowlisted model entry and server-side key after checking which models and service your NVIDIA credits cover. Credits, model terms, and production access vary by account and are not verified by Orbit.

For an optional local spending safeguard, set `ORBIT_USER_DAILY_BUDGET_MICROUSD` and `ORBIT_GLOBAL_DAILY_BUDGET_MICROUSD` to positive integer amounts in millionths of a US dollar; `ORBIT_PAID_DAILY_BUDGET_MICROUSD` optionally overrides the user budget for paid accounts. With `ORBIT_MODELS_JSON`, add a positive integer `reservationMicrousd` to **every** model; for the single-model configuration set `ORBIT_MODEL_RESERVATION_MICROUSD`. The gateway atomically reserves that full amount before each forwarded request, including requests that later fail, and rejects requests exceeding the per-account or global UTC-day reservation budget. Reservations are not refunded or reconciled against actual bills. When enabled, only text messages and function calls are accepted; multimodal content is rejected. Existing usage before enabling reservations is not backfilled.

Set each reservation conservatively using the provider's current maximum charge for the entire allowed request, including up to 256 KiB of input JSON, maximum output tokens, hidden overhead and any applicable fees. Verify the provider's pricing and response limits yourself. **This is not a guaranteed monetary cap**: operator estimates, provider behavior and prices can be wrong or change, and other use of the provider account is not included. Set provider-side hard limits where available and independent billing alerts.

The prototype has an operator-managed, expiring paid entitlement stored in the gateway database, not in client-supplied token claims. Upgrading or downgrading does not reset daily usage; both tiers share the global limit. Authenticated `GET /v1/account` reports the current tier and UTC-day request usage, not the global remaining capacity. For a local experiment only, an operator with access to the database can run `node gateway/entitlement-admin.mjs grant` with `ORBIT_DB_PATH` and `ORBIT_ISSUER` set, and provide JSON on standard input containing the identity provider's exact `subject` and a future `expiresAt` Unix timestamp in seconds. Use `revoke` with a `subject` to remove it. A manual grant does not charge a customer or verify a payment. Restrict database and operator access; this is not a public administration API.

Optional **Stripe test-mode only** integration is enabled when all of `ORBIT_STRIPE_TEST_SECRET`, `ORBIT_STRIPE_WEBHOOK_SECRET`, `ORBIT_STRIPE_PRICE_ID`, and `ORBIT_BILLING_RETURN_URL` are set. The return URL must be a fixed HTTPS URL owned by the operator. Authenticated `POST /v1/billing/checkout` and `/v1/billing/portal` return Stripe-hosted URLs. `POST /v1/billing/webhook` verifies Stripe's signature and then retrieves the current test-mode subscription, mapped to an existing gateway customer, before updating an entitlement. Authenticated `POST /v1/billing/reconcile` refreshes known subscriptions and the saved checkout; it does not discover subscriptions created outside Orbit. For local testing, use the Stripe CLI to forward test events to the loopback webhook and use its signing secret. Subscribe to `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, and `invoice.payment_failed`. No live Stripe keys are accepted, and this single-instance prototype still needs operational reconciliation, abuse protection and independent payment/security review.

### What a public launch still needs

The intended phone and browser experience is a hosted, HTTPS web app with sign-in and synced conversations, so people would not need Tailscale or an always-on personal PC. A website cannot control a visitor's desktop by itself: local desktop control would still require an installed, explicitly authorized desktop agent. Neither the hosted web app nor cross-device sync is implemented yet.

1. **Identity:** configure a Supabase project, email verification, account recovery and abuse controls; complete real-account sign-in and refresh testing and implement full server-side sign-out. One account per person cannot be guaranteed.
2. **Billing:** create a Stripe account and choose prices; validate the test-mode integration with real test accounts, add robust subscription reconciliation and operational controls, and independently review and test billing before enabling live payments. The billing service must update entitlements from verified server-side subscription state; manual grants are not payments.
3. **Hosting:** choose a domain and host, deploy behind HTTPS with secrets stored on the server, durable backups, operational monitoring and alerts, a tested recovery process, request/rate limits and a database suitable for the deployment. The existing loopback/SQLite prototype is not a public deployment.
4. **Models and costs:** choose a model provider that permits the intended multi-user service, set server-side keys, verify conservative reservation amounts against pricing, and configure provider-side hard limits and billing alerts. Reservation estimates and request counts are not a guaranteed monetary cap. FreeLLMAPI describes its router as single-user and not for public exposure.
5. **Desktop tools:** independently review the bundled opt-in Windows computer controls and test installation, updates and failure behavior across supported Windows configurations. They act with the Windows user's permissions and are not a sandbox.
6. **Launch readiness:** complete independent security and privacy review, abuse response, incident handling, service terms and privacy notices, cross-platform or Windows installer signing as appropriate, and end-to-end testing against real identity, billing, hosting and model accounts.

This prototype does **not** implement live billing or a public deployment. Account sign-in and refresh require a configured Supabase project and have not been tested with a real account. Request limits are not a guaranteed monetary spending cap: provider pricing, input tokenization, provider enforcement and external bills must be monitored separately. SQLite is intended for a single local instance; HTTPS, public-facing rate limiting, identity and billing integration, abuse controls, operational monitoring and an independent security review are required before public deployment.

## Privacy and safety

The desktop shell's local password is random per launch and is used only for the OpenCode server connection. Links to non-local websites open in the system browser. Read `SECURITY.md` before configuring system-control tools.

OpenCode allows many tool actions by default, including actions inside the project; Orbit does not enable per-action approval automatically. Review and configure OpenCode permissions before working with tools or enabling an MCP server.

## License

The wrapper source is MIT licensed. OpenCode, Windows-MCP, Electron, and their dependencies retain their own licenses.
