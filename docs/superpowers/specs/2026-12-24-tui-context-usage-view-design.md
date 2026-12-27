# TUI Context Usage View — Design

**Status:** Design agreed with the user and revised after four independent review rounds (the last one split into five scoped reviewers and a falsifier). Awaiting user approval of this written spec. Implementation plan not yet written.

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
- Where the TUI shows the same numbers as native Desktop, it follows Desktop's rules (chart scaling, step labels, row scaling), so the two views agree.

## Data source

The TUI plugin context exposes `client: OpenCodeClient`. Since OpenCode 2.5.0, that client provides:

- `client.experimental.session.contextUsage({ sessionID, topItems?, includeText? })` → `SessionContextUsage.Info`
- `client.experimental.session.contextRaw({ sessionID, includePrompt? })` → `SessionContextUsage.RawInfo`

These are the endpoints native Desktop uses. The response shape is the same in 2.5.0, 2.6.0 and 2.6.7. On the promise client both methods return the payload directly, not wrapped in `{ data }`. The client does not validate the response against a schema; it parses JSON and returns it, so a changed shape reaches `parseUsage`.

The server accepts `topItems` from 1 to 50. The plugin never sets `includeText` or `includePrompt`, so it does not request full prompt text. Labels still carry text from the conversation (see Privacy).

**Minimum OpenCode version:** OpenCode 2.6.4 or later, unchanged from 0.4.0 (released after this spec was first written), which already required it.

Relevant fields of `Info`: `throughSeq`, `window { measured, limit, compactionTrigger?, reserve?, model? }` (`model` is `{ id, providerID }`), `cache { last, session }` (each `{ input, cacheRead, cacheWrite }`), `buckets[] { id, tokens, count, items[] { id, label, tokens, inTok?, outTok? }, inTok?, outTok? }`, `steps[] { seq, prompt, cacheRead, delta, primary?, label }`.

Server facts the design relies on (from the OpenCode 2.6.7 source):

- `window.limit` is `min(input limit, context limit)` of the model of the session's last assistant message, or 0 when the server does not know the model.
- `compactionTrigger` is computed from the limit and the compaction `buffer` only. It is sent even when auto-compaction is off, and is capped at `limit`.
- `steps[].seq` and `throughSeq` are message sequence numbers, not step counts.
- The first step after a compaction or a model switch has `delta` equal to its whole prompt. `delta` is negative when the prompt shrank for the same model (for example, dropped thinking).
- `steps[]` holds at most the last 200 steps.

The API is marked experimental and can change in any OpenCode release. The plugin validates the response at runtime and shows a clear message when it does not match. It never shows partial or guessed numbers.

## Architecture

| Unit                                                           | Purpose                                                                                                                                                                                                                                                                 | Depends on                                                               |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `src/core/usage.ts` (new)                                      | `parseUsage(value: unknown): ServerUsage \| null` (see Parsing rules). Plugin-owned types; does not import `@opencode/client`.                                                                                                                                          | nothing                                                                  |
| `src/core/distribute.ts` (new, moved from estimate.ts)         | Largest-remainder `distribute(values, total)`.                                                                                                                                                                                                                          | nothing                                                                  |
| `src/core/layout.ts` (new)                                     | Pure functions from `ServerUsage` to display data: header, stacked-bar segments and marker, grouped rows with contributors, unattributed row, chart columns for each mode, suggestion, and re-mapping of dialog state after an update. Holds the bucket table.          | `usage.ts`, `distribute.ts`, `pressure.ts`, `footer.ts` (`formatTokens`) |
| `src/core/pressure.ts` (new)                                   | `resolvePressure(...)`, the single rule both the header and the footer use (see Pressure).                                                                                                                                                                              | `advice.ts`                                                              |
| `src/core/advice.ts` (changed)                                 | `compactionPressure` gains an optional `threshold` (see Pressure). `compactionBenefit` and `BenefitInput` are deleted.                                                                                                                                                  | nothing                                                                  |
| `src/core/footer.ts` (new, from view.ts/report.ts/estimate.ts) | Local usage resolution and the footer label (see Removed).                                                                                                                                                                                                              | `pressure.ts`                                                            |
| `src/core/export.ts` (new)                                     | Builds the export document, the file name (with an optional retry suffix) and the clipboard size check. Pure; does no I/O.                                                                                                                                              | nothing                                                                  |
| `src/tui/usage-store.ts` (new)                                 | Per-session state, event subscriptions, debounced and coalesced fetches, and a read API with change notification (see Live updates). Framework-free: takes the fetch function, the event subscription and a scheduler (`setTimeout`/`clearTimeout`-like) as parameters. | core                                                                     |
| `src/tui/index.tsx`                                            | Plugin setup, footer slot, `/context` command, the Solid bridge to the store.                                                                                                                                                                                           | core, `./dialog`, `./usage-store`                                        |
| `src/tui/dialog.tsx` (new)                                     | The dialog component: rendering, keys, loading and error states, export file writing (`node:fs`, `node:os`) and copy. Starts with the `@jsxImportSource @opentui/solid` pragma like `index.tsx`.                                                                        | core, `./usage-store`                                                    |

