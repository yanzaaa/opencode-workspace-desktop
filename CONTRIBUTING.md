# Contributing to Orbit

Thanks for helping! Orbit is an MIT-licensed Windows desktop chat app built on [OpenCode](https://github.com/sst/opencode). Bug reports, fixes, docs and design improvements are all welcome.

## Ground rules

- Be kind. This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
- **Never commit secrets**: API keys, tokens, `orbit-service.json`, `.env` files, user data, chat exports or logs. Use synthetic values in tests (for example `sk_test_synthetic`).
- Report security problems privately. See [SECURITY.md](SECURITY.md); don't open a public issue.
- For larger changes, open an issue first so we can agree on the approach.

## Development setup

Prerequisites: Windows 10/11 and Node.js/npm to run or build from source. No separate OpenCode installation or existing workspace is required.

```powershell
npm ci
npm test
npm start
```

Useful scripts:

| Command | What it does |
| --- | --- |
| `npm start` | Run the app from source. |
| `npm test` | Run the unit tests (interactive desktop tests are skipped). |
| `npm run check:service` | Validate a local `orbit-service.json`. |
| `npm run dist` | Build the Windows installer and portable executable into `release/`. |

Without an `orbit-service.json`, the app runs in "bring your own key" mode: add provider keys in **Settings**. To build a managed (sign-in only) app against your own gateway, follow [docs/GATEWAY.md](docs/GATEWAY.md).

## Project layout

| Path | Purpose |
| --- | --- |
| `main.cjs`, `preload.cjs` | Electron main process and the narrow renderer bridge. |
| `chat.html`, `chat.css`, `chat.js`, `markdown.js` | First-party chat UI. |
| `opencode-*.cjs` | Bundled OpenCode runtime and API client. |
| `computer-control.cjs`, `desktop-automation.ps1` | Opt-in Windows desktop and browser control. |
| `orbit-account.cjs` | Orbit account sign-in and the local gateway broker. |
| `*-provider.cjs`, `credential-vault.cjs` | Provider settings and DPAPI-encrypted credentials. |
| `conversation-import.cjs`, `memory-import.cjs` | Claude/ChatGPT history and memory import. |
| `gateway/` | Copy of the hosted model gateway and public site (canonical repo: [yanzaaa/orbit-gateway](https://github.com/yanzaaa/orbit-gateway)). |
| `test/` | `node --test` suites. |
| `docs/` | User guide and gateway guide. |

## Interactive tests

For an interactive Windows mouse and keyboard check, set `ORBIT_DESKTOP_INTERACTIVE_TEST=1` and `ORBIT_DESKTOP_MANUAL_FOCUS=1`, then run `node --test --test-name-pattern="Windows tools interact with a disposable test window" test\computer-control-interactive.test.cjs`. Click the text box in the disposable test window and leave it focused until the test finishes. Set `ORBIT_DESKTOP_ANIMATION_TEST=1` as well to test the animated actions and supplementary Unicode input. This checks automatic control after a real user focus; it does not verify approval-dialog focus handoff.

To test accessible actions in an isolated Google Chrome profile, set `ORBIT_CHROME_INTERACTIVE_TEST=1` and run `node --test test\chrome-control-interactive.test.cjs`. Set `ORBIT_CHROME_PHYSICAL_TEST=1` as well to test animated clicking and typing in that page. Set `ORBIT_CHROME_BINARY` if Chrome is not installed at its standard Program Files location. The test opens a disposable local page; it does not use your Chrome profile.

Create a Windows installer and a portable executable with:

```powershell
npm run dist
```

The output is written to `release/`. The build bundles OpenCode CLI 1.19.6 and Orbit's Windows computer-control helper; it does not bundle model providers, Windows-MCP, or API credentials.

## Pull requests

1. Fork and create a branch from `main`.
2. Keep changes focused, and add or update tests for behavior you change.
3. Run `npm test` (and `npm test --prefix gateway` if you touched `gateway/`).
4. Update docs when behavior or settings change.
5. Open the PR and fill in the template. CI runs the tests on Windows.

By contributing, you agree your contributions are licensed under the [MIT License](LICENSE).
