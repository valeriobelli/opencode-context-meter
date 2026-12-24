# TUI Context Usage View — Design

**Status:** Design agreed with the user and revised after three independent reviews. Awaiting user approval of this written spec. Implementation plan not yet written.

## Goal

Bring the native OpenCode Desktop context window view (header with usage and cache hit, stacked bar, "Added over time" chart, Session and Setup & rules breakdown, Raw export) to the TUI `/context` dialog. Remove the plugin's experimental Desktop part, because native Desktop already provides this view.

## User decisions

- Bring: header and stacked bar, Session / Setup & rules split, "Added over time" chart, raw export. Do not add the treemap.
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

These are the endpoints native Desktop uses. The response shape is the same in 2.5.0, 2.6.0 and 2.6.7. The plugin already requires OpenCode 2.6, so the minimum version does not change. On the promise client both methods return the payload directly, not wrapped in `{ data }`.

Relevant fields of `Info`: `throughSeq`, `window { measured, limit, compactionTrigger?, reserve?, model? }` (`model` is `{ id, providerID }`), `cache { last, session }` (each `{ input, cacheRead, cacheWrite }`), `buckets[] { id, tokens, count, items[] { id, label, tokens, inTok?, outTok? }, inTok?, outTok? }`, `steps[] { seq, prompt, cacheRead, delta, primary?, label }`.

The API is marked experimental and can change in any OpenCode release. The plugin validates the response at runtime and shows a clear message when it does not match. It never shows partial or guessed numbers.

## Architecture

| Unit                                                           | Purpose                                                                                                                                                                                                                                                                                                | Depends on                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| `src/core/usage.ts` (new)                                      | `parseUsage(value: unknown): ServerUsage \| null`. Validates the response and returns plugin-owned types. Does not import `@opencode/client`. Keeps unknown bucket IDs.                                                                                                                                | nothing                                    |
| `src/core/distribute.ts` (new, moved from estimate.ts)         | Largest-remainder `distribute(values, total)`.                                                                                                                                                                                                                                                         | nothing                                    |
| `src/core/layout.ts` (new)                                     | Pure functions from `ServerUsage` to display data: header, stacked-bar segments and threshold column, grouped rows with contributors, unattributed row, chart columns for each mode, suggestion, and re-mapping of dialog state after an update. Holds the bucket table (label, group, palette index). | `usage.ts`, `distribute.ts`, `pressure.ts` |
| `src/core/pressure.ts` (new)                                   | `resolvePressure(...)`: the single rule that turns tokens, a server trigger and local config/limits into a pressure (see Pressure). Used by both the header and the footer.                                                                                                                            | `advice.ts`                                |
| `src/core/advice.ts` (changed)                                 | `compactionPressure` gains an optional `threshold` (see Pressure). `compactionBenefit` and `BenefitInput` are deleted, because nothing uses them after the change.                                                                                                                                     | nothing                                    |
| `src/core/footer.ts` (new, from view.ts/report.ts/estimate.ts) | Local usage resolution and the footer label (see Removed).                                                                                                                                                                                                                                             | `pressure.ts`                              |
| `src/core/export.ts` (new)                                     | Builds the export document from the **unparsed** server `Info` and `raw`, strips every `text` field, and builds a safe file name.                                                                                                                                                                      | nothing                                    |
| `src/tui/usage-store.ts` (new)                                 | Per-session state, event subscriptions, debounced and coalesced fetches (see Live updates). Takes the fetch function, the event subscription and a scheduler (`setTimeout`/`clearTimeout`-like) as parameters.                                                                                         | core                                       |
| `src/tui/index.tsx`                                            | Plugin setup, footer slot, `/context` command.                                                                                                                                                                                                                                                         | core                                       |
| `src/tui/dialog.tsx` (new)                                     | The dialog component: rendering, keys, loading and error states, export and copy.                                                                                                                                                                                                                      | core                                       |

Core modules keep importing no packages. The TUI imports only from core.

### Removed