Core modules import no packages and no `node:` modules (the existing oxlint rule). Of parent-relative imports, `src/tui` may import only `../core/**`.

### Removed

- `src/gui/`, `src/plugin.toml`
- `src/server/` (`index.ts`, `rpc.ts`): the context hook and snapshot RPC are no longer needed.
- `src/core/request.ts`, `src/core/snapshot.ts`
- `src/core/view.ts`, `src/core/report.ts` and `src/core/estimate.ts` are deleted. What is still needed moves:
  - to `footer.ts`, from estimate.ts: `findAssistantUsage`, `promptTokensFromUsage`, and the type `PromptTokens` (`ViewMessage` keeps only the fields the footer reads)
  - to `footer.ts`, from view.ts: `resolveUsage` with `describeModel`, `modelLabelFor` and `matchesModelRef`, the types `ModelRefLike`, `ModelInfoLike`, `ViewMessage`, and the `Usage` type **renamed to `LocalUsage`**, `pressureFeedback`, `footerLabel` and its `bar` helper
  - to `footer.ts`, from report.ts: `formatTokens`. It is exported only from milestone 3, when `layout.ts` first imports it (an unused export fails fallow).
  - to `distribute.ts`, from estimate.ts: `distribute`, with a new `test/distribute.check.ts` (it had no tests; without them fallow flags it).
  - `footer.ts` exports only what `src/tui` and the tests import. The message-shape types stay module-private.
  - `meter()` is replaced by `footerState(local: LocalUsage, config, server?)`, where `server` is the store's footer view (see Footer). It keeps the guards `estimateComposition` had: tokens must be finite and non-negative and are rounded; the percent is computed only when the limit is defined, finite and greater than 0. `footerLabel` takes `{ promptTokens, contextPercent }` instead of a `CompositionEstimate`.
  - `DIALOG_TITLE` ("Context composition (estimated)") is replaced by `DIALOG_TITLE = 'Context usage'` in `src/tui/dialog.tsx`. The "open a session first" alert in `index.tsx` imports it from there.
  - Explicitly removed (Desktop-only or report-only): `fallbackModelRef`, `sessionUsageMessages`, `SessionUsageLike`, `loadReport`, `nextReportRequest`, `settleReport`, `reportPanel`, `pageMarkdown`, `categoryRows`, `rankContributors`, `REPORT_TABS`, the `Report*` and `LoadedReport` types, and all composition estimation (`estimateComposition`, `contextComposition`, `collectMessage*`, `promptMessages`, `snapshotMatchesUsage`, `reportCategoryTabs`, `CategoryEstimate`, `CompositionEstimate`, `Contributor`).
