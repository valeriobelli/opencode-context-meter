# TUI Context Usage View — Design

**Status:** Approved design; implementation plan not yet written.

## Goal

Bring the native OpenCode Desktop context window view (header with usage and cache hit, stacked bar, "Added over time" chart, Session and Setup & rules breakdown, Raw export) to the TUI `/context` dialog. Remove the plugin's experimental Desktop part, because native Desktop already provides this view.

## User decisions

- Bring: header and stacked bar, Session / Setup & rules split, "Added over time" chart, raw export. Leave out the treemap.
- Remove the plugin's Desktop part (`src/gui`, `src/plugin.toml`). This is a breaking change.
- Contributor detail: expandable rows on one page. No tabs.
- Pressure and advice: pressure in the header, threshold as the marker on the bar, and a one-line suggestion only at warning or urgent pressure.
- Raw export: write a JSON file to the temporary directory and show its path in a toast. Also offer clipboard copy.
- Approach **A**: render OpenCode's own `experimental.session.contextUsage` data instead of estimating it.
- The dialog refreshes live while open.
- The footer uses the server's exact `compactionTrigger` when it is known.

## Data source

The TUI plugin context exposes `client: OpenCodeClient`. Since OpenCode 2.5.0, that client provides:

- `client.experimental.session.contextUsage({ sessionID, topItems?, includeText? })` → `SessionContextUsage.Info`
- `client.experimental.session.contextRaw({ sessionID, includePrompt? })` → `SessionContextUsage.RawInfo`

These are the endpoints native Desktop uses (`GET /api/experimental/session/:sessionID/context/usage` and `/context/raw`). The response shape is the same in 2.5.0, 2.6.0 and 2.6.7. The plugin already requires OpenCode 2.6, so the minimum version does not change.

Relevant fields of `Info`: `throughSeq`, `window { measured, limit, compactionTrigger?, reserve? }`, `cache { last, session }` (each `{ input, cacheRead, cacheWrite }`), `buckets[] { id, tokens, count, items[] { id, label, tokens, inTok?, outTok? }, inTok?, outTok? }`, `steps[] { seq, prompt, cacheRead, delta, primary? }`.

The API is marked experimental and can change in any OpenCode release. The plugin validates the response at runtime and shows a clear message when it does not match. It never shows partial or guessed numbers.

## Architecture

| Unit                                 | Purpose                                                                                                                                                                                                                                                       | Depends on |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `src/core/usage.ts` (new)            | `parseUsage(value: unknown): Usage \| null`. Validates the response and returns plugin-owned types. Does not import `@opencode/client`. Keeps unknown bucket IDs.                                                                                             | nothing    |
| `src/core/layout.ts` (new)           | Pure functions from `Usage` to display data: header, stacked-bar segments and threshold column, grouped rows with contributors, unattributed row, chart columns for each mode, pressure and suggestion. Holds the bucket table (label, group, palette index). | `usage.ts` |
| `src/core/export.ts` (new)           | Builds the export document from `usage` and `raw`. Strips any `text` field.                                                                                                                                                                                   | `usage.ts` |
| `src/core/advice.ts`, footer helpers | Footer pressure label. Uses the server trigger when known; otherwise the local estimate.                                                                                                                                                                      | —          |
| `src/tui/usage-store.ts` (new)       | Per-session cache of the latest `Usage` and trigger. Subscribes to step and compaction events, fetches on demand and coalesces requests (see Live updates).                                                                                                   | core       |
| `src/tui/index.tsx`                  | Plugin setup, footer slot, `/context` command.                                                                                                                                                                                                                | core       |
| `src/tui/dialog.tsx` (new)           | The dialog component: rendering, keys, loading and error states, export.                                                                                                                                                                                      | core       |

Core modules keep importing no packages. The TUI imports only from core.

### Removed