- `src/gui/`, `src/plugin.toml`
- `src/server/` (`index.ts`, `rpc.ts`): the context hook and snapshot RPC are no longer needed.
- `src/core/request.ts`, `src/core/snapshot.ts`
- `src/core/view.ts`, `src/core/report.ts` and `src/core/estimate.ts` are deleted. What is still needed moves:
  - to `footer.ts`, from estimate.ts: `findAssistantUsage`, `promptTokensFromUsage`, and the types `PromptTokens`, `MessageLike`, `AssistantPartLike`, `ToolContentLike`, `FileAttachmentLike` (needed by `ViewMessage`)
  - to `footer.ts`, from view.ts: `resolveUsage` with `describeModel`, `modelLabelFor` and `matchesModelRef`, the types `ModelRefLike`, `ModelInfoLike`, `ViewMessage`, and the `Usage` type **renamed to `LocalUsage`** (to avoid a clash with the server type), `pressureFeedback`, `footerLabel` and its `bar` helper
  - to `footer.ts`, from report.ts: `formatTokens` (the dialog uses it too)
  - to `distribute.ts`, from estimate.ts: `distribute`
  - `footer.ts` exports only what `src/tui` and the tests import. The message-shape types (`MessageLike`, `AssistantPartLike`, `ToolContentLike`, `FileAttachmentLike`, `PromptTokens`) stay module-private, so fallow does not report unused exports.
  - `DIALOG_TITLE` ("Context composition (estimated)") is replaced by `DIALOG_TITLE = 'Context usage'` in `src/tui/dialog.tsx`. The "open a session first" alert in `index.tsx` imports it from there.
  - `meter()` is replaced by `footerState(local: LocalUsage, config, trigger?)`. It keeps the guards `estimateComposition` had: tokens must be finite and non-negative and are rounded; the percent is computed only when the limit is defined, finite and greater than 0. It gets its pressure from `resolvePressure`. `footerLabel` takes `{ promptTokens, contextPercent }` instead of a `CompositionEstimate`.
  - Explicitly removed (Desktop-only): `fallbackModelRef`, `sessionUsageMessages`, `SessionUsageLike`, `loadReport`, `nextReportRequest`, `settleReport`, `reportPanel`, `pageMarkdown`, `categoryRows`, `rankContributors` and all composition estimation.
- Tests: the footer tests in `test/view.check.ts` move to `test/footer.check.ts`, adapted to the new signatures. The `findAssistantUsage` compaction-boundary tests and the `promptTokensFromUsage` tests in `test/estimate.check.ts` also move to `footer.check.ts` before that file is deleted. Tests for `fallbackModelRef`, `sessionUsageMessages` and the report functions are deleted, as are `test/estimate.check.ts`, `test/report.check.ts`, `test/request.check.ts`, `test/manifest.check.ts`, and the `compactionBenefit` tests in `test/advice.check.ts`. The `distribute` tests (if any) move with it. Also delete `scripts/sync-plugin-version.ts`.
- Config that points at removed parts:
  - `oxlint.config.ts`: the `src/server/**` and `src/gui/**` overrides, and the TUI rule that allows `../server/rpc`. The TUI rule then allows only `../core/*`.
  - `.fallowrc.jsonc`: the `src/gui/init.ts` entry and `ignoreDependencies: @opencode/ui`
  - `package.json` `typecheck`: drop `tsc --noEmit -p src/gui`. `tsconfig.json`: drop `exclude: src/gui`.
  - `.changeset/opencode-2-6-desktop-plugin.md`: delete it. It announces the Desktop part, and the same release now removes it.
  - `src/locales/en.json`: nothing references it; delete it.
  - `.fallow-health.json`: it still targets removed files (for example `src/estimate.ts`). Regenerate the baseline after the removals.
  - `.github/workflows/release.yml` runs `version-packages`; it keeps working once the script drops the sync step. No other workflow references removed paths.
