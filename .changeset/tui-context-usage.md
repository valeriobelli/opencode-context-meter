---
'opencode-context-meter': major
---

Show OpenCode's own context usage in `/context`, and remove the Desktop part.

- Requires OpenCode 2.6 or later (0.3.0 declared `@opencode/plugin ^2.0.29`).
- The OpenCode Desktop part is removed; OpenCode Desktop has a native context view.
- The server part and the `"."`, `./rpc` and `./gui-experimental` exports are removed. Only `./tui` remains.
- `/context` now reads OpenCode's experimental context-usage API: usage, cache hit, stacked bar with the compaction threshold, an "Added over time" chart, Session and Setup & rules rows, JSON export and clipboard copy. It refreshes while open.
- The footer uses OpenCode's compaction trigger when known, and its percent now uses `min(context, input)` limits.
