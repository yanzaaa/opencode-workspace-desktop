# Orbit

Orbit is an unofficial Windows Electron app that bundles the OpenCode CLI and starts its local server on `127.0.0.1`. Its first-party chat window uses the local OpenCode API; the upstream OpenCode web UI remains available as an advanced window for provider setup and other built-in features. Configuration, provider credentials, and session data are separate from any other OpenCode installation.

This is not an official OpenCode product. It does not include API credentials, conversation data, or model weights. On first launch, Orbit opens in a private, app-managed workspace. Use the app menu to choose a different project folder; OpenCode can read and write files in any folder you select. Connect a model from the provider settings, and import supported Claude/Codex text exports when desired.

## Standalone runtime

The installer bundles OpenCode CLI 1.19.6 and does not depend on the creator's workspace, Node.js installation, or local OpenCode configuration. The app creates its own configuration, cache, session database, and credential store under its Electron user-data directory. Your selected project files remain in the folder you choose.

There is no shared API key in the app or installer. Use Orbit's **Settings** tab to add supported provider API keys or Amazon Bedrock AWS credentials. Standard provider keys use OpenCode's app-local `auth.json`; it must be readable while OpenCode runs, and Orbit encrypts it with Windows credential protection (DPAPI) on shutdown and restores it at launch. Bedrock credentials are DPAPI-encrypted at rest and passed only to Orbit's OpenCode process. Credentials are available to your Windows account while the app is running. If the app is force-terminated, a readable provider `auth.json` may remain until the next successful launch and shutdown. OAuth sign-in, MCP servers, skills, and plugins remain available through the OpenCode manager. The source is MIT-licensed and free to use; hosted model/API calls may cost money or be limited by a provider's free tier. Local models can avoid per-request hosted-model charges, but require compatible hardware, downloads, and electricity.

## What it uses

- The bundled OpenCode CLI and the project folder you select.
- OpenCode's built-in provider setup and local session history, isolated from other OpenCode installations. Add API keys and Amazon Bedrock credentials in Orbit's **Settings** tab; use the OpenCode manager for OAuth sign-in and subscription-based accounts. Desktop and phone chat share this same local OpenCode service, provider sign-in, model access, and chat history, so a phone does not need a second model login. This is not an Orbit cloud account or cross-device cloud sync.
- Optional MCP servers and plugins that you configure in the app-managed OpenCode settings. Use the Settings tab to open the advanced provider/MCP manager or configuration folder. Browser and desktop integrations are not enabled or bundled by default.

The app's OpenCode server binds only to loopback by default and uses a fresh per-run password. Optional phone access binds to one selected private IPv4 address for one app run. The app collects no telemetry. Any MCP telemetry is controlled by that separately installed integration and its maintainer's policy.

Phone access is off by default. From the app menu, select a single private network address; Orbit restarts and binds only to that address. The phone-access dialog shows both the first-party mobile chat URL and the advanced OpenCode UI URL, plus a random per-run login shared by both. Open the mobile URL on a phone on the same trusted Wi-Fi or Tailscale network (the phone needs Tailscale to use a Tailscale address). Tailscale encrypts traffic within your tailnet; ordinary Wi-Fi HTTP is not encrypted. Never forward the port or expose either service publicly. Closing Orbit ends access. HTTP on a private IP may not permit phone microphone capture; attaching an existing audio or video file is supported.

## Capabilities and limits

- **Code creation and editing:** available through the first-party chat; results and tool access depend on the selected model and integrations.
- **Files and images:** chat supports text, PDFs, and supported image attachments; format limits and image understanding depend on the selected model and provider. A connected text model can produce a sanitized SVG illustration; raster image generation is not included.
- **Documents and slides:** choose Markdown, PDF-ready document, or slide deck before sending a prompt. Assistant responses can be saved as Markdown, printed/saved to PDF, or exported as a self-contained HTML slide deck. Content quality and format still depend on the selected model.
- **Audio:** record from the microphone or attach supported audio files. Recording is opt-in, previews locally, and is sent only after you press Send. Whether a model can understand or transcribe audio depends on that model/provider. Orbit can read assistant text aloud using the Windows system speech voices; generated audio files are not provided.
- **Video:** attach and preview supported MP4, WebM, and MOV clips locally. Video understanding depends on the selected model/provider and may not be supported. Video generation is not wired into this release.
- **Web browsing:** not built in. It requires a separately installed and configured browser MCP server.
- **Desktop control:** not built in. It requires a separately installed and configured desktop MCP server. Such tools can act as your signed-in Windows user and affect real files, applications, processes, and settings; they are not a sandbox.
- **Chat history import:** import Claude conversation JSON exports or Codex/OpenAI-style JSON/JSONL exports up to 5 MB. Imported text is saved locally and can be reviewed read-only; continuing creates a new model session with the text transcript. Attachments, images, and tool activity are not restored.

## Development

Prerequisites: Windows 10/11 and Node.js/npm to run or build from source. No separate OpenCode installation or existing workspace is required.

```powershell
npm ci
npm test
npm start
```

Create a Windows installer and a portable executable with:

```powershell
npm run dist
```

The output is written to `release/`. The build bundles OpenCode CLI 1.19.6; it does not bundle model providers, Windows-MCP, browser automation, or API credentials.

## Privacy and safety

The desktop shell's local password is random per launch and is used only for the OpenCode server connection. Links to non-local websites open in the system browser. Read `SECURITY.md` before configuring system-control tools.

## License

The wrapper source is MIT licensed. OpenCode, Windows-MCP, Electron, and their dependencies retain their own licenses.
