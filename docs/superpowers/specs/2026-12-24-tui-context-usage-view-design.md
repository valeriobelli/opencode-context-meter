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

On the promise client both methods return the payload directly (`Promise<SessionContextUsageInfo>` and `Promise<SessionContextUsageRawInfo>`), not wrapped in `{ data }`.

Relevant fields of `Info`: `throughSeq`, `window { measured, limit, compactionTrigger?, reserve? }`, `cache { last, session }` (each `{ input, cacheRead, cacheWrite }`), `buckets[] { id, tokens, count, items[] { id, label, tokens, inTok?, outTok? }, inTok?, outTok? }`, `steps[] { seq, prompt, cacheRead, delta, primary?, label }`. `window.model` is optional and is `{ id, providerID }`.

The API is marked experimental and can change in any OpenCode release. The plugin validates the response at runtime and shows a clear message when it does not match. It never shows partial or guessed numbers.

## Architecture

| Unit                                                                                        | Purpose                                                                                                                                                                                                                                                       | Depends on |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `src/core/usage.ts` (new)                                                                   | `parseUsage(value: unknown): Usage \| null`. Validates the response and returns plugin-owned types. Does not import `@opencode/client`. Keeps unknown bucket IDs.                                                                                             | nothing    |
| `src/core/layout.ts` (new)                                                                  | Pure functions from `Usage` to display data: header, stacked-bar segments and threshold column, grouped rows with contributors, unattributed row, chart columns for each mode, pressure and suggestion. Holds the bucket table (label, group, palette index). | `usage.ts` |
| `src/core/export.ts` (new)                                                                  | Builds the export document from the **unparsed** server responses (`Info` as received, kept by the store next to the parsed `Usage`) and `raw`. Strips every `text` field.                                                                                    | nothing    |
| `src/core/advice.ts` (kept), `src/core/footer.ts` (new, from view.ts/report.ts/estimate.ts) | Footer pressure and label. Threshold from the server trigger when the store holds a fresh one, else the local estimate (see Footer).                                                                                                                          | nothing    |
| `src/tui/usage-store.ts` (new)                                                              | Per-session cache of the latest parsed `Usage`, the unparsed `Info`, the trigger and its freshness. Subscribes to events, fetches on demand and coalesces requests (see Live updates). Takes the fetch function, subscription and clock as parameters.        | core       |
| `src/tui/index.tsx`                                                                         | Plugin setup, footer slot, `/context` command.                                                                                                                                                                                                                | core       |
| `src/tui/dialog.tsx` (new)                                                                  | The dialog component: rendering, keys, loading and error states, export.                                                                                                                                                                                      | core       |

Core modules keep importing no packages. The TUI imports only from core.

### Removed

- `src/gui/`, `src/plugin.toml`
- `src/server/` (`index.ts`, `rpc.ts`): the context hook and snapshot RPC are no longer needed
- `src/core/request.ts`, `src/core/snapshot.ts`
- `src/core/view.ts`, `src/core/report.ts` and `src/core/estimate.ts` are deleted. What the footer still needs moves into the new `src/core/footer.ts`:
  - from estimate.ts: `findAssistantUsage`, `promptTokensFromUsage`, the `PromptTokens` type
  - from view.ts: `resolveUsage` with `describeModel`, `modelLabelFor` and `matchesModelRef`, the `ModelRefLike`, `ModelInfoLike`, `ViewMessage` and `Usage` types, `pressureFeedback`, `footerLabel` and its `bar` helper
  - from report.ts: `formatTokens` (the dialog uses it too)
  - `meter()` is replaced by `footerState(usage, config, serverTrigger?)`. It computes the context percent directly (`round(promptTokens / contextLimit × 100)`) instead of calling `estimateComposition`, and calls `compactionPressure`, with `serverTrigger` overriding the threshold when given. `footerLabel` takes `{ promptTokens, contextPercent }` instead of a `CompositionEstimate`.
  - The footer tests in `test/view.check.ts` move to `test/footer.check.ts` and are adapted to the new signatures. `test/advice.check.ts` stays.
- Tests for removed modules (`estimate`, `report`, `request`, the report parts of `view`), `test/manifest.check.ts`, `scripts/sync-plugin-version.ts`
- Config that points at removed parts:
  - `oxlint.config.ts`: the `src/server/**` and `src/gui/**` overrides, and the TUI rule that allows `../server/rpc`. The TUI rule then allows only `../core/*`.
  - `.fallowrc.jsonc`: the `src/gui/init.ts` entry and `ignoreDependencies: @opencode/ui`
  - `package.json` `typecheck`: drop `tsc --noEmit -p src/gui`. `tsconfig.json`: drop `exclude: src/gui`.
  - `.changeset/opencode-2-6-desktop-plugin.md`: delete it. It announces the Desktop part, and the same release now removes it.
  - `src/locales/en.json`: nothing references it; delete it.
  - CI workflows: check them for references to removed paths and scripts, and update any.