- `src/gui/`, `src/plugin.toml`
- `src/server/` (`index.ts`, `rpc.ts`): the context hook and snapshot RPC are no longer needed
- `src/core/request.ts`, `src/core/snapshot.ts`
- The report parts of `src/core/view.ts` and `src/core/report.ts`, and the estimator in `src/core/estimate.ts`. Only `findAssistantUsage` and `promptTokensFromUsage` stay, for the footer.
- Tests for removed modules, `test/manifest.check.ts`, `scripts/sync-plugin-version.ts`
- Package exports `./gui-experimental` and `./rpc`. The `"."` export now points to the TUI entry, as does `"./tui"`.

### Bucket table

Labels match native Desktop.

| Group         | Bucket ID → label                                                                                                                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session       | `shell` → Shell, `codemode` → Code Mode, `files` → Files, `reasoning` → Thinking, `chat` → Messages, `agents` → Subagents, `media` → Media, `compaction` → Compaction summary, `notices` → Notices |
| Setup & rules | `skills` → Skills, `cm_catalog` → Tool catalog, `agents_local` → AGENTS.md (N dirs), `mcp` → MCP instructions, `baseline` → System, `agents_global` → AGENTS.md (global), then Unattributed        |

- "N dirs" is the `agents_local` bucket's `count`.
- Unattributed = `max(0, window.measured − Σ bucket tokens)`. It is always the last row of Setup & rules.
- An unknown bucket ID is shown in Session under its raw ID, in the neutral (muted) colour.
- Each known bucket has a fixed index into `theme.categorical`, wrapped by the palette length, so colours follow the user's theme and stay the same across opens.

## Dialog

One scrolling page in a large, centred dialog. Widths adapt to `renderer.width`.

```
Context · anthropic/claude-opus-5-5
45% · 196k / 432k · Cache hit 95.7% · Pressure low
████████▓▓▓▓▓▒▒▒▒▒░░░░▚▚▞▞··································│·······
                                                 compaction 360k┘
Added over time                                    ‹ Added ›  Total  Cache
▇▆▁▁▁▃▁▁▁▁▁▁▂█▁▁▁▁▁▁▁▃▁▃▁▁▁▁▁▁▁▄▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▂▁▁▁▂▁▁   (3 rows tall)
#1 · 37k                     peak +23k                     #72 · 196k

Session                                                           140k
▸ Shell             ━━━━━━─────────────────            50k    26%
▾ Code Mode         ━━━━───────────────────  18% in    34k    17%
    execute (read)                                     12k
    execute (grep)                                      8k
Setup & rules                                                      45k
▸ Skills            ━━━────────────────────            24k    12%
  Unattributed      ━──────────────────────            10k     5%

↑/↓ select · Enter expand · ←/→ chart · e export · c copy · Esc close
```

### Header

- Model label from `window.model`. `measured / limit` and `round(measured / limit × 100)%`.
- Cache hit = `cache.session.cacheRead / (cache.session.input + cache.session.cacheRead + cache.session.cacheWrite)`, one decimal place. If the denominator is 0, show `Cache hit --`. To be checked against native Desktop during the manual check (see Testing). If Desktop uses `cache.last`, switch to it.
- Pressure = `measured / compactionTrigger`: below 80% low, 80% to below 95% warning, 95% and above urgent, the same bands as the footer. No `compactionTrigger` → `unknown`.
- At warning or urgent, one suggestion line names the largest Session bucket, for example: "Shell is the largest share of the session; compaction would summarise it."
- While the session is running, a muted note says the values are as of step `#throughSeq`.

### Stacked bar

- Full dialog inner width. Each bucket gets `tokens / limit` of the width, in the same order as the rows (Session, then Setup & rules, each sorted by tokens). Widths are allocated with largest-remainder rounding, so the segments add up to the used share of the bar exactly.
- The unused track is drawn in `theme.text.faint`.
- `│` marks the `compactionTrigger / limit` column, with the label `compaction <tokens>` below it. No trigger → no marker.
- `limit` missing or 0 → no bar.

### Added over time