- Package exports `"."` (the server entry), `./gui-experimental` and `./rpc`. Only `./tui` and `./package.json` remain, and the root `tui.ts` stays. How OpenCode 2.6 resolves `"."` is not confirmed, so the install check (see Testing) confirms that the TUI part loads and no server part is expected.

### Bucket table

Labels match native Desktop.

| Group         | Bucket ID → label                                                                                                                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session       | `shell` → Shell, `codemode` → Code Mode, `files` → Files, `reasoning` → Thinking, `chat` → Messages, `agents` → Subagents, `media` → Media, `compaction` → Compaction summary, `notices` → Notices |
| Setup & rules | `skills` → Skills, `cm_catalog` → Tool catalog, `agents_local` → AGENTS.md (N dirs), `mcp` → MCP instructions, `baseline` → System, `agents_global` → AGENTS.md (global), then Unattributed        |

- "N dirs" is the `agents_local` bucket's `count`.
- Unattributed = `max(0, window.measured − Σ bucket tokens)`. It is always the last row of Setup & rules.
- An unknown bucket ID is shown in Session under its raw ID, in `theme.text.muted`.
- Each known bucket has a fixed index into `theme.categorical` (a list of `HueScale`s), wrapped by the palette length. The colour is step `500` of that scale (`theme.categorical[i % n][500]`). If the palette is empty, all buckets use `theme.text.muted`.

## Pressure

One rule, `resolvePressure`, used by both the header and the footer, so they always pick the threshold the same way.

- A trigger is **valid** only when it is a finite number greater than 0. Anything else counts as absent.
- `compactionPressure` in `advice.ts` gains an optional `threshold: number`. When it is given and valid, the function skips the config-loaded and limits checks and computes `percent = tokens / threshold × 100` and the status from it with the existing bands (below 80% low, 80% to below 95% warning, 95% and above urgent). If the tokens are invalid (not finite or negative), it returns `{ status: "unknown", threshold }`, as the existing path does. When `threshold` is not given, behaviour is unchanged.
- `resolvePressure({ tokens, trigger, config, limits })`, in order:
  1. Local config has loaded and has auto-compaction off (`auto === false`) → `disabled`. An explicit user setting wins.
  2. A valid trigger is supplied by the caller → `compactionPressure` with `threshold: trigger`, even if the local config has not loaded or the local limits are missing.
  3. Otherwise → `compactionPressure` with the local estimate, as today (`unknown` when the config or limits are not available).
- **Which trigger each caller supplies:**
  - **Header and bar marker:** the `compactionTrigger` of the `Info` the dialog is rendering, always. It belongs to the same snapshot as `measured`, so the header and the marker never use different thresholds in one frame. Freshness does not apply to the dialog.
  - **Footer:** the store's trigger, only when it is fresh (see Trigger freshness). Otherwise none, so rule 3 applies.
- The server sends `compactionTrigger` and `reserve` as separate fields, so the trigger is the point where compaction fires after the reserve, like the local threshold (`window − reserve`). Taking 80% and 95% of it therefore keeps today's meaning. The manual check confirms this.
- The manual check (see Testing) confirms that the server omits `compactionTrigger` when auto-compaction is off. If it does not, rule 1 still keeps the result correct.
- Known difference: the header uses `window.measured` as tokens, the footer the latest local step. Right after a step, the footer updates at once and the dialog follows after its refetch (500 ms debounce plus the request). While an invalidating event is unanswered, the footer falls back to the local estimate while the dialog still shows the trigger of its last snapshot; both converge after the next fetch.

### Trigger freshness