- Package exports `"."` (the server entry), `./gui-experimental` and `./rpc`. Only `./tui` and `./package.json` remain, and the root `tui.ts` stays. I could not confirm how OpenCode 2.6 resolves `"."`, so the plan includes a check: install the local checkout and confirm the TUI part loads and no server part is expected.

### Bucket table

Labels match native Desktop.

| Group         | Bucket ID → label                                                                                                                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session       | `shell` → Shell, `codemode` → Code Mode, `files` → Files, `reasoning` → Thinking, `chat` → Messages, `agents` → Subagents, `media` → Media, `compaction` → Compaction summary, `notices` → Notices |
| Setup & rules | `skills` → Skills, `cm_catalog` → Tool catalog, `agents_local` → AGENTS.md (N dirs), `mcp` → MCP instructions, `baseline` → System, `agents_global` → AGENTS.md (global), then Unattributed        |

- "N dirs" is the `agents_local` bucket's `count`.
- Unattributed = `max(0, window.measured − Σ bucket tokens)`. It is always the last row of Setup & rules.
- An unknown bucket ID is shown in Session under its raw ID, in the neutral (muted) colour.
- Each known bucket has a fixed index into `theme.categorical` (a list of `HueScale`s), wrapped by the palette length. The colour is step `500` of that scale (`theme.categorical[i][500]`), so colours follow the user's theme and stay the same across opens.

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

- Model label `providerID/id` from `window.model`. If it is missing, use the model the footer resolves locally (`resolveUsage`); if that is missing too, "Current model".
- `measured / limit` and `round(measured / limit × 100)%`.
- Cache hit = `cache.session.cacheRead / (cache.session.input + cache.session.cacheRead + cache.session.cacheWrite)`, one decimal place. If the denominator is 0, show `Cache hit --`. To be checked against native Desktop during the manual check (see Testing). If Desktop uses `cache.last`, switch to it.
- Pressure = `measured / compactionTrigger`: below 80% low, 80% to below 95% warning, 95% and above urgent, the same bands as the footer. No `compactionTrigger`: `disabled` if the local compaction config (`effectiveCompactionConfig`) has auto-compaction off, else `unknown`. The footer uses the same rule, so both show the same status.
- At warning or urgent, one suggestion line names the largest Session bucket, for example: "Shell is the largest share of the session; compaction would summarise it."
- While the session is running, a muted note says the values are as of step `#throughSeq`.

### Stacked bar

- Full dialog inner width `W`. The used part of the bar is `U = round(W × min(measured, limit) / limit)` columns.
- The used part is split among the visible rows (buckets plus unattributed) in proportion to their tokens, in row order (Session, then Setup & rules, each sorted by tokens), using largest-remainder rounding. The segments always add up to exactly `U`. This stays correct when `Σ buckets > measured` (unattributed is 0, and buckets share `U` proportionally) and when `measured > limit` (the bar is full).
- The unused track is drawn in `theme.text.faint`.
- `│` marks the `compactionTrigger / limit` column, with the label `compaction <tokens>` below it. No trigger → no marker.
- `limit` missing or 0, or `measured` 0 → no bar.

### Added over time

- One column for each step. When there are more steps than columns, consecutive steps are merged into one column: deltas summed, the last `prompt` kept, colour from the merged step with the largest delta. In Cache mode, a merged column shows `Σ cacheRead / Σ prompt` over its steps.
- Height: 3 rows of eighth blocks (`▁`–`█`), so 24 levels, scaled to the series maximum.
- Column colour = the colour of the step's `primary` bucket. No `primary` → muted.
- Modes, switched with ←/→:
  - **Added**: `max(delta, 0)`. A step with a negative delta (after compaction) is drawn as a faint `▁`.
  - **Total**: `prompt`.
  - **Cache**: `cacheRead / prompt` (0 when `prompt` is 0).
- Labels under the chart: first step `#seq · prompt`, centre the peak for the mode (`peak +23k`, `peak 196k`, `peak 99%`), last step `#seq · prompt`.
- No steps → the text "No steps yet".

### Rows

- Each row: label, mini bar, optional "N% in", tokens, percent.
- The denominator for mini bars and percentages is `D = max(measured, Σ bucket tokens)`, so rows never exceed 100% even when buckets add up to more than `measured`. If `D` is 0, mini bars and the percent column are hidden and only tokens are shown.
- "N% in" appears when a bucket has `inTok` and `inTok + (outTok ?? 0) > 0`. It is `inTok / (inTok + (outTok ?? 0))`: the share of that bucket that comes from call inputs.
- Rows with 0 tokens are hidden. Group headers show the group total.
- Percentages across all rows, unattributed included, add up to 100 (largest remainder).
- Expanded rows list `items` (requested with `topItems: 20`) with their tokens. When `count` is greater than the number of items shown, a last line shows `+K more · <tokens>`, where the tokens are the bucket total minus the listed items.