- Tests: the footer tests in `test/view.check.ts` move to `test/footer.check.ts`, adapted to the new signatures. The `findAssistantUsage` compaction-boundary tests and the `promptTokensFromUsage` tests in `test/estimate.check.ts` also move to `footer.check.ts`. Then delete `test/view.check.ts`, `test/estimate.check.ts`, `test/report.check.ts`, `test/request.check.ts`, `test/manifest.check.ts`, and the `compactionBenefit` tests in `test/advice.check.ts`. Delete `scripts/sync-plugin-version.ts`.
- Config that points at removed parts:
  - `oxlint.config.ts`: remove the `src/server/**` and `src/gui/**` overrides. The TUI rule's restricted-import pattern becomes exactly `group: ['../**', '!../core/**']`. Do not use a lookahead regex (oxlint ignores it silently) or `'../*'` (`*` does not cross `/`). Verify with a probe import of `../server/rpc`, which must be reported.
  - `.fallowrc.jsonc`: remove the `src/gui/init.ts` entry and `ignoreDependencies: @opencode/ui`.
  - `.fallow-health.json`: after the removals, delete the baseline (or empty it) instead of regenerating it. Regenerating under `--baseline-mode identity` would absorb new findings. Fix any new finding instead; for example, put the `threshold` branch of `compactionPressure` in a helper so cognitive complexity stays within the limit.
  - `package.json` `typecheck`: drop `tsc --noEmit -p src/gui`. `tsconfig.json`: drop `exclude: src/gui`.
  - `.changeset/opencode-2-6-desktop-plugin.md`: delete it. Its OpenCode 2.6 requirement moves into the new major changeset (see Release).
  - `src/locales/en.json`: nothing references it; delete it.
  - `.github/workflows/release.yml`: remove the `pnpm run build` step (line 77). The `build` script no longer exists, so the release would fail before publishing. `version-packages` keeps working once it drops the sync step.
- Package exports `"."` (the server entry), `./gui-experimental` and `./rpc`. Only `./tui` and `./package.json` remain, and the root `tui.ts` stays. How OpenCode resolves a package without `"."` is not confirmed, so the install check (see Testing) installs a packed tarball, not only a local checkout.

### Bucket table

Labels match native Desktop. The palette index is the position in this table, counting from 0 (Shell 0 … Notices 8, Skills 9 … AGENTS.md (global) 14).

| Group         | Bucket ID → label                                                                                                                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session       | `shell` → Shell, `codemode` → Code Mode, `files` → Files, `reasoning` → Thinking, `chat` → Messages, `agents` → Subagents, `media` → Media, `compaction` → Compaction summary, `notices` → Notices |
| Setup & rules | `skills` → Skills, `cm_catalog` → Tool catalog, `agents_local` → AGENTS.md (N dirs), `mcp` → MCP instructions, `baseline` → System, `agents_global` → AGENTS.md (global), then Unattributed        |

- "N dirs" is the `agents_local` bucket's `count`.
- Colour: `theme.categorical[index % n][500]`. If the palette is empty, every bucket uses `theme.text.muted`.
- Unattributed uses `theme.text.faint`, in the bar and in its mini bar.
- An unknown bucket ID is shown in Session under its raw ID, in `theme.text.muted`.

## Parsing rules

`parseUsage` returns `null` when any of these fail, so every implementation accepts and rejects the same inputs:

- Required: only the non-optional fields listed under Data source. All other fields are ignored (not validated, not rejected).
- `tokens`, `count`, `measured`, `limit`, `prompt`, `cacheRead`, `input`, `cacheWrite`, `inTok`, `outTok`, `seq` and `throughSeq` must be non-negative integers. `delta` must be a finite integer and may be negative. `compactionTrigger` and `reserve`, when present, must be non-negative integers.
- `id`, `label` and `primary` must be strings. `model`, when present, must have string `id` and `providerID`.
- A present but mistyped optional field (for example `inTok: "5"`) → `null`.
- Duplicate bucket IDs → `null` (UI state is keyed by bucket ID).
- Unknown bucket IDs and unknown `primary` values are kept.

Valid but odd values are handled by the layout rules: `measured > limit`, Σ buckets ≠ measured, an empty `buckets` array, an empty `steps` array.

## Pressure

One rule, `resolvePressure`, used by both the header and the footer.

- A trigger is **valid** only when it is a finite number greater than 0.
- `compactionPressure` in `advice.ts` gains an optional `threshold`. When it is valid, only two checks run: `auto === false` → `disabled`, and invalid tokens → `{ status: "unknown", threshold }`. The config-loaded, `auto`-type, `buffer` and limits checks are skipped, and `percent = tokens / threshold × 100` gives the status with the existing bands (below 80% low, 80% to below 95% warning, 95% and above urgent). An invalid `threshold` is treated as not given, and behaviour is unchanged.
- `resolvePressure({ tokens, trigger, config, limits })`, in order:
  1. Local config has loaded and has `auto === false` → `disabled`. An explicit user setting wins. (The server sends a trigger even with auto off, so this rule is what makes `disabled` appear.)
  2. A valid trigger is supplied by the caller → `compactionPressure` with `threshold: trigger`, even if the local config has not loaded or the local limits are missing.
  3. Otherwise → `compactionPressure` with the local estimate, as today (`unknown` when the config or limits are not available).
- **Which trigger each caller supplies:**
  - **Header and bar marker:** the `compactionTrigger` of the `Info` the dialog renders, always. It belongs to the same snapshot as `measured`, so the header and the marker never use different thresholds.
  - **Footer:** the store's trigger, only when it is fresh (see Trigger freshness). Otherwise none, so rule 3 applies.
- The trigger already excludes the reserve, like the local threshold (`window − reserve`), so the 80% and 95% bands keep today's meaning.

### Trigger freshness (footer)

- Per watched session the store keeps `{ generation, epoch, trigger, limit, model, triggerEpoch, settled, lastFetchFailed }`. `epoch` is a counter. `generation` is a store-wide increasing number assigned when the entry is created.
- Invalidating events increment `epoch`: `session.compaction.ended`, `session.model.selected`, `session.revert.committed`, `session.moved` (for that session; `/cd` keeps the session ID, but the new directory's config and models can change the trigger and limit) and `config.updated` (every watched session).
- Each fetch records the entry's `generation` and `epoch` when it starts. A result whose `generation` no longer matches the session's current entry, or whose entry is gone, is dropped and schedules nothing. Otherwise, if `startEpoch === epoch` when it arrives, it sets `trigger`, `limit`, `model` (from `window.model`), `triggerEpoch = startEpoch` and `settled` (below). If the epochs differ, its trigger data is ignored.
- **Model match:** the server derives the trigger and limit from the model of the session's last assistant message. An agent switch or a revert can change that model without `session.model.selected`. `session.step.ended` carries no model, so `index.tsx` reads the step's assistant message with `data.session.message.get(sessionID, assistantMessageID)` and passes its model with the event; the store records it as the local model before deciding on a refetch, because the footer may re-render after the event. The footer also passes the model of its own latest assistant step (from `resolveUsage`) to the store's read API, and the trigger counts only if the stored `model` matches it. Before the session has any assistant step there is nothing to compare, and the trigger counts if present.
- The trigger is **fresh** when `triggerEpoch === epoch`, the stored trigger is valid, and the model matches.
- **Settled:** a result with `window.model` present is settled: the server knows the model, and its trigger (or `limit: 0`, which gives no valid trigger) is its final answer for that model. A result without `window.model` (no assistant message yet) is not settled.
- **Retry on step:** `session.step.ended` is a footer refetch event (debounced) while the entry is not fresh because it is not settled, its last fetch failed, or its model does not match the latest local step's model. Once the entry is fresh, or settled with a matching model, ordinary steps stop causing footer fetches. This recovers a failed first fetch, a new session's first response, a model change made by an agent switch or a revert, and a switch made mid-step.

## Dialog

One scrolling page in a large, centred dialog. Widths adapt to `renderer.width`. The mockup is approximate; numbers use `formatTokens` (for example `196.0k`).

```
Context · anthropic/claude-opus-5-5
45% · 196.0k / 432.0k · Cache hit 95.65% · Pressure low
████████▓▓▓▓▓▒▒▒▒▒░░░░▚▚▞▞··································│·······
                                               compaction 360.0k┘
Added over time                                    ‹ Added ›  Total  Cache
█▆▁▁▁▃▁▁▁▁▁▁▂█▁▁▁▁▁▁▁▃▁▃▁▁▁▁▁▁▁▄▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▂▁▁▁▂▁▁   (3 rows tall)
#1 · 37.0k                   peak +23.0k                   #72 · 196.0k

Session                                                         140.0k
▸ Shell             ━━━━━━─────────────────          50.0k    26%
▾ Code Mode         ━━━━───────────────────  18% in  34.0k    17%
    execute (read)                                   12.0k
    execute (grep)                                    8.0k
Setup & rules                                                    45.0k
▸ Skills            ━━━────────────────────          24.0k    12%
  Unattributed      ━──────────────────────          10.0k     5%

↑/↓ select · Enter expand · ←/→ chart · e export · c copy · Esc close
```

### Header

- Model label `providerID/id` from `window.model`. If it is missing, use the model the footer resolves locally (`resolveUsage`); if that is missing too, "Current model".
- `measured / limit` and `round(measured / limit × 100)%`. If `limit` is 0, show tokens only.
- Cache hit = `cache.session.cacheRead / (cache.session.input + cache.session.cacheRead + cache.session.cacheWrite)`, two decimal places, as Desktop. If the denominator is 0, show `Cache hit --`.
- Pressure from `resolvePressure` with `tokens = window.measured` and the `Info`'s own trigger.
- At warning or urgent, one suggestion line names the largest Session bucket, for example: "Shell is the largest share of the session; compaction would summarise it."
- **Status slot:** the right end of the title line holds at most one muted status, in priority order: `stale since <HH:MM>` (a refresh failed; the time is when the data shown was loaded), `updating…`, `● live` (the session is running; values are as of the last completed step), or nothing. Status never adds or removes a line, so refreshes cause no layout shift.

### Stacked bar

- Full dialog inner width `W`. The used part is `U = round(W × min(measured, limit) / limit)` columns.
- `U` is split among the visible rows (buckets plus unattributed), using their displayed values (see Rows), in row order, with `distribute`. The segments add up to exactly `U`. A row that gets 0 columns does not appear in the bar.
- The unused track is drawn in `theme.text.faint`.
- Marker: shown only when `0 < compactionTrigger < limit`. Column `c = floor(W × compactionTrigger / limit)`. The `│` replaces the cell in that column. The label `compaction <formatTokens(trigger)>` goes on the next line, ending at column `c` with `┘` when it fits to the left; otherwise it starts at column `c` with `└` and extends to the right.
- `limit` 0, or `measured` 0 → no bar.

### Added over time

- Uses the steps in the response (at most 200), labelled by **position**: step `i` (0-based) is `#i+1`. `seq` is not shown.
- Columns: `cols = min(steps, W)`. Column `b` holds steps from `s0 = floor(b × n / cols)` to `max(s0 + 1, floor((b + 1) × n / cols))` (exclusive), as Desktop does.
- A merged column's values: Added = Σ `max(delta, 0)`; Total = the last step's `prompt`; Cache = Σ `cacheRead` / Σ `prompt`. Its colour is the `primary` bucket with the largest summed positive delta within the column (ties: first in table order); no `primary` → muted.
- Height: 3 rows of eighth blocks (`▁`–`█`), 24 levels. `level = round(v / scale × 24)`, and any `v > 0` gets at least level 1. A column whose `delta` sum is negative is drawn as a faint `▁` in Added mode.
- Scale: the highest column value, except that with 4 or more columns, column 0 is left out when computing the scale and the peak (its delta is the whole first prompt) and is drawn capped at full height. Model-switch spikes later in the chart stay, as in Desktop.
- Modes, switched with ←/→: **Added**, **Total**, **Cache** (as above).
- Labels under the chart: `#1 · <prompt of the first step>` on the left, `peak <value>` in the centre (the highest drawn column's value used for the scale: `+23.0k`, `196.0k`, `99%`), `#n · <prompt of the last step>` on the right. The caption spans the drawn chart, widened up to the dialog width when the three labels do not fit; the peak moves left of centre when the right label would not fit otherwise.
- No steps → the text "No steps yet".

### Rows

- Each row: label, mini bar, optional "N% in", tokens, percent.
- Let `S = Σ bucket tokens` and `M = measured`. As in Desktop:
  - `S ≤ M`: rows show bucket tokens; unattributed = `M − S`.
  - `M < S ≤ 1.15 × M`: bucket values are scaled to add up to `M` (`distribute(bucket tokens, M)`); unattributed = 0.
  - `S > 1.15 × M`: the breakdown disagrees too much with the measured usage. Rows keep their labels and mini bars (relative to `S`), the token and percent columns are hidden, and a muted note says "The breakdown estimates disagree with the measured usage; values hidden." The stacked bar shows only the used track, without segments.
- Mini bars and percentages are relative to `M` (in the first two cases rows add up to exactly `M`, and percentages add up to 100 via `distribute`). If `M` is 0, mini bars and percentages are hidden and only tokens are shown.
- "N% in" appears when a bucket has `inTok` and `inTok + (outTok ?? 0) > 0`. It is `inTok / (inTok + (outTok ?? 0))`.
- Rows with 0 tokens are hidden. Group headers show the group total of the displayed values.
- Expanded rows list `items` with their tokens. `count` is the number of items before the server's `topItems` cut. When `K = count − items.length > 0`, a last line shows `+K more`, followed by `· <tokens>` with `tokens = max(0, bucket total − Σ listed items)` only when that is greater than 0.

### Keys and loading

- ↑/↓ move the row cursor. The scrollbox keeps the cursor visible. PgUp/PgDn scroll.
- Enter or Space expands or collapses the selected row. Rows without items do not expand.
- ←/→ change the chart mode. `e` exports to a file. `c` copies the export to the clipboard. `r` retries after a load error. Esc closes.
- The dialog opens at once with "Loading…" and fills in when the first result fetched with `topItems: 20` arrives.

### Live updates

- `src/tui/usage-store.ts` subscribes once, with `context.data.on`, to `session.step.ended`, `session.compaction.ended`, `session.revert.committed`, `session.model.selected`, `session.moved` and `config.updated`. Events from all locations arrive on one stream; session events are matched by `data.sessionID`, which is global.
- **Interest** is reference-counted per session and kind. `watchFooter(id)` and `watchDialog(id)` each return a `release` function. Releases are idempotent (a second call does nothing). An entry is deleted only when its total count reaches 0, so it is never deleted while a dialog for the session is open. A session with both kinds uses the union of their events.
  - **Dialog:** `watchDialog` is called when the dialog opens; its `release` is passed as `dialog.show`'s `onClose`, which the host calls exactly once on every close path (Esc, Ctrl+C, backdrop, replacement, `clear()`, render error). Refetch after `session.step.ended`, `session.compaction.ended`, `session.revert.committed` and `session.moved`.
  - **Footer:** inside the slot's `render`, resolve one session ID, `const id = createMemo(() => input.sessionID ?? currentSessionID(context))`, and register with `createEffect(on(id, (value) => { if (value) onCleanup(store.watchFooter(value)) }))`. The memo matters: the host passes a new input object whenever the prompt's mode or details change, and `on` does not compare values, so without the memo the entry would be released and re-created on every such change. The label uses the same `id`. Refetch on the events listed under Trigger freshness.
- **Entry storage:** footer-only entries keep the trigger fields only. An entry with a dialog open also keeps the latest dialog-grade pair: the parsed `ServerUsage` and the unparsed `Info`, stored together and replaced only on a successful parse.
- **Fetch scheduling**, per entry:
  - After a relevant event, wait 500 ms for more events (trailing debounce), then fetch.
  - An immediate fetch (dialog open, the first footer registration of a new entry, `r`) cancels a pending debounce timer.
  - At most one request in flight. An event, a dialog opening or `r` during a request schedules exactly one follow-up after it completes.
  - Compaction config is read per directory through `src/tui/config-cache.ts`, which caches successful reads only. A failed read leaves the directory unset, so the footer and the dialog retry it on the next store update (`r` included) or completed step. A settled footer gets no store update on a step, so the `session.step.ended` listener retries the read itself; it fires for steps in every session, so it may read the config of a directory no view shows (at most one read in flight per directory, none once cached). `config.updated` drops every cached value and every read in flight. Plugin cleanup leaves the cache alone: nothing reads it after the dialog and the slot close.
  - Each `contextUsage`, `config.get` and `contextRaw` request has a 15 s deadline (`requestDeadline()` in `src/tui/request-deadline.ts`, a new `AbortSignal.timeout` per call). The client sets none, and a request that never settles would otherwise block every later refresh and `r`, or keep an export from falling back to the usage it has. A timeout counts as a failure.
  - Deleting an entry clears its debounce timer and its queued follow-up. A completion for a deleted or re-created entry (generation mismatch) does nothing.
  - `topItems` is decided when a request starts: 20 if a dialog is open for the session, 1 otherwise. A result fetched with `topItems: 1` is used only for the trigger fields, never for dialog rows. A dialog that opens while a `topItems: 1` request runs gets its data from the follow-up.
- **Read API and change notification:** the store exposes `footerView(id, localModel)` (returns `{ trigger, limit }` when fresh, else `undefined`), `dialogView(id)` (returns `{ state: 'loading' | 'ready' | 'failed' | 'unsupported', usage?, info?, updating, lastUpdated?, refreshFailed }`) and `subscribe(listener)` (called after every state change; returns an unsubscribe function). `index.tsx` bridges it to Solid with one signal that `subscribe` increments; the footer label and the dialog read the store inside JSX or memos that also read that signal, so they update without a remount.
- **Footer reactivity:** the footer label (local tokens from the message list, and `footerView`) must be computed inside a reactive scope (JSX function children or a memo), not in the body of `render`, which runs once and untracked. The install check confirms that the footer updates after a step without remounting.
- A dialog keeps its UI state across updates: chart mode, expanded rows and the cursor are keyed by bucket ID. If the selected row disappears, the cursor moves to the nearest remaining row. Scroll position stays the same.
- While an update request has been running for more than 400 ms after the first load, the status slot shows `updating…`; faster refreshes show nothing. If an update fails or returns an unrecognised shape, the dialog keeps the last good data and the status slot shows `stale since <HH:MM>`, the time that data was loaded. The next event tries again, and so does `r`.
- Refreshes update the existing rows in place (Solid `<Index>`), and a refresh whose payload equals the stored one keeps the existing data objects, so unchanged parts do not re-render.
- **Dispose:** unsubscribe all events, clear every debounce timer and queued follow-up, and mark the store disposed. After dispose, `watchFooter`/`watchDialog` return a no-op `release` and create nothing, completions do nothing, and `subscribe` listeners are not called. If our dialog is still open (a flag set at `show` and cleared in `onClose`), dispose calls `dialog.clear()`.

### Export

- Requests `contextRaw({ sessionID })` (no `includePrompt`).
- Builds `{ exportedAt, usage, raw }`, where `exportedAt` is `new Date().toISOString()` and `usage` is the stored unparsed `Info`. Every property named `text` is removed at any depth, in objects and inside arrays, as a second safeguard; the request flags are the main guarantee.
- **Availability:**
  - While "Loading…", or after the first request failed: `e` and `c` show a toast "Nothing to export yet".
  - After `parseUsage` returned `null` (unsupported shape): `e` and `c` export the unrecognised payload as `usage`, plus `"unrecognised": true`, because that is the most useful bug report.
  - After a later update failed: the last good pair is exported.
- File name: `opencode-context-<id>-<stamp>[-1].json` in `os.tmpdir()`. `<id>` is the session ID with every character outside `[A-Za-z0-9_-]` replaced by `_`. `<stamp>` is the UTC time as `YYYYMMDDTHHMMSSmmmZ`. `export.ts` builds the name, including the optional `-1` suffix.
- `export-file.ts` writes the file with flags `wx` and mode `0o600`. On `EEXIST` it retries once with the `-1` name; a second failure shows an error toast. On success it shows a toast with the path.
- `c` copies the same JSON (compact) with `context.renderer.copyToClipboardOSC52(text)`. `canCopy(json)` in `export.ts` allows it only when the UTF-8 byte length is at most 100 000 (the OSC 52 sequence is about 4/3 of that after base64). Before copying, the dialog checks `renderer.isOsc52Supported()` (true unless the terminal reported OSC 52 as unsupported; it does not prove support). If the payload is too large or OSC 52 is unsupported, it does not copy and shows a toast suggesting `e`. Otherwise it copies and the toast says "Copied to clipboard. If nothing arrived, use e to save a file". If the call returns `false`, an error toast suggests `e`.

## Error handling

| Situation                                                                | Behaviour                                                                                                                                                        |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No session open                                                          | Alert "Open a session first, then run /context."                                                                                                                 |
| First request fails                                                      | The dialog shows "Couldn't load context usage." `r` retries.                                                                                                     |
| `parseUsage` returns `null`                                              | The dialog shows "Context usage isn't available from this OpenCode version (the experimental API changed)." No numbers. `e`/`c` export the unrecognised payload. |
| `e`/`c` while loading or after the first request failed                  | Toast "Nothing to export yet".                                                                                                                                   |
| No steps yet                                                             | Header shows `-- / limit`. Chart shows "No steps yet". Setup rows render if present.                                                                             |
| `limit` 0                                                                | Header shows tokens only, no stacked bar. Rows follow the Rows rules.                                                                                            |
| `measured` 0                                                             | No stacked bar; mini bars and percentages hidden; tokens shown.                                                                                                  |
| Σ buckets > 1.15 × measured                                              | Row values hidden with a note; bar without segments.                                                                                                             |
| `compactionTrigger` missing or not below `limit`                         | No marker. Pressure from `resolvePressure`.                                                                                                                      |
| `window.model` missing                                                   | Local model label, else "Current model".                                                                                                                         |
| Unknown bucket ID                                                        | Row in Session with its raw ID, muted colour.                                                                                                                    |
| Empty `theme.categorical`                                                | All buckets muted.                                                                                                                                               |
| Live update fails                                                        | Keep the last good data; status slot shows `stale since <HH:MM>`.                                                                                                |
| Footer fetch fails or returns an unrecognised shape                      | No fresh trigger; the footer uses the local estimate. No toast.                                                                                                  |
| Export: `contextRaw` fails                                               | Export with `usage` only and `rawError: <message>`, on failure or on the 15 s timeout. The save and copy toasts both say the raw part is missing.                |
| Export: write fails twice (including existing files)                     | Error toast.                                                                                                                                                     |
| Copy: payload too large, OSC 52 unsupported, or the call returns `false` | No copy, or a failed copy; toast suggesting `e`.                                                                                                                 |

## Footer

- Tokens still come from the latest assistant step in the TUI's local message data, so the footer updates as soon as the step lands.
- Local limit: the percent and the local threshold both use `usableWindow` from `advice.ts`: the smaller positive limit of `limit.context` and `limit.input`, else the only positive one; a limit of 0 means unknown. This matches the server's `window.limit`, so the percent does not jump when the trigger switches between fresh and stale. (The current footer uses `limit.context` for the percent; this is a small, intended change.)
- With a fresh trigger (`footerView` returns a value), pressure uses the server trigger and the percent uses the server `limit`. Otherwise both use the local values.
- Behaviour after compaction does not change: the rule in `findAssistantUsage` (no assistant usage after the completed compaction → `ctx --`) still decides when tokens are unknown.
- The label text and colours stay the same; only the threshold and limit sources change.
- The footer never fetches from inside the body of `render` (see Live updates).

## Privacy

The plugin does not request full prompt text: it does not set `includeText` or `includePrompt`. In 2.6.7 the server still builds some labels from the conversation (`packages/core/src/session/context-usage.ts` and `context-usage-classify.ts`), and the responses carry:

- `chat` and `reasoning` item labels: the first 56 characters (`snip()`) of each user message, assistant reply and reasoning block, and of other message text without a named file, with whitespace collapsed. Text and directory attachments are labelled with the file name or `attachment`.
- shell command and subagent description labels: up to 48 characters (`snip(…, 48)` and `compact()`)
- file-tool labels (`path`, `filePath`, grep and glob `pattern`), directories a session moved to, and synthetic and system message descriptions: in full
- step `label`s (the first 64 characters of the label of the step's largest item, so often one of the labels above)
- `prompt.system[]` and `prompt.tools[]` `label` and `source` (instruction file paths, which can include the user's home directory, and tool names)
- `ref.source`, `ref.name` and `ref.toolName` on items and raw parts (MCP server and tool names, file names)
- raw-part `title` (the part's label, as above), `meta` and `wire`

These appear in the dialog, the export file and clipboard copies. The export keeps them on purpose, like Desktop, which shows the same labels and whose session export includes every message in full: they make the file useful as a bug report. The README says so and asks the user to read an export before sharing it. The export file is created with mode `0o600` and flag `wx`, because `os.tmpdir()` can be a shared `/tmp` on Linux. The README Privacy section must list these fields. The plugin sends nothing to services other than the connected OpenCode server, and does not collect telemetry.

## Testing

Existing `node --test` setup (`test/*.check.ts`).

- `usage.check.ts`: accepts a recorded 2.6.7 response fixture (recorded once from a live session, labels anonymised). Each parsing rule has a case: missing required field, negative count, negative `delta` accepted, non-integer tokens, mistyped optional field, duplicate bucket IDs, unknown bucket ID and `primary` kept, extra fields ignored.
- `distribute.check.ts`: sums are exact, order of sizes is kept, zero values get nothing, empty and zero-total inputs.
- `layout.check.ts`: grouping and order; the three row-scaling cases and their boundaries; unattributed; percentages adding up to 100; stacked-bar widths adding up to `U`, including `measured > limit`; marker column, hidden at `trigger ≥ limit`, label flipping; zero denominators (`M` 0, `inTok + outTok` 0, cache); chart binning with `n > W`, column values in each mode, merged colour, minimum level 1, negative columns, column 0 left out of the scale with 4 or more columns and kept with fewer, peak labels, position labels, the caption widened beyond a narrow chart and centred on a wide one; "N% in"; "+K more" with negative remainder clamped; hidden zero rows; palette indices and empty palette; Unattributed colour; dialog-state re-mapping after an update.
- `pressure.check.ts` and `advice.check.ts`: `compactionPressure` with a valid `threshold` and no config or limits, with an invalid `buffer` (ignored), with `auto: false` (`disabled`), with invalid tokens (`unknown` with threshold), with an invalid `threshold` (treated as absent); `resolvePressure` precedence, including config not loaded plus a valid trigger.
- `export.check.ts`: document shape; uses the unparsed `Info`; no `text` field at any depth; the `unrecognised` and `rawError` variants; `canCopy` at 100 000 and 100 001 UTF-8 bytes with multi-byte characters; file name sanitising, timestamp format and `-1` suffix.
- `export-file.check.ts` (`TMPDIR` pointed at a fresh directory): the first save gets mode `0o600`, the second the `-1` name, the third rejects with `EEXIST`; other errors such as `ENOENT` pass through unchanged.
- `usage-store.check.ts` (fake fetch, fake event source, fake scheduler):
  - Scheduling: debounce collapses bursts into one fetch; an immediate fetch cancels a pending timer; one request in flight with exactly one follow-up; deleting an entry clears its timer and follow-up; a dialog opening during a footer fetch gets a follow-up with `topItems: 20`; `topItems: 1` results never fill dialog views.
  - Interest: reference counting and idempotent releases; the entry is deleted only at count 0 and never while a dialog is open; A → B → A while a fetch for A runs (the old result is dropped and schedules nothing); events for unwatched sessions do nothing.
  - Freshness: a fetch started before an invalidating event does not freshen the trigger; a revert invalidates; a move invalidates, and a fetch started before it cannot restore the old trigger; a stored model that differs from the local model makes the trigger not fresh and re-enables refetch on steps; a step event carrying a new model refetches before the footer re-renders, and one carrying the settled model does not; a settled result with a matching model stops step refetches; a result without `window.model` keeps them on; a failed fetch keeps them on.
  - Notification and dispose: `subscribe` fires after every change; after dispose, watch calls return no-ops, completions and timers do nothing, and listeners are not called.
- `config-cache.check.ts`: a failed read is retried and the next success is cached; one read per directory while a read runs and once cached; a read finishing after `invalidate` is dropped; a read that throws synchronously counts as a failure.
- `footer.check.ts`: the moved footer tests, including the `findAssistantUsage` compaction-boundary and `promptTokensFromUsage` tests; `footerState` guards (non-finite and negative tokens, limit 0 or missing); the local limit is the smaller positive limit, and a zero input limit falls back to the context limit; the server trigger and limit used only when `footerView` returns a value.
- Install check: build a tarball with `pnpm pack`, install it as a plugin, restart OpenCode, and confirm: the TUI part loads with only the `./tui` export; the footer renders and updates after a step without remounting; `/context` opens; disabling the plugin with the dialog open closes it. Also confirm that a probe import of `../server/rpc` in `src/tui` is reported by oxlint.
- Manual check, on the same idle session in the TUI and native Desktop: compare totals, cache hit, chart shape and row values (they should match, given the shared rules); confirm that the server sends a trigger with auto-compaction off and that the dialog shows `disabled`; switch models (and agents) and confirm the footer's trigger follows the new model after the next step; export a session that used a file tool, `/cd` and an attachment, and confirm that the file has no `text` field at any depth and that its labels hold only what the Privacy section lists. Pause the server (SIGSTOP) with `/context` open: after about 15 s the status slot shows `stale since <HH:MM>`, and `r` sends a new request once the server resumes. While it is paused, press `e`: about 15 s after the key press the toast ends with `(raw part is missing)`, and the file holds `usage` and `rawError` but no `raw`; `c` shows the same note. With `compaction.auto: false`, make the first config read fail (a temporary local change that rejects the first `read` in `index.tsx`): after usage loads the footer shows a pressure label, after one completed step it shows `disabled`, and later steps send no further `config.get`. Run `/cd` to a directory whose config sets a different `compaction.buffer`: the footer's trigger changes within about a second, with no new step. Report any mismatch instead of adjusting numbers to fit.

## Release

- Changeset with a **major** bump to 1.0.0. Breaking changes:
  - still requires OpenCode 2.6.4 or later, as 0.4.0 did
  - the plugin is TUI-only: move its entry from `opencode.json(c)` to `cli.json`
  - the Desktop part is removed
  - the server part and the `"."`, `./rpc` and `./gui-experimental` exports are removed
  - `/context` now reads OpenCode's experimental context-usage API
  - the footer percent now uses the smaller positive of the context and input limits
- README: rewrite "What it does", "How it works" (OpenCode computes the numbers; the API is experimental), "Privacy" (the field list above), Requirements (OpenCode 2.6+) and the Development section. Remove the Desktop sections and install notes.
- `package.json`: update `exports` (`./tui`, `./package.json`) and `files` (add `tui.ts`); set the `@opencode/plugin` devDependency to 2.6.7 and reinstall (the local `node_modules` has 2.6.4); remove `sync-plugin-version` from `version-packages`; update `description` and `keywords` (drop `desktop`, `gui`).
- `.github/workflows/release.yml`: remove the `pnpm run build` step.
- `pnpm run check` passes.

## Implementation order

One plan, in four milestones, each ending with `pnpm run check` passing:

1. Removals (including the config, workflow and baseline changes), `footer.ts` (`formatTokens` not yet exported), `distribute.ts` with its tests, `pressure.ts` with the `advice.ts` change, and the footer's local limit change. The old dialog depends on removed code, so until milestone 3 `/context` shows an alert: "The context view is being rebuilt in this version." These intermediate commits stay on the feature branch and are never released.
2. `usage-store.ts`, trigger freshness, the Solid bridge, and the reactive footer.
3. `usage.ts`, `layout.ts` (exporting `formatTokens` from `footer.ts` now) and the new dialog with live updates.
4. Export and copy, README, changeset, install check and manual check.

If the plan grows beyond one review cycle, split it after milestone 2.

## Out of scope

- Treemap (the "Context used" block grid in Desktop). Decided: not added. The Session and Setup rows show the same information as a list.
