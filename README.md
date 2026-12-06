<p align="center">
  <img src="assets/app-icon.png" alt="Orbit" width="96" height="96">
</p>

<h1 align="center">Orbit</h1>

<p align="center">
  A Windows desktop AI workspace built on <a href="https://github.com/sst/opencode">OpenCode</a>: chat, code, import your history and, if you allow it, let the model use your browser and desktop.
</p>

<p align="center">
  <a href="https://github.com/yanzaaa/opencode-workspace-desktop/actions/workflows/ci.yml"><img src="https://github.com/yanzaaa/opencode-workspace-desktop/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
  <a href="https://orbitchatbox.com"><img src="https://img.shields.io/badge/website-orbitchatbox.com-6d5dfc.svg" alt="Website"></a>
</p>

---

Orbit is free and open source (MIT). Use it two ways:

- **Bring your own keys.** Build from source or run the app and add keys for any OpenCode provider, Amazon Bedrock, or an OpenAI-compatible endpoint (local models included) in **Settings**. Nothing goes through our servers.
- **Orbit account.** The official installer from [orbitchatbox.com](https://orbitchatbox.com) signs in to the hosted Orbit service, so you don't need any API keys. It includes a free daily allowance plus optional paid plans.

Orbit is an independent project. It is not affiliated with OpenCode, Anthropic, OpenAI or AWS.

## Features

- **Polished chat:** Markdown, syntax-highlighted code, file, image and audio attachments, editing, regenerating, read aloud, export to Markdown, PDF or slides, pinned and searchable history, a command palette and light and dark themes.
- **Real coding agent:** the bundled OpenCode CLI reads and edits your project, asking before it runs commands, edits files or fetches pages.
- **Any model:** OpenCode providers, Amazon Bedrock (API key, profile or access keys), OpenAI-compatible endpoints and the hosted Orbit gateway.
- **Opt-in computer control:** Windows mouse, keyboard, screen and accessibility tools plus a Playwright browser, each with approval levels. Off by default.
- **Bring your history:** import Claude, ChatGPT or Codex exports and Claude memory ZIPs. They stay on your machine.
- **Private by default:** loopback-only server, credentials encrypted with Windows DPAPI and no telemetry.

## Quick start

Requires Windows 10/11 and Node.js 24+.

```powershell
git clone https://github.com/yanzaaa/opencode-workspace-desktop.git
cd opencode-workspace-desktop
npm ci
npm test
npm start
```

To build an installer, run `npm run dist`; the output goes to `release/`.

## Documentation

- [User guide](docs/USER-GUIDE.md): settings, providers, Bedrock, computer control, imports and limits.
- [Gateway and self-hosting](docs/GATEWAY.md): run your own Orbit service with sign-in, model routing, budgets and Stripe billing.
- [Contributing](CONTRIBUTING.md): development setup, project layout and pull requests.
- [Security](SECURITY.md): threat model and how to report vulnerabilities.

## Related repositories

- [yanzaaa/orbit-gateway](https://github.com/yanzaaa/orbit-gateway): the hosted model gateway and public website.

## Contributing

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) first. Never include API keys or personal data in issues, logs or commits.

## License

[MIT](LICENSE). The bundled OpenCode, Electron, Playwright and other dependencies keep their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