### Keys and loading

- ↑/↓ move the row cursor. The scrollbox keeps the cursor visible. PgUp/PgDn scroll.
- Enter or Space expands or collapses the selected row. Rows without items do not expand.
- ←/→ change the chart mode. `e` exports to a file. `c` copies the export to the clipboard. `r` retries after a load error. Esc closes.
- The dialog opens at once with "Loading…" and fills in when the request returns. After that it updates live (see Live updates).

### Live updates

- `src/tui/usage-store.ts` subscribes with `context.data.on` to `session.step.ended`, `session.compaction.ended`, `session.revert.committed`, `session.model.selected` and `config.updated`. The session events carry `data.sessionID`. `config.updated` applies to every watched session.
- Two kinds of interest, tracked per session:
  - **Dialog open**: refetch after `session.step.ended`, `session.compaction.ended` and `session.revert.committed`.
  - **Footer only**: the footer needs only `compactionTrigger`, which changes with the model, config or compaction, not with each step. Refetch after `session.compaction.ended`, `session.model.selected` and `config.updated`, and once when the footer first shows the session.
- After a relevant event for a watched session, the store waits 500 ms for more events (trailing debounce), then fetches `contextUsage` for that session. At most one request per session is in flight. An event that arrives during a request causes exactly one more fetch after it completes.
- Requests use `topItems: 20` while a dialog for the session is open, and `topItems: 1` otherwise (footer only). The footer uses 1 rather than 0, because it is not confirmed that the server treats 0 as "no items" rather than "default".
- When a session's dialog opens, the store fetches straight away (no debounce).
- A dialog keeps its UI state across updates: chart mode, expanded rows and the cursor are keyed by bucket ID, so they stay put when values or row order change. If the selected row disappears, the cursor moves to the nearest remaining row. Scroll position stays the same.
- While an update request is in flight after the first load, the header shows a muted "updating…". If an update fails or returns an unrecognised shape, the dialog keeps the last good data and adds a muted note: "Last updated <time>; refresh failed". The next event tries again, and so does `r`.
- All subscriptions are removed when the plugin is disposed. A dialog's interest in a session ends when it closes.

### Export

- Requests `contextRaw({ sessionID, includePrompt: false })`.
- Builds `{ exportedAt, usage, raw }` and removes every `text` field. `usage` is the unparsed server `Info` held by the store, not the parsed `Usage`, so fields the plugin does not know survive.
- `e` creates the file with mode `0o600`.
- `e` writes it to `<os.tmpdir()>/opencode-context-<sessionID>-<ISO timestamp>.json` and shows a toast with the path.
- `c` copies the same JSON (compact, not pretty-printed) with `context.renderer.copyToClipboardOSC52(text)`. Before copying, the dialog checks `renderer.isOsc52Supported()`. If OSC 52 is not supported, or the payload is over 100 KB (some terminals and tmux cap OSC 52 payloads), it does not copy and shows a toast suggesting `e`. Otherwise it copies and the toast says "Copied to clipboard. If nothing arrived, use e to save a file", because a `true` return does not prove the terminal accepted the text. If the call returns `false`, an error toast suggests `e`.

## Error handling

| Situation                                                              | Behaviour                                                                                                               |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| No session open                                                        | Alert "Open a session first, then run /context."                                                                        |
| Request fails                                                          | The dialog shows "Couldn't load context usage." `r` retries.                                                            |
| `parseUsage` returns `null`                                            | The dialog shows "Context usage isn't available from this OpenCode version (the experimental API changed)." No numbers. |
| No steps yet                                                           | Header shows `-- / limit`. Chart shows "No steps yet". Setup rows render if present.                                    |
| `limit` missing or 0                                                   | Header shows tokens only, no stacked bar, percentages relative to `measured`.                                           |
| `compactionTrigger` missing                                            | No marker. Pressure `unknown`.                                                                                          |
| Unknown bucket ID                                                      | Row in Session with its raw ID, neutral colour.                                                                         |
| Export: `contextRaw` fails                                             | Write the file with `usage` only and `rawError: <message>`. The toast says the raw part is missing.                     |
| Export: write fails                                                    | Error toast. Nothing else.                                                                                              |
| Copy: OSC 52 unsupported, payload over 100 KB, or call returns `false` | No copy, or a failed copy; toast suggesting `e`.                                                                        |
| `measured` 0 or buckets sum to 0                                       | No stacked bar; mini bars and percentages hidden; tokens shown.                                                         |
| `window.model` missing                                                 | Local model label, else "Current model".                                                                                |
| Live update fails                                                      | Keep the last good data and add the "refresh failed" note (see Live updates).                                           |
| Footer fetch fails or returns an unrecognised shape                    | Footer keeps the local estimate. No toast.                                                                              |

