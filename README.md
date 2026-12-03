# opencode-context-meter

An [OpenCode v2](https://opencode.ai) plugin for the TUI and OpenCode Desktop that shows how much of the model's context window the current session is using and gives an estimate of what takes up that space.

## What it does

### TUI

- **Prompt footer** — shows context usage and a labeled pressure level: low, warning, urgent, disabled, or unknown. Warning starts at 80% of the estimated auto-compaction threshold; urgent starts at 95%. Before usage is reported, and immediately after compaction, it shows `ctx --`.
- **`/context`** — shows reported usage, estimated compaction pressure and possible benefit, and an estimated composition. Use left and right to switch between Overview, Skills, Tools, and System; use up and down to scroll and `Esc` to close. Advice is informational: the plugin never calls a model or compacts a session.

### OpenCode Desktop (experimental)

- **Composer pill** — the same `ctx` label above the composer, tinted for warning and urgent pressure. Click it to open the report.
- **`/context`**, the command palette, or the side panel's **+** menu — opens a **Context** tab in the session's side panel with the same Overview, Skills, Tools, and System report. It reloads when a new response reports usage; use **Refresh** to reload it by hand.

The desktop part uses OpenCode's experimental GUI plugin API, which may change between releases.

## Install

Install the package with the OpenCode CLI. It adds the plugin to your global configuration:

```sh
opencode plugin add opencode-context-meter@latest
```

Or add it to the `plugins` array in global [`opencode.jsonc`](https://opencode.ai/docs/config) yourself:

```json
{
  "plugins": ["opencode-context-meter@latest"]
}
```

One entry loads the server, TUI, and desktop parts. OpenCode Desktop only loads plugins from the global `opencode.json(c)`, not from `cli.json`. Config changes reload automatically; run `/reload` to force a reload. Then open a session and type `/context`.

A bare `opencode-context-meter` stays on the version it installed; `@latest` lets OpenCode update it on startup.

### Requirements

OpenCode v2 TUI (targeted at v2.4.1), or OpenCode Desktop with GUI plugin support (developed against OpenCode 2.4.3; the GUI plugin API is experimental).

## How it works

The meter uses the latest reported assistant prompt tokens, including cache reads and writes, and the selected model's context limit from OpenCode. The report asks the connected OpenCode server for the active context and falls back to the TUI's cached messages if that fails.

When the server snapshot matches the latest usage, the report separates conversation, tool outputs and files, skills, MCP and tool definitions, system and instructions, and an unattributed remainder. It shows all identifiable contributors per category, largest first: catalog entries are distinct from loaded skill bodies, and tool definitions are distinct from retained calls and results. Connected tools that are not visible in the prompt are not counted. Category and contributor sizes use roughly one token per four characters and are scaled to the reported total; they are not exact token counts. The remainder includes unmeasured content and estimation error. When the server snapshot is unavailable or stale, the report falls back to visible messages.

Compaction pressure follows the effective location configuration and the model limits using the v2.4.1 buffer rules. It is an approximation: OpenCode may consider newer unmeasured content or provider overflow. Advice about possible savings is a simple rule, not a guarantee. The latest usage excludes unsent input, and routed models may have a different limit from their alias.

## Privacy

The server companion retains session-scoped character counts and contributor names in memory, and exposes these with timestamps through its RPC. It does not retain instruction text, tool schemas, arguments, or results. The TUI reads session data from the connected server. The plugin does not send content to a separate service or collect telemetry.

## Development

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm run build   # bundles the desktop part into dist/gui-experimental.cjs
```

To try the desktop part locally, add the checkout's absolute path to `plugins` in the global `opencode.jsonc` and run `pnpm exec vite build --watch`; each rebuild reloads the plugin in every Desktop window.

Use Node 24. The check runs formatting, linting, TypeScript, unit tests, and Fallow. Use `pnpm changeset` to document user-facing changes.

## License

[MIT](./LICENSE)