- The store keeps, per watched session, `{ generation, trigger, limit, epoch, triggerEpoch, lastFetchFailed }`. `epoch` is a counter. `generation` is a store-wide increasing number assigned when the entry is created, so a re-created entry for the same session never matches an older one.
- Invalidating events increment `epoch`: `session.compaction.ended`, `session.model.selected`, `config.updated` (every watched session), and the **first** `session.step.ended` after a `session.model.selected` (in case the server derives the trigger from the last step's model).
- Each fetch records the entry `generation` and the `epoch` at the moment it starts. A result whose `generation` no longer matches the session's current entry (or whose entry is gone) is dropped entirely. Otherwise it sets `trigger`, `limit` and `triggerEpoch = startEpoch` only if `startEpoch === epoch` when the result arrives. Otherwise the result's trigger is ignored (the dialog may still render the result; see Live updates).
- The trigger is **fresh** when `triggerEpoch === epoch` and the stored trigger is valid.
- **Retry while missing:** while a watched session has no fresh valid trigger, or its last fetch failed (`lastFetchFailed`), `session.step.ended` is also a refetch event for footer interest (debounced as usual). Once a fresh valid trigger is stored, ordinary steps stop causing footer fetches. This way a failed first fetch, or a new session whose first response has no trigger, recovers on the next step.
- When the trigger is fresh, the footer also uses the server's `limit` for its percent instead of the local model's `limit.context`, so footer and header percent agree.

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
- `measured / limit` and `round(measured / limit × 100)%`. `limit` is required by the type; if it is 0, show tokens only.
- Cache hit = `cache.session.cacheRead / (cache.session.input + cache.session.cacheRead + cache.session.cacheWrite)`, one decimal place. If the denominator is 0, show `Cache hit --`. The manual check compares this with native Desktop; if Desktop uses `cache.last`, switch to it.
- Pressure from `resolvePressure` with `tokens = window.measured` (see Pressure).
- At warning or urgent, one suggestion line names the largest Session bucket, for example: "Shell is the largest share of the session; compaction would summarise it."
- While the session is running, a muted note says the values are as of step `#throughSeq`.

### Stacked bar

- Full dialog inner width `W`. The used part of the bar is `U = round(W × min(measured, limit) / limit)` columns.
- The used part is split among the visible rows (buckets plus unattributed) in proportion to their tokens, in row order (Session, then Setup & rules, each sorted by tokens), using `distribute`. The segments always add up to exactly `U`. This holds when `Σ buckets > measured` (unattributed is 0) and when `measured > limit` (the bar is full).
- The unused track is drawn in `theme.text.faint`.
- `│` marks the `compactionTrigger / limit` column, with the label `compaction <tokens>` below it. No trigger → no marker.
- `limit` 0, or `measured` 0 → no bar.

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
- The denominator for mini bars and percentages is `D = max(measured, Σ bucket tokens)`. Rows (unattributed included) add up to exactly `D`, so percentages add up to 100 (via `distribute`). If `D` is 0, mini bars and the percent column are hidden and only tokens are shown.
- "N% in" appears when a bucket has `inTok` and `inTok + (outTok ?? 0) > 0`. It is `inTok / (inTok + (outTok ?? 0))`: the share of that bucket that comes from call inputs.
- Rows with 0 tokens are hidden. Group headers show the group total.
- Expanded rows list `items` with their tokens. When `count` is greater than the number of items shown, a last line shows `+K more · <tokens>`, where the tokens are the bucket total minus the listed items.

### Keys and loading

- ↑/↓ move the row cursor. The scrollbox keeps the cursor visible. PgUp/PgDn scroll.
- Enter or Space expands or collapses the selected row. Rows without items do not expand.
- ←/→ change the chart mode. `e` exports to a file. `c` copies the export to the clipboard. `r` retries after a load error. Esc closes.
- Opening the dialog: if the store holds a dialog-grade result (fetched with `topItems: 20`) for the session, the dialog shows it at once, with "updating…" while the open-triggered fetch runs. Otherwise it shows "Loading…" until the first dialog-grade result arrives.

### Live updates

- `src/tui/usage-store.ts` subscribes once, with `context.data.on`, to `session.step.ended`, `session.compaction.ended`, `session.revert.committed`, `session.model.selected` and `config.updated`. The session events carry `data.sessionID`. `config.updated` applies to every watched session.
- Interest, tracked per session. A session with both kinds uses the union of their events.
  - **Dialog**: registered when the dialog opens and removed in the dialog's `onClose` (`dialog.show(render, onClose)`). Refetch after `session.step.ended`, `session.compaction.ended` and `session.revert.committed`.
  - **Footer**: registered from a reactive effect, not from the body of `render`. Inside the slot's `render`, `createEffect(on(() => input.sessionID, (id) => { if (id) onCleanup(store.watchFooter(id)) }))`. When the session ID changes, or the footer unmounts (for example when the home screen replaces the session prompt), Solid runs the cleanup, which releases the interest. Refetch after the events listed under Trigger freshness. The first registration for a session with no entry fetches immediately (no debounce).
- Interest is **reference-counted** per session and kind (`watchFooter` and `watchDialog` each return a release function). Several mounted footers, or a footer and a dialog on the same session, are fine. An entry is deleted only when its total count reaches 0, so it is never deleted while a dialog for that session is open.
- A session whose interest count reaches 0 is deleted from the store, including its stored results. Footer-only sessions keep only `{ trigger, limit, epoch, triggerEpoch }`, never the full `Info`. Dialog sessions also keep the latest parsed `ServerUsage` and the unparsed `Info` (for export).
- Fetch scheduling, per session:
  - After a relevant event, wait 500 ms for more events (trailing debounce), then fetch.
  - At most one request in flight. An event, or a dialog opening, during a request schedules exactly one follow-up after it completes.
  - Opening the dialog fetches without the debounce (or, if a request is in flight, schedules the follow-up).
  - `topItems` is decided when a request starts: 20 if a dialog is open for the session, 1 otherwise. A dialog that opens while a `topItems: 1` request runs gets its data from the follow-up request. The footer uses 1 rather than 0, because it is not confirmed that the server treats 0 as "no items". A result fetched with `topItems: 1` is used only for the trigger and limit. It never fills the dialog's rows, so the dialog never shows truncated item lists.
- Results that arrive after the session's entry was deleted or re-created (generation mismatch), or after dispose, are dropped.
- A dialog keeps its UI state across updates: chart mode, expanded rows and the cursor are keyed by bucket ID, so they stay put when values or row order change. If the selected row disappears, the cursor moves to the nearest remaining row. Scroll position stays the same.
- While an update request runs after the first load, the header shows a muted "updating…". If an update fails or returns an unrecognised shape, the dialog keeps the last good data and adds a muted note: "Last updated <local time>; refresh failed". The next event tries again, and so does `r`.
- On plugin dispose: unsubscribe all events, clear every pending debounce timer, and mark the store disposed so in-flight results are dropped.

### Export

- Requests `contextRaw({ sessionID, includePrompt: false })`.
- Builds `{ exportedAt, usage, raw }`, where `exportedAt` is an ISO 8601 UTC string (`new Date().toISOString()`), and removes every property named `text` at any depth, in objects and inside arrays. `usage` is the unparsed server `Info` held by the store, not the parsed `ServerUsage`, so fields the plugin does not know survive.
- File name: `opencode-context-<id>-<stamp>.json` in `os.tmpdir()`, where `<id>` is the session ID with every character outside `[A-Za-z0-9_-]` replaced by `_`, and `<stamp>` is the UTC time as `YYYYMMDDTHHMMSSmmmZ` (with milliseconds; no `:` or `.`, valid on every platform). If the file already exists (`EEXIST`), it retries once with a `-1` suffix before the extension; a second failure is an error toast.
- `e` creates the file with flags `wx` and mode `0o600` (it fails rather than following an existing file or symlink in a shared `/tmp`) and shows a toast with the path.
- `c` copies the same JSON (compact) with `context.renderer.copyToClipboardOSC52(text)`. Before copying, the dialog checks `renderer.isOsc52Supported()`. If OSC 52 is not supported, or the payload is over 100 KB (some terminals and tmux cap OSC 52 payloads), it does not copy and shows a toast suggesting `e`. Otherwise it copies and the toast says "Copied to clipboard. If nothing arrived, use e to save a file", because a `true` return does not prove the terminal accepted the text. If the call returns `false`, an error toast suggests `e`.

## Error handling

| Situation                                                              | Behaviour                                                                                                               |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| No session open                                                        | Alert "Open a session first, then run /context."                                                                        |
| First request fails                                                    | The dialog shows "Couldn't load context usage." `r` retries.                                                            |
| `parseUsage` returns `null`                                            | The dialog shows "Context usage isn't available from this OpenCode version (the experimental API changed)." No numbers. |
| No steps yet                                                           | Header shows `-- / limit`. Chart shows "No steps yet". Setup rows render if present.                                    |
| `limit` 0                                                              | Header shows tokens only, no stacked bar. Rows still use `D`.                                                           |
| `measured` 0 and buckets sum to 0                                      | No stacked bar; mini bars and percentages hidden; tokens shown.                                                         |
| `compactionTrigger` missing                                            | No marker. Pressure from `resolvePressure` (`disabled`, the local estimate, or `unknown`).                              |
| `window.model` missing                                                 | Local model label, else "Current model".                                                                                |
| Unknown bucket ID                                                      | Row in Session with its raw ID, muted colour.                                                                           |
| Empty `theme.categorical`                                              | All buckets muted.                                                                                                      |
| Live update fails                                                      | Keep the last good data and add the "refresh failed" note.                                                              |
| Footer fetch fails or returns an unrecognised shape                    | Trigger stays stale or missing; the footer uses the local estimate. No toast.                                           |
| Export: `contextRaw` fails                                             | Write the file with `usage` only and `rawError: <message>`. The toast says the raw part is missing.                     |
| Export: write fails (including an existing file)                       | Error toast. Nothing else.                                                                                              |
| Copy: OSC 52 unsupported, payload over 100 KB, or call returns `false` | No copy, or a failed copy; toast suggesting `e`.                                                                        |

## Footer

- Tokens still come from the latest assistant step in the TUI's local message data, so the footer updates as soon as the step lands, without waiting for a request.
- Pressure from `resolvePressure` with the local tokens and the store's trigger for the session (see Pressure). With a fresh trigger, the percent uses the server `limit`.
- Behaviour after compaction does not change: the existing rule in `findAssistantUsage` (no assistant usage after the completed compaction → `ctx --`) still decides when tokens are unknown.
- The label text and colours stay the same; only the threshold and limit sources change.
- The footer never makes a request from inside the body of `render`. A reactive effect registers and releases footer interest (see Live updates).

## Privacy

Item labels from the server include up to about 48 characters of shell commands, file paths and subagent descriptions. Step `label`s and raw-part `title`/`meta` fields carry similar labels. These appear in the dialog, in the export file and in clipboard copies. The export file is created with mode `0o600` and flag `wx`, because `os.tmpdir()` can be a shared `/tmp` on Linux. The export never contains prompt text (`includePrompt: false`, and `text` fields are removed). The manual check confirms that `raw.parts[].wire` carries only a slot identifier, not prompt text; if it carries text, it is removed too. The README Privacy section must say all this. The plugin sends nothing to services other than the connected OpenCode server, and does not collect telemetry.

## Testing

Existing `node --test` setup (`test/*.check.ts`).

- `usage.check.ts`: accepts a recorded 2.6.7 response fixture (recorded once from a live session, labels anonymised). Returns `null` for missing or mistyped required fields. Keeps unknown bucket IDs.
- `layout.check.ts`: grouping and order; unattributed computation and clamping; percentages adding up to 100; stacked-bar widths adding up to exactly `U` (including `Σ buckets > measured` and `measured > limit`); zero denominators (`D` 0, `inTok + outTok` 0, cache); merged Cache-mode columns; threshold column; merging steps when they don't fit; negative deltas; all three chart modes and their peak labels; "N% in"; "+K more" line; hidden zero rows; empty palette; dialog-state re-mapping after an update.
- `pressure.check.ts` and `advice.check.ts`: `compactionPressure` with a `threshold` and no config or limits; invalid tokens with a `threshold`; invalid triggers (0, negative, `NaN`, `Infinity`) treated as absent; `resolvePressure` precedence (explicit `auto: false` beats a server trigger; a fresh trigger beats the local estimate; a stale trigger falls back to the local estimate); config not loaded yet plus a fresh trigger.
- `export.check.ts`: document shape; uses the unparsed `Info` (unknown fields survive); no `text` field at any depth; the `rawError` path; the clipboard size check; file name sanitising (unsafe session ID characters, timestamp format).
- `usage-store.check.ts` (fake fetch, fake event source, fake scheduler): debounce collapses bursts into one fetch; one request in flight with exactly one follow-up; a dialog opening during a footer fetch gets a follow-up with `topItems: 20`; `topItems: 1` results never fill dialog rows; events for unwatched sessions do nothing; footer interest is reference-counted and released on cleanup (session change and unmount), and the entry is deleted only when every count is 0; an entry is never deleted while a dialog for the session is open; a result for a deleted and re-created entry (A → B → A while a fetch for A runs) is dropped by the generation check; the first footer registration fetches immediately; while the trigger is missing or the last fetch failed, `session.step.ended` triggers a footer refetch, and stops doing so once a fresh trigger is stored; closing the dialog removes dialog interest and stored results; the epoch rule (a fetch started before an invalidating event does not freshen the trigger; the first step after a model switch invalidates); a failed update keeps the previous value and marks the error; results after interest removal or dispose are dropped; dispose unsubscribes and clears timers.
- `footer.check.ts`: the moved footer tests, including the `findAssistantUsage` compaction-boundary and `promptTokensFromUsage` tests from `estimate.check.ts`; `footerState` guards (non-finite and negative tokens, limit 0 or missing); server `limit` used when the trigger is fresh.
- Install check: add the local checkout to `plugins`, restart, and confirm the TUI part loads with only the `./tui` export (no `"."`), the footer renders and `/context` opens.
- Manual check, on the same idle session in the TUI and native Desktop: compare totals, row values and cache hit; compare `compactionTrigger` with the local `window − reserve` to confirm the trigger already excludes the reserve; confirm whether the server omits `compactionTrigger` with auto-compaction off; switch models and confirm the footer's trigger follows the new model after the next step; export and confirm no prompt text in `wire` or anywhere else. Report any mismatch instead of adjusting numbers to fit.

## Release

- Changeset with a **major** bump to 1.0.0. Breaking changes: Desktop part removed, server part and the `"."`/`./rpc`/`./gui-experimental` exports removed, `/context` now reads OpenCode's experimental context-usage API.
- README: rewrite "What it does" and "How it works" (OpenCode computes the numbers; the API is experimental), "Privacy" (as above) and the Development section. Remove the Desktop sections and install notes.
- `package.json`: update `exports` (`./tui`, `./package.json`) and `files` (add `tui.ts`), set `@opencode/plugin` devDependency to 2.6.7 and reinstall (the local `node_modules` has a stale 2.4.3), remove `sync-plugin-version` from `version-packages`, update `description` and `keywords` (drop `desktop`, `gui`).
- `pnpm run check` passes.

## Implementation order

One plan, in four milestones, each ending with `pnpm run check` passing:

1. Removals, `footer.ts`, `distribute.ts` and `pressure.ts` (with the `advice.ts` change), The old dialog depends on removed code, so until milestone 3 `/context` shows an alert: "The context view is being rebuilt in this version." These intermediate commits stay on the feature branch and are never released.
2. `usage-store.ts` and trigger freshness, wired to the footer.
3. `usage.ts`, `layout.ts` and the new dialog with live updates.
4. Export and copy, README, changeset, install check and manual check.

If the plan grows beyond one review cycle, split it after milestone 2.

## Out of scope

- Treemap (the "Context used" block grid in Desktop). Decided: not added. The Session and Setup rows show the same information as a list.
