# Orbit development handoff

This branch contains the Orbit work completed across the desktop and shared
workspace conversations. The shared cloud workspace did not have additional
code changes. The conversation transcripts, user data and credentials are not
part of this source snapshot.

## What is here

- A Windows Electron chat app backed by a bundled OpenCode CLI, with provider
  and model discovery, Bedrock settings, and a configurable OpenAI-compatible
  provider.
- Optional Windows desktop and browser control, including approval levels,
  screen inspection, physical mouse and keyboard actions, accessibility
  activation and field replacement, and optional cursor and typing animation.
- Local Claude conversation and Markdown memory import, a read-only GitHub MCP
  integration, and an experimental account and model gateway. See README.md and
  SECURITY.md for setup, permissions and limitations.
- Source, assets, tests, lockfiles, and the license files required to build
  the application and its optional gateway.

## Known blockers and limits

- Bedrock has not produced a successful live model response. Both a runtime
  request and the AWS console playground returned `ValidationException:
  Operation not allowed`; some applied Nova quotas were zero. AWS Support must
  determine the account-side cause. The support case and response have not been
  independently verified. Do not share API keys in chat.
- Animated mouse movement, drag, scroll, click and Unicode typing worked in a
  disposable Windows window. Accessibility actions worked in an isolated
  Google Chrome profile. A physical Chrome test stopped safely because another
  window covered its target; the subsequent normal-focus retry has not been
  verified. Windows may block foreground focus, elevated applications and the
  secure desktop. Accessible activation is not a physical click.
- The hosted product, cross-device chat sync, live billing and public gateway
  are not production-ready. Phone access is disabled pending a secure
  transport. Hosted inference may cost money; free access is not guaranteed.
- Credentials, imported conversations, Claude memory archives and app settings
  are not included. Windows-protected credentials are tied to the local user;
  configure credentials and reimport any desired private materials on the new
  computer using the app, without posting them to this public repository.

## Continue on another Windows computer

Clone or download this branch, then follow the Development section in README.md:

```powershell
git clone --branch yanzaaa-orbit-bedrock-build https://github.com/yanzaaa/opencode-workspace-desktop.git
cd opencode-workspace-desktop
npm ci
npm test
npm start
```

Run `npm run dist` to build an unsigned Windows installer and portable
executable. The installer does not include credentials or conversation data.
The experimental gateway has separate dependencies and tests documented in
README.md.

The standard desktop suite passed with interactive tests skipped, and the
gateway mock suite passed. Interactive tests are opt-in and should only be run
against disposable windows when the desktop is not in use.