- One column for each step. When there are more steps than columns, consecutive steps are merged into one column: deltas summed, the last `prompt` kept, `cacheRead` summed, colour from the merged step with the largest delta.
- Height: 3 rows of eighth blocks (`▁`–`█`), so 24 levels, scaled to the series maximum.
- Column colour = the colour of the step's `primary` bucket. No `primary` → muted.
- Modes, switched with ←/→:
  - **Added**: `max(delta, 0)`. A step with a negative delta (after compaction) is drawn as a faint `▁`.
  - **Total**: `prompt`.
  - **Cache**: `cacheRead / prompt` (0 when `prompt` is 0).
- Labels under the chart: first step `#seq · prompt`, centre the peak for the mode (`peak +23k`, `peak 196k`, `peak 99%`), last step `#seq · prompt`.
- No steps → the text "No steps yet".

### Rows

- Each row: label, mini bar (`tokens / measured`), optional "N% in", tokens, percent of `measured`.
- "N% in" appears when a bucket has `inTok`. It is `inTok / (inTok + outTok)`: the share of that bucket that comes from call inputs.
- Rows with 0 tokens are hidden. Group headers show the group total.
- Percentages across all rows, unattributed included, add up to 100 (largest remainder).
- Expanded rows list `items` (requested with `topItems: 20`) with their tokens. When `count` is greater than the number of items shown, a last line shows `+K more · <tokens>`, where the tokens are the bucket total minus the listed items.

### Keys and loading

- ↑/↓ move the row cursor. The scrollbox keeps the cursor visible. PgUp/PgDn scroll.
- Enter or Space expands or collapses the selected row. Rows without items do not expand.
- ←/→ change the chart mode. `e` exports to a file. `c` copies the export to the clipboard. `r` retries after a load error. Esc closes.
- The dialog opens at once with "Loading…" and fills in when the request returns. After that it updates live (see Live updates).

### Live updates

- `src/tui/usage-store.ts` subscribes with `context.data.on` to `session.step.ended` and `session.compaction.ended`. Both events carry `data.sessionID`.
- After an event for a session that has an open dialog or a footer on screen, the store waits 500 ms for more events (trailing debounce), then fetches `contextUsage` for that session. At most one request per session is in flight. An event that arrives during a request causes exactly one more fetch after it completes.
- Requests use `topItems: 20` while a dialog for the session is open, and `topItems: 0` otherwise (footer only).
- When a session's dialog opens, the store fetches straight away (no debounce).
- A dialog keeps its UI state across updates: chart mode, expanded rows and the cursor are keyed by bucket ID, so they stay put when values or row order change. If the selected row disappears, the cursor moves to the nearest remaining row. Scroll position stays the same.
- While an update request is in flight after the first load, the header shows a muted "updating…". If an update fails or returns an unrecognised shape, the dialog keeps the last good data and adds a muted note: "Last updated <time>; refresh failed". The next event tries again, and so does `r`.
- All subscriptions are removed when the plugin is disposed. A dialog's interest in a session ends when it closes.

### Export

- Requests `contextRaw({ sessionID, includePrompt: false })`.
- Builds `{ exportedAt, usage, raw }` and removes every `text` field.
- `e` writes it to `<os.tmpdir()>/opencode-context-<sessionID>-<ISO timestamp>.json` and shows a toast with the path.
- `c` copies the same JSON (pretty-printed) with `context.renderer.copyToClipboardOSC52(text)`. OSC 52 depends on the terminal: some terminals ignore it and some cap the payload size, and a `true` return does not prove the text arrived. So the toast says "Copied to clipboard (if your terminal supports OSC 52). Use e to save a file". If the call returns `false`, an error toast suggests `e` instead.

## Error handling

| Situation                                           | Behaviour                                                                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| No session open                                     | Alert "Open a session first, then run /context."                                                                        |
| Request fails                                       | The dialog shows "Couldn't load context usage." `r` retries.                                                            |
| `parseUsage` returns `null`                         | The dialog shows "Context usage isn't available from this OpenCode version (the experimental API changed)." No numbers. |
| No steps yet                                        | Header shows `-- / limit`. Chart shows "No steps yet". Setup rows render if present.                                    |
| `limit` missing or 0                                | Header shows tokens only, no stacked bar, percentages relative to `measured`.                                           |
| `compactionTrigger` missing                         | No marker. Pressure `unknown`.                                                                                          |
| Unknown bucket ID                                   | Row in Session with its raw ID, neutral colour.                                                                         |
| Export: `contextRaw` fails                          | Write the file with `usage` only and `rawError: <message>`. The toast says the raw part is missing.                     |
| Export: write fails                                 | Error toast. Nothing else.                                                                                              |
| Copy: OSC 52 returns `false`                        | Error toast suggesting `e`.                                                                                             |
| Live update fails                                   | Keep the last good data and add the "refresh failed" note (see Live updates).                                           |
| Footer fetch fails or returns an unrecognised shape | Footer keeps the local estimate. No toast.                                                                              |

