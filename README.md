# OpenCode Workspace Desktop

OpenCode Workspace Desktop is a small Windows Electron shell around an existing OpenCode workspace. It starts the workspace's local server on `127.0.0.1`, shows the OpenCode web UI in an app window, and offers the existing encrypted provider/MCP settings from the app menu.

This is an unofficial desktop wrapper, not an OpenCode product. It does not include credentials, Claude history, model weights, or the OpenCode/Windows-MCP source trees. On first launch, select the folder containing `Open-Multi-AI.cmd`, `opencode-gateway.mjs`, and `OpenCode-Settings.ps1`. The window's **OpenCode Workspace → Provider and desktop settings…** menu opens the existing settings form. Changes to MCP settings require an app restart.

## Important: this is a workspace wrapper

The installer does not install or provision OpenCode. It needs an already working Windows workspace with the launcher, gateway, settings script, OpenCode configuration, and CLI package expected by the app. If you do not have that workspace, this release will not work as a stand-alone chat app. Provider and MCP settings are provided by that workspace, not by a hosted account shared across users.

There is no shared API key in the app or installer. Each person must connect their own provider accounts and keys in their workspace. The wrapper source is MIT-licensed and free to use; model/API calls may cost money or be limited by a provider's free tier. Local Ollama can avoid per-request hosted-model charges, but requires compatible hardware and locally downloaded models.

## What it uses

- The selected OpenCode workspace and its providers, MCP servers, and session database.
- Chrome through the workspace's isolated Playwright profiles; your everyday Chrome cookies and saved passwords are not shared.
- Windows-MCP, when installed and enabled in that workspace. It runs with the signed-in Windows account's permissions and is not sandboxed.
- Windows DPAPI for provider credentials, managed by the selected workspace's settings launcher.

The app's OpenCode server binds to loopback only and uses a fresh per-run password. It does not expose a network listener or collect its own telemetry. Windows-MCP telemetry is configured separately in the workspace settings and may send anonymous tool usage details to its maintainer.

## Capabilities and limits

- **Code creation and editing:** available through OpenCode; results and tool access depend on the selected model and workspace configuration.
- **Images:** image understanding is possible when the selected model, provider, and OpenCode UI support image input. Image generation is not included in this wrapper.
- **Audio:** this wrapper does not provide speech-to-text, audio input, or text-to-speech. Those require a compatible provider or MCP integration.
- **Web browsing:** possible when Playwright MCP is installed and configured. The workspace may use an isolated browser profile; it does not automatically control your normal Chrome profile.
- **Desktop control:** possible when Windows-MCP is installed and enabled. Its tools act as your signed-in Windows user and can affect real files, applications, processes, and settings. This is not a sandbox; review the selected control policy and upstream prompt.
- **Chat history:** the wrapper itself does not import history. The separate workspace importer can turn a Claude export into searchable text-only sessions; it does not restore attachments, tool calls, or the original Claude login. Other services need a compatible importer or a manual handoff.

## Development

Prerequisites: Windows 10/11, Node.js, Chrome, and an existing OpenCode workspace.

```powershell
npm ci
npm test
npm start
```

Create a Windows installer and a portable executable with:

```powershell
npm run dist
```

The output is written to `release/`. This wrapper does not bundle or install OpenCode, model providers, Windows-MCP, or API credentials; the user must select a configured workspace.

## Privacy and safety

The desktop shell's local password is random per launch and is used only for the loopback server connection. Links to non-local websites open in the system browser. Web and desktop actions remain subject to the selected MCP configuration and the user's task. Read `SECURITY.md` before enabling system-control tools.

## License

The wrapper source is MIT licensed. OpenCode, Windows-MCP, Electron, and their dependencies retain their own licenses.
