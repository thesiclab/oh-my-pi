# Item 17 for Trailcam

The [optional native installer](https://github.com/thesiclab/trailcam/blob/main/docs/trailcam/item17.md) sets up an empty Item 17 pipe on a supported host. It does not enroll hardware, configure a site authority or load this extension. If your site already runs Item 17, choose a harness below; do not install a second pipe.

- **Trailcam:** follow the steps below. The interactive session displays requests; the framework still verifies every approval.
- **Claude Code:** do not load this extension. Use the site's managed Claude `PreToolUse` hooks and configure the site's `mabus-mcp` stdio servers in Claude's `mcpServers`. The extension's `mcp.json` shows the entry shape.
- **No harness:** install neither integration. Existing Item 17 job identities, gate and operator approval page do not depend on Trailcam or Claude Code.

## Set up the operator session

1. Copy this directory from the Trailcam checkout or npm package to a private directory **outside your projects and outside automatically discovered extension directories**. For example, use `$HOME/.local/share/trailcam-item17`. Use the extension from the same release as the CLI.
2. Copy `site.example.json` to `site.json` in that copy. Set `indicator` to the readable `indicator.json` published by the site's touch service. Set `approvalOrigin` to the exact trusted HTTPS origin of the approval page (no trailing slash). Set `openPage` to the local URL opener's absolute executable and any fixed arguments. Set `guard` to the absolute executable and fixed arguments for the site's installed `PreToolUse` guard. Use a reviewed, administrator-controlled guard and client. No shell evaluates either command. Never put credentials in this directory.
3. In the copy's `mcp.json`, point `command` at the site's installed Item 17 stdio client (`mabus-mcp`). Include only the fixed server arguments enabled at your site. The example selects `cloudflare`. The client owns mint/refresh, the gate socket and its fixed gateway route. If the site uses different socket paths, select its matching client. Do not add upstream URLs, bearer headers, secrets or a direct fallback. Remove duplicate direct definitions for these servers. Set `mcp.shared: false` in the operator profile (YAML: `mcp: { shared: false }`), so the client runs in the operator session's scope, not a shared daemon's.
4. From the project you intend to work in, review the copy and run `trailcam trust "$HOME/.local/share/trailcam-item17"`. Then start **one** operator TUI with `trailcam --extension "$HOME/.local/share/trailcam-item17"`. In `/mcp`, check that the configured server appears. If the guard configuration is invalid or the indicator unavailable, investigate before using the harness. After changing the package, review and trust its new fingerprint. To stop using it, exit and launch without `--extension`.

## Answer a request

The extension reads Item 17's public touch indicator, including its heartbeat and window status. A fresh pending request brings up a selector even while the composer is idle. **Leave pending** dismisses it here without cancelling the request. **Open approval page** opens the specific request on the configured site; folded window requests open the home page. Verify the displayed operation there, then use the site's enrolled authenticator. For a desk request you can instead verify the batch on the trusted desk display and touch the key. If the request is withdrawn, replaced, or its heartbeat goes stale, the old prompt closes. No action is replayed.

While anything waits, the status line counts it and says whether the window is open, for example `Item 17: ⏳ 2 approvals waiting · window closed · Merge thesiclab/trailcam #55`. Run `/approvals` to list every waiting request with its own approval-page link and the window state. When the gate parks one of this session's own calls (HTTP 423, `<row>: window required; <link>`), the extension adds a plain note to that tool result naming the row, the tier and the link, and tells the agent not to retry another way. Links on any other origin are ignored.

The indicator is the site's operator queue, **not session-filtered**. Launch the extension only in the TUI designated to receive that queue. Subagents and noninteractive sessions do not show dialogs. The TUI never signs an assertion, collects a master password, calls the private desk socket or treats Enter as a hardware touch. The framework has no unprivileged terminal yes/no approval protocol. The site page and the touch service, not the extension, decide what succeeds.

## Guard boundary

Registry tool calls (including subagent calls in an extension-enabled session) pass through the configured guard. It receives Claude-shaped `PreToolUse` JSON on stdin. A successful empty reply permits; a `hookSpecificOutput` deny, nonzero exit, invalid response, unsupported decision or timeout blocks. Raw tool input accompanies the compatibility fields. A multi-file edit must pass for each target; edits whose targets cannot be identified are refused.

Tool-call hooks inspect the proposed input, not changes made later by another trusted extension. Do not combine this operator profile with tool-input rewriters. Do not give the harness direct upstream credentials or rely on tool hooks to sandbox arbitrary programs: the gate checks identity and executes authorized requests.

## Offline check

From the checkout run `bun test packages/coding-agent/test/trailcam/item17*.test.ts`. The PTY test starts the real Trailcam TUI in an empty home, uses a temporary gate socket, answers a prompt, and records the requested approval-page URL without opening a browser. No framework service, production endpoint, model, or hardware key is needed.
