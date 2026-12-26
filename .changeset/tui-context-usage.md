---
'opencode-context-meter': major
---

Show OpenCode's own context usage in `/context`, and remove the Desktop part.

- Still requires OpenCode 2.6.4 or later, as 0.4.0 did.
- The plugin is now TUI-only. Move its entry from `plugins` in `opencode.json(c)` to `plugins` in `cli.json`, as OpenCode's docs ask for TUI-only plugins.
- The OpenCode Desktop part is removed; OpenCode Desktop has a native context view.
- The server part and the `"."`, `./rpc` and `./gui-experimental` exports are removed. Only `./tui` remains.
- `/context` now reads OpenCode's experimental context-usage API: usage, cache hit, stacked bar with the compaction threshold, an "Added over time" chart, Session and Setup & rules rows, JSON export and clipboard copy. It refreshes while open.
- The footer uses OpenCode's compaction trigger when known, and its percent now uses the smaller positive of the context and input limits.
