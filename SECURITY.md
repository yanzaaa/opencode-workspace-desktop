# Security

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Instead, either:

- use GitHub's [private vulnerability reporting](https://github.com/yanzaaa/opencode-workspace-desktop/security/advisories/new), or
- email **support@orbitchatbox.com** with "Security" in the subject.

Include steps to reproduce, the affected version and the impact. Never include real API keys or personal data. We aim to acknowledge reports within 3 business days and will credit you in the release notes unless you prefer otherwise.

Supported versions: the latest release and `main`.

## Threat model

Orbit is a local wrapper, not a sandbox or security boundary.

- By default, the OpenCode server listens only on `127.0.0.1` and receives a random password for each run.
- Phone access is temporarily disabled because its previous HTTP transport could expose the per-run password. The OpenCode server binds to loopback even if an old phone-access argument is supplied; do not forward or expose it. Secure transport and verification are required before re-enabling phone access.
- The renderer has context isolation enabled, no Node integration, and a narrow allowlisted preload bridge.
- The mobile-chat service exposes only first-party chat assets and explicit chat API routes, rejects cross-origin requests, enforces the active Host header, and limits JSON requests to 29 MB. It is not a public internet service.
- Microphone access is requested only when the user starts recording and is granted only to the first-party chat window for audio-only capture. Recordings remain in a local preview until the user explicitly sends them; sending transmits attachments to the configured OpenCode model/provider.
- Navigation stays on the active OpenCode origin. External HTTP(S) links open in the system browser.
- The app itself collects no telemetry. Separately installed MCP servers may have their own telemetry and privacy policies.
- Imported conversation exports are stored in the app's local user-data directory as readable JSON. Do not import data you do not want saved on this device or share the app's user-data directory.
- Desktop-control MCP servers execute actions as the signed-in Windows user. They can modify files, registry, processes, applications, and other accessible system resources; they are not sandboxed. Do not enable them on a machine or account where those permissions are inappropriate.
- Orbit's bundled computer controls are disabled by default and use a local capability URL. The default level prompts for every action; the user may explicitly choose automatic screen reading or automatic actions. Those settings persist until changed, and disabling resets the level to prompting. Already approved actions may finish. In automatic mode, a malicious prompt, website, or local process with the capability URL can cause actions without individual approval. The controls can access signed-in browser sessions and screen contents; the selected model provider may receive captured data. Windows integrity and secure-desktop restrictions still apply. The local broker is not a security boundary against other processes of the same Windows user.
- The opt-in Playwright browser runs the bundled `@playwright/mcp` server as a local OpenCode MCP process. Once enabled, its tools act without per-step Orbit prompts (OpenCode's own permission rules still apply), in a dedicated Chrome/Edge profile under Orbit's user-data directory. Any site you sign into in that window is reachable by the model; untrusted pages can attempt prompt injection. Page content may be sent to the model provider.
- Provider API keys entered in Settings are sent through the isolated preload bridge to the main process; they are not stored in renderer storage or logs. OpenCode needs provider credentials in a readable app-local `auth.json` while running. This app protects that file with Windows credential protection (DPAPI) on shutdown and restores it for the next run. Credentials are accessible to the signed-in account while the app is running. A forced termination may leave the readable file until the next successful launch and shutdown.
- Amazon Bedrock access keys, session tokens, region, and profile are stored in an app-local DPAPI-encrypted file. A Bedrock bearer token saved as a provider key is read from the app-local OpenCode credential file and passed to the OpenCode process as `AWS_BEARER_TOKEN_BEDROCK`. These values are not returned to the renderer or inherited from ambient AWS environment variables.
- OpenCode and processes it launches may access its environment and provider credentials. Only configure trusted projects, plugins and MCP servers.
- Imported memory ZIP documents are encrypted with Windows credential protection in app-local storage. Their names and contents are displayed only in the desktop app; explicitly added text is sent to the chosen provider when the message is sent. The original ZIP files remain wherever you placed them.
- An opt-in GitHub personal access token is encrypted locally and held by the desktop process, not passed to OpenCode. A loopback broker adds it to requests to GitHub's read-only MCP endpoint. OpenCode and tools it launches can use the broker's local URL and therefore access data allowed by the token; the broker is not a boundary against malicious local processes. Other OpenCode tools remain separately controlled. GitHub content may be sent to the selected model; use only trusted projects and narrow token permissions.
- Experimental Orbit account sessions are encrypted locally and held by the desktop process. The user's password is sent to the Supabase project explicitly entered in Settings and is not saved by Orbit. A loopback broker adds the user's access token to requests to the configured gateway, and stores rotated refresh tokens encrypted. OpenCode and tools it launches can use the broker URL and spend that user's allowance; the broker is not a boundary against malicious local processes. Disconnect removes local credentials but does not revoke server-side sessions.
- Do not share or commit the app's user-data directory, credentials, session data, user configuration, or logs.
- The gateway listens only on loopback unless configured otherwise; self-hosted deployments are the operator's responsibility (see `docs/GATEWAY.md`). It requires a trusted identity issuer and audience; it does not issue accounts, verify unique humans, process live payments, or guarantee a monetary spending cap. Paid entitlements can be manually granted or updated by optional Stripe test-mode webhooks; a manual grant is not proof of payment. Protect database and administrator access. Stripe test mode is not a substitute for production payment lifecycle, reconciliation, and security review. Never distribute upstream, Stripe, or signing credentials to clients.
