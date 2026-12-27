# opencode-context-meter

An [OpenCode](https://opencode.ai) TUI plugin that shows how much of the model's context window the current session uses and what takes up that space.

## What it does

- **Prompt footer** — shows the context window share and compaction pressure. Warning starts at 80% of the compaction threshold, and urgent starts at 95%. Before usage is available, and immediately after compaction, the footer shows `ctx --`.
- **`/context`** — shows usage, cache hit rate, a stacked bar with the compaction threshold, an **Added over time** chart, and a breakdown of session activity and setup rules. The dialog refreshes while open. `● live` means the session is running and the values are as of the last completed step.

In the dialog, use `↑` and `↓` to select a row, `Enter` or `Space` to expand it, and `PgUp` or `PgDn` to scroll. Use `←` and `→` to switch the chart between Added, Total, and Cache. Press `r` to retry, `e` to save JSON to the system temporary directory, `c` to copy JSON if your terminal supports OSC 52, or `Esc` to close.

## Requirements

OpenCode 2.6.4 or later, with the TUI.

## Install

Add `opencode-context-meter@latest` to the `plugins` array in [`cli.json`](https://opencode.ai/docs/cli/plugins):

```json
{
  "plugins": ["opencode-context-meter@latest"]
}
```

Open a session and run `/context`.

## How it works

OpenCode computes the usage numbers. The dialog reads its experimental context-usage API and shows measured prompt usage alongside the server's breakdown estimates. If a refresh fails, the dialog keeps the last good snapshot.

The footer reads tokens from the latest completed assistant step. It uses OpenCode's compaction trigger and limit when they are fresh for that model. Otherwise it estimates the trigger from local settings and uses the lower of the model's context and input limits when both are known. The plugin never calls a model or compacts a session.

## Privacy

The plugin does not request full prompt text: it leaves `includeText` and `includePrompt` unset. It also removes every property named `text` from exported JSON, including inside arrays. OpenCode still labels some parts with text from your conversation, so the dialog and exports contain:

- Chat and reasoning labels: the first 56 characters of each user message, assistant reply and reasoning block, and of other message text without a named file, with whitespace collapsed.
- Shell command and subagent description labels: up to 48 characters.
- File-tool labels (paths and search patterns), directories a session moved to, and synthetic and system message descriptions: in full.
- Step `label` values: the first 64 characters of the label of the step's largest item, so often one of the labels above.
- `label` and `source` in `prompt.system[]` and `prompt.tools[]`: tool names and instruction file paths, which can include your home directory.
- `ref.source`, `ref.name`, and `ref.toolName` on items and raw parts: MCP server names, tool names, and file names.
- Raw-part `title`, `meta`, and `wire` fields. A raw part's `title` is its label, including the labels above.

Read an export before you share it, for example in a bug report. OpenCode Desktop's own session export goes further and includes every message in full.

File exports use exclusive creation (`wx`) and mode `0o600`. The plugin talks only to the connected OpenCode server and does not collect telemetry.

## Development

Use Node 24 and pnpm:

```sh
pnpm install --frozen-lockfile
pnpm run check
```

There is no build step. To try a local checkout, add its absolute path to `plugins` in `cli.json` and run `/reload` after edits. `src/core` contains parsing, layout, and export formatting. `src/tui` contains the OpenCode integration, dialog, and file writes. Relative imports name the `.ts` or `.tsx` file, so Node and Bun resolve them the same way. Use `pnpm changeset` to document user-facing changes.

## License

[MIT](./LICENSE)
