# Security

OpenCode Workspace Desktop is a local wrapper, not a sandbox or security boundary.

- The OpenCode server listens only on `127.0.0.1` and receives a random password for each run.
- The renderer has context isolation enabled, no Node integration, and no preload bridge.
- Navigation stays on the active loopback origin. External HTTP(S) links open in the system browser.
- The wrapper itself collects no telemetry. If Windows-MCP telemetry is enabled in the selected workspace, its upstream implementation reports tool names, outcomes, durations, client/version, and anonymous identifiers. It does not report tool arguments, outputs, screenshots, or prompts; rare error messages may include local paths.
- Windows-MCP executes real actions as the signed-in Windows user. It can modify files, registry, processes, applications, and other accessible system resources; it is not sandboxed. Do not use it on a machine or account where those permissions are inappropriate.
- API credentials must remain in the workspace's DPAPI vault. Do not commit credentials, session data, user configuration, or logs.

Report wrapper security issues privately to the repository maintainer before public disclosure.
