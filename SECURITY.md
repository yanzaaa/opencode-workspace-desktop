# Security

Orbit is a local wrapper, not a sandbox or security boundary.

- By default, the OpenCode server listens only on `127.0.0.1` and receives a random password for each run.
- Optional phone access is off by default and binds the OpenCode service and first-party mobile-chat API to the one selected private IPv4 address for one run, using separate ephemeral ports. Both require the random per-run HTTP Basic password. Choose a Tailscale address to keep traffic encrypted within your tailnet; ordinary Wi-Fi traffic is not encrypted. Anyone who obtains the password and can reach that address can access the selected project and its configured tools. Never port-forward or expose this mode to the public internet.
- The renderer has context isolation enabled, no Node integration, and a narrow allowlisted preload bridge.
- The mobile-chat service exposes only first-party chat assets and explicit chat API routes, rejects cross-origin requests, enforces the active Host header, and limits JSON requests to 29 MB. It is not a public internet service.
- Microphone access is requested only when the user starts recording and is granted only to the first-party chat window for audio-only capture. Recordings remain in a local preview until the user explicitly sends them; sending transmits attachments to the configured OpenCode model/provider.
- Navigation stays on the active OpenCode origin. External HTTP(S) links open in the system browser.
- The app itself collects no telemetry. Separately installed MCP servers may have their own telemetry and privacy policies.
- Imported conversation exports are stored in the app's local user-data directory as readable JSON. Do not import data you do not want saved on this device or share the app's user-data directory.
- Desktop-control MCP servers execute actions as the signed-in Windows user. They can modify files, registry, processes, applications, and other accessible system resources; they are not sandboxed. Do not enable them on a machine or account where those permissions are inappropriate.
- Provider API keys entered in Settings are sent through the isolated preload bridge to the main process; they are not stored in renderer storage or logs. OpenCode needs provider credentials in a readable app-local `auth.json` while running. This app protects that file with Windows credential protection (DPAPI) on shutdown and restores it for the next run. Credentials are accessible to the signed-in account while the app is running. A forced termination may leave the readable file until the next successful launch and shutdown.
- Amazon Bedrock access keys, session tokens, region, and profile are stored in an app-local DPAPI-encrypted file. They are decrypted only to create the OpenCode process environment and are not returned to the renderer or inherited from ambient AWS environment variables.
- Do not share or commit the app's user-data directory, credentials, session data, user configuration, or logs.

Report wrapper security issues privately to the repository maintainer before public disclosure.