## Footer

- Tokens still come from the latest assistant step in the TUI's local message data, so the footer updates as soon as the step lands, without waiting for a request.
- Threshold: the store keeps `compactionTrigger` per session with a freshness flag.
  - On `session.compaction.ended`, `session.model.selected` or `config.updated`, the session's trigger is marked **stale**, and the store records the event time.
  - A fetch result updates the trigger and clears the flag only if the fetch **started after** the latest invalidating event. Results from older fetches are ignored for the trigger.
  - Fresh trigger → the footer uses it. Stale or missing → the footer uses the local `advice.ts` estimate, as today.
- Behaviour after compaction does not change: the existing rule in `findAssistantUsage` (no assistant usage after the completed compaction → `ctx --`) still decides when tokens are unknown. The trigger source does not affect that.
- The same 80% and 95% bands apply in both cases, as does the `disabled`/`unknown` rule from the Header section. The label text stays the same; only the threshold source changes.
- The footer never makes a request from inside `render`. Rendering registers footer interest for the session in the store. The store fetches it once if it has no entry yet, and after that only after the events listed under Live updates.

## Privacy

Item labels from the server include up to about 48 characters of shell commands, file paths and subagent descriptions. Step `label`s and raw-part `title`/`meta` fields carry similar labels. These appear in the dialog, in the export file and in clipboard copies. The export file is created with mode `0o600`, because `os.tmpdir()` can be a shared `/tmp` on Linux. The export never contains prompt text (`includePrompt: false`, and `text` fields are removed). The README Privacy section must say this. The plugin sends nothing to services other than the connected OpenCode server, and does not collect telemetry.

## Testing

Existing `node --test` setup (`test/*.check.ts`).

- `usage.check.ts`: accepts a recorded 2.6.7 response fixture (recorded once from a live session, labels anonymised). Returns `null` for missing or mistyped required fields. Keeps unknown bucket IDs.
- `layout.check.ts`: grouping and order, unattributed computation and clamping, percentages adding up to 100, stacked-bar widths adding up to exactly `U` (including `Σ buckets > measured` and `measured > limit`), zero denominators (`measured` 0, `inTok + outTok` 0, cache), merged Cache-mode columns, threshold column, merging steps when they don't fit, negative deltas, all three chart modes and their peak labels, cache hit with a zero denominator, "N% in", "+K more" line, hidden zero rows, pressure bands.
- `export.check.ts`: document shape. Uses the unparsed `Info` (unknown fields survive). No `text` field anywhere, including nested ones. The `rawError` path. The size check used for clipboard copies.
- `usage-store.check.ts` (the store takes the fetch function, event subscription and clock as parameters, so it can be tested without OpenCode): debounce collapses bursts into one fetch; at most one request in flight with exactly one follow-up; events for sessions nobody is watching do nothing; `topItems` is 20 while a dialog is open and 1 otherwise; footer-only sessions refetch only on compaction/model/config events and first view; a fetch started before an invalidating event does not freshen the trigger; a failed update keeps the previous value and marks the error; disposal unsubscribes.
- Footer: threshold comes from the server trigger when one is cached and not stale, else from `advice.ts`. Keep the existing `advice` and `footerLabel` tests. Delete tests for removed modules.
- Dialog state: a pure helper re-maps the cursor and expanded set after an update (`layout.check.ts`).
- Install check: add the local checkout to `plugins`, restart, and confirm the TUI part loads with only the `./tui` export (no `"."`), the footer renders and `/context` opens.
- Manual check: open `/context` in the TUI and the native Desktop view on the same idle session. Compare totals, row values and cache hit. Report any mismatch instead of adjusting numbers to fit.

## Release

- Changeset with a **major** bump to 1.0.0. Breaking changes: Desktop part removed, server part and `./rpc` export removed, `/context` now reads OpenCode's experimental context-usage API.
- README: rewrite "What it does" and "How it works" (OpenCode computes the numbers; the API is experimental) and "Privacy" (as above). Remove the Desktop sections and install notes.
- `package.json`: update `exports` (`./tui`, `./package.json`) and `files` (add `tui.ts`), set `@opencode/plugin` devDependency to 2.6.7 and reinstall (the local `node_modules` has a stale 2.4.3), remove `sync-plugin-version` from `version-packages`, update `description` and `keywords` (drop `desktop`, `gui`).
- `pnpm run check` passes.

## Out of scope

- Treemap (the "Context used" block grid in Desktop, where each category is a rectangle sized by its share). The Session and Setup rows show the same information as a list.