## Footer

- Tokens still come from the latest assistant step in the TUI's local message data, so the footer updates as soon as the step lands, without waiting for a request.
- Threshold: if the usage store holds a `compactionTrigger` for the session that is no older than its latest compaction, the footer uses it. Otherwise it uses the local `advice.ts` estimate as today. This removes the footer/dialog mismatch whenever the server value is known.
- The same 80% and 95% bands apply in both cases. The label text stays the same; only the threshold source changes.
- The footer never makes a request from inside `render`. Rendering marks the session as on screen in the store, and the store fetches it once (`topItems: 0`) if it has no entry yet. After that, fetches only follow events (see Live updates).
- A completed compaction makes the cached trigger stale until the next fetch. During that gap the footer shows `ctx --`, as it does today right after compaction.

## Privacy

Item labels from the server include up to about 48 characters of shell commands, file paths and subagent descriptions. These appear in the dialog and in the export file. The export never contains prompt text (`includePrompt: false`, and `text` fields are removed). The README Privacy section must say this. The plugin sends nothing to services other than the connected OpenCode server, and does not collect telemetry.

## Testing

Existing `node --test` setup (`test/*.check.ts`).

- `usage.check.ts`: accepts a recorded 2.6.7 response fixture (recorded once from a live session, labels anonymised). Returns `null` for missing or mistyped required fields. Keeps unknown bucket IDs.
- `layout.check.ts`: grouping and order, unattributed computation and clamping, percentages adding up to 100, stacked-bar widths adding up exactly, threshold column, merging steps when they don't fit, negative deltas, all three chart modes and their peak labels, cache hit with a zero denominator, "N% in", "+K more" line, hidden zero rows, pressure bands.
- `export.check.ts`: document shape. No `text` field anywhere, including nested ones. The `rawError` path.
- `usage-store.check.ts` (the store takes the fetch function, event subscription and clock as parameters, so it can be tested without OpenCode): debounce collapses bursts into one fetch; at most one request in flight with exactly one follow-up; events for sessions nobody is watching do nothing; `topItems` is 20 while a dialog is open and 0 otherwise; a failed update keeps the previous value and marks the error; disposal unsubscribes.
- Footer: threshold comes from the server trigger when one is cached and not stale, else from `advice.ts`. Keep the existing `advice` and `footerLabel` tests. Delete tests for removed modules.
- Dialog state: a pure helper re-maps the cursor and expanded set after an update (`layout.check.ts`).
- Manual check: open `/context` in the TUI and the native Desktop view on the same idle session. Compare totals, row values and cache hit. Report any mismatch instead of adjusting numbers to fit.

## Release

- Changeset with a **major** bump to 1.0.0. Breaking changes: Desktop part removed, server part and `./rpc` export removed, `/context` now reads OpenCode's experimental context-usage API.
- README: rewrite "What it does" and "How it works" (OpenCode computes the numbers; the API is experimental) and "Privacy" (as above). Remove the Desktop sections and install notes.
- `package.json`: update `exports` and `files`, set `@opencode/plugin` devDependency to 2.6.7 and reinstall (the local `node_modules` has a stale 2.4.3), remove `sync-plugin-version` from `version-packages`, update `description` and `keywords` (drop `desktop`, `gui`).
- `pnpm run check` passes.

## Out of scope

- Treemap (the "Context used" block grid in Desktop, where each category is a rectangle sized by its share). The Session and Setup rows show the same information as a list.
