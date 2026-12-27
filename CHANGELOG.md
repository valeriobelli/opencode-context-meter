# opencode-context-meter

## 1.0.0

### Major Changes

- [#10](https://github.com/valeriobelli/opencode-context-meter/pull/10) [`e3842c3`](https://github.com/valeriobelli/opencode-context-meter/commit/e3842c303eafde89c1aae8430ea106d04856dc1b) Thanks [@valeriobelli](https://github.com/valeriobelli)! - Show OpenCode's own context usage in `/context`, and remove the Desktop part.

  - Still requires OpenCode 2.6.4 or later, as 0.4.0 did.
  - The plugin is now TUI-only. Move its entry from `plugins` in `opencode.json(c)` to `plugins` in `cli.json`, as OpenCode's docs ask for TUI-only plugins.
  - The OpenCode Desktop part is removed; OpenCode Desktop has a native context view.
  - The server part and the `"."`, `./rpc` and `./gui-experimental` exports are removed. Only `./tui` remains.
  - `/context` now reads OpenCode's experimental context-usage API: usage, cache hit, stacked bar with the compaction threshold, an "Added over time" chart, Session and Setup & rules rows, JSON export and clipboard copy. It refreshes while open.
  - The footer uses OpenCode's compaction trigger when known, and its percent now uses the smaller positive of the context and input limits.

## 0.4.0

### Minor Changes

- [#8](https://github.com/valeriobelli/opencode-context-meter/pull/8) [`7e386af`](https://github.com/valeriobelli/opencode-context-meter/commit/7e386af71574770758d7cc428cc0307a219c21b8) Thanks [@valeriobelli](https://github.com/valeriobelli)! - Support OpenCode 2.6. OpenCode Desktop 2.6 no longer loads Electron GUI bundles, so the desktop part is now a plugin folder (`src/plugin.toml`) that Desktop loads directly, with no build step, with the same composer pill, `/context` command, side panel menu item and Context tab. It requests only the `server-rpc` capability. The plugin now requires OpenCode 2.6.4 or later (the desktop part uses contract 1.22 APIs, `ui.tabs` and `allServers` events, first shipped in 2.6.4); stay on 0.3 for earlier releases.

## 0.3.0

### Minor Changes

- [#6](https://github.com/valeriobelli/opencode-context-meter/pull/6) [`0a5aebb`](https://github.com/valeriobelli/opencode-context-meter/commit/0a5aebba529e5970d0f3caaac067ed49e7ec6d29) Thanks [@valeriobelli](https://github.com/valeriobelli)! - Add an experimental OpenCode Desktop part: a context meter pill above the composer, and a `/context` side panel with the same estimated composition report as the TUI.

## 0.2.0

### Minor Changes

- [#1](https://github.com/valeriobelli/opencode-context-meter/pull/1) [`dfb8a26`](https://github.com/valeriobelli/opencode-context-meter/commit/dfb8a26aa057b41c8369f0e95ee795c73e5ef7be) Thanks [@valeriobelli](https://github.com/valeriobelli)! - Avoid stale post-compaction usage and show estimated context composition with advisory compaction pressure. Browse the largest retained tool results, loaded skills, catalog entries, and instruction sources in `/context` tabs.

## 0.1.0

- Add a context usage meter to the OpenCode TUI prompt footer and a `/context` report with estimated shares for conversation, tools and files, and system and instructions.
