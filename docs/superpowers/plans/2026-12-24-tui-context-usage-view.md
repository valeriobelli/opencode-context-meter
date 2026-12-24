# TUI Context Usage View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the estimated `/context` report with a TUI view of OpenCode's own `experimental.session.contextUsage` data (header, stacked bar, "Added over time" chart, Session / Setup & rules rows, export and copy), make the footer use the server's compaction trigger, and remove the Desktop and server parts.

**Architecture:** Pure logic lives in `src/core` (parse, layout, pressure, footer, export, distribute). `src/tui/usage-store.ts` is a framework-free store that owns event subscriptions, debounced fetches and trigger freshness. `src/tui/index.tsx` bridges the store to Solid; `src/tui/dialog.tsx` renders the dialog.

**Tech Stack:** TypeScript 7 (`tsc --noEmit`), Solid + `@opentui/solid` JSX, `@opencode/plugin` 2.6.7 TUI API, `node --test` with `test/*.check.ts`, oxlint, oxfmt, fallow.

**Source of truth:** `docs/superpowers/specs/2026-12-24-tui-context-usage-view-design.md` (the spec). Every rule this plan cites as "spec § X" is defined there exactly; implement it as written. If the spec and this plan disagree, the spec wins: stop and report the conflict.

---

## Ground rules for every task

- Branch: `feat/tui-context-usage`. Never push. Never commit `dist/` or `docs/superpowers/specs/2026-11-27-trusted-release-design.md`.
- Source files use **extensionless** relative imports (`'../core/usage'`). Tests import from `'../src/core/<module>'` and run through `test/resolve.ts`.
- Test style (follow `test/advice.check.ts`):
  ```ts
  import assert from 'node:assert/strict'
  import { test } from 'node:test'

  await test('describes the behaviour', () => {
    assert.equal(actual, expected)
  })
  ```
- Run one test file: `node --import ./test/resolve.ts --test test/<name>.check.ts`
- Before every commit: `pnpm exec oxfmt <changed files>` then `pnpm run check` must pass (format, lint, typecheck, test, fallow). If fallow flags an unused export, either use it or remove the `export`; do not add ignores or baselines.
- Commits use Conventional Commits (`feat:`, `refactor:`, `test:`, `chore:`, `docs:`); commitlint runs in the hook.
- Code style enforced by oxlint: `curly: all`, no `else` after `return`, blank line before `return` and after `const`/`let` blocks.
- `src/core/**` imports nothing but other `src/core` modules (no packages, no `node:`).
- OpenCode TUI API types: `node_modules/@opencode/plugin/dist/` and `node_modules/@opencode/client/dist/` (after Task 1.1 these are 2.6.7). Read them instead of guessing.

---

## Milestone 1: removals, footer core, pressure

Ends with: Desktop/server/estimator code gone, footer working on the local estimate with `min(context, input)`, `/context` showing a "being rebuilt" alert, `pnpm run check` green.

### Task 1.1: Bump `@opencode/plugin` to 2.6.7

**Files:** Modify `package.json`, `pnpm-lock.yaml`

- [ ] Set devDependency `"@opencode/plugin": "2.6.7"`. Keep the peer `^2.6.0`.
- [ ] Run `pnpm install`. Confirm `readlink node_modules/@opencode/plugin` contains `2.6.7`.
- [ ] Run `pnpm run typecheck` (it may still fail only on `src/gui`; note but do not fix here).
- [ ] Commit: `chore: bump @opencode/plugin to 2.6.7`

### Task 1.2: `distribute.ts` with tests

**Files:** Create `src/core/distribute.ts`, `test/distribute.check.ts`

- [ ] Write `test/distribute.check.ts` with these cases:
  ```ts
  import assert from 'node:assert/strict'
  import { test } from 'node:test'
  import { distribute } from '../src/core/distribute'

  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

  await test('parts add up exactly to the total', () => {
    const parts = distribute([1, 1, 1], 10)
    assert.equal(sum(parts), 10)
    assert.deepEqual([...parts].sort(), [3, 3, 4])
  })

  await test('keeps the order of sizes', () => {
    const parts = distribute([50, 30, 20], 7)
    assert.ok(parts[0]! >= parts[1]! && parts[1]! >= parts[2]!)
    assert.equal(sum(parts), 7)
  })

  await test('zero values get nothing', () => {
    assert.deepEqual(distribute([0, 5, 0], 3), [0, 3, 0])
  })

  await test('empty input and zero totals', () => {
    assert.deepEqual(distribute([], 5), [])
    assert.deepEqual(distribute([0, 0], 5), [0, 0])
    assert.deepEqual(distribute([2, 3], 0), [0, 0])
  })
  ```
- [ ] Run it; expect failure (module missing).
- [ ] Move `distribute` from `src/core/estimate.ts:492-516` verbatim into `src/core/distribute.ts` as `export function distribute(values: readonly number[], total: number): number[]`. If its current behaviour for "all values 0" differs from the test above, keep the existing behaviour and change the test to match it (document the behaviour in the test name). Do not change `estimate.ts` yet (it is deleted in Task 1.5).
- [ ] Run the test; expect pass.
- [ ] Commit: `refactor: move distribute into its own module`

### Task 1.3: `compactionPressure` threshold and `pressure.ts`

**Files:** Modify `src/core/advice.ts`, `test/advice.check.ts`. Create `src/core/pressure.ts`, `test/pressure.check.ts`.

Spec § Pressure defines all rules.

- [ ] Add failing tests to `test/advice.check.ts`:
  - valid `threshold: 100_000`, `config: undefined`, `limits: undefined`, `promptTokens: 85_000` → `{ status: 'warning', threshold: 100_000, percent: 85 }`
  - valid threshold, `config: { buffer: 'nonsense' }` → buffer ignored, status from threshold
  - valid threshold, `config: { auto: false }` → `{ status: 'disabled' }`
  - valid threshold, `promptTokens: -1` → `{ status: 'unknown', threshold: 100_000 }`
  - `threshold: 0`, `NaN`, `Infinity`, `-5` → same result as calling without `threshold`
  - bands: 79 999 / 80 000 / 94 999 / 95 000 of 100 000 → low / warning / warning / urgent
- [ ] Implement: add `readonly threshold?: number` to the input. Put the threshold path in a helper so cognitive complexity of `compactionPressure` stays ≤ 15:
  ```ts
  const validTrigger = (value: number | undefined): value is number =>
    value !== undefined && Number.isFinite(value) && value > 0

  function pressureFor(promptTokens: number | undefined, threshold: number): CompactionPressure {
    if (!validCount(promptTokens)) {
      return { status: 'unknown', threshold }
    }

    const percent = (promptTokens / threshold) * 100

    return {
      status: percent >= 95 ? 'urgent' : percent >= 80 ? 'warning' : 'low',
      threshold,
      percent,
    }
  }
  ```
  In `compactionPressure`: after the `auto === false` check, `if (validTrigger(threshold)) return pressureFor(promptTokens, threshold)`. Reuse `pressureFor` at the end of the existing path. Export `validTrigger` only if `pressure.ts` imports it.
- [ ] Delete `compactionBenefit`, `BenefitInput`, `CompactionBenefit` from `advice.ts` and their tests from `test/advice.check.ts`. (`view.ts` still imports them until Task 1.5; do Task 1.3's deletion of `compactionBenefit` together with Task 1.5 if typecheck must pass per commit. Simplest: keep the deletion for Task 1.5 and only add the threshold here.)
- [ ] Create `src/core/pressure.ts`:
  ```ts
  import {
    compactionPressure,
    type CompactionConfig,
    type CompactionPressure,
    type ModelLimits,
  } from './advice'

  export interface PressureInput {
    readonly tokens: number | undefined
    /** Caller-supplied server trigger; see spec § Pressure "Which trigger each caller supplies". */
    readonly trigger: number | undefined
    /** `undefined` while the local config has not loaded. */
    readonly config: CompactionConfig | undefined
    readonly limits: ModelLimits | undefined
  }

  export function resolvePressure({
    tokens,
    trigger,
    config,
    limits,
  }: PressureInput): CompactionPressure {
    if (config?.auto === false) {
      return { status: 'disabled' }
    }

    return compactionPressure({ config, limits, promptTokens: tokens, threshold: trigger })
  }
  ```
  (Rule 2 and 3 fall out of `compactionPressure`'s threshold handling: a valid trigger skips config/limits checks, an invalid one falls back to the local estimate.)
- [ ] `test/pressure.check.ts`: `auto: false` + valid trigger → `disabled`; config `undefined` + valid trigger → status from trigger; config loaded + no trigger + limits `{ context: 200_000 }` → same as `compactionPressure` without threshold; config `undefined` + no trigger → `unknown`.
- [ ] Run both test files; pass. `pnpm run check`; commit: `feat: let compaction pressure use a server trigger`

### Task 1.4: `footer.ts`

**Files:** Create `src/core/footer.ts`, `test/footer.check.ts`

Spec § Removed lists exactly what moves. Spec § Footer defines the limit rule.

- [ ] Create `src/core/footer.ts` by moving (copy now, delete originals in Task 1.5):
  - from `estimate.ts`: `PromptTokens`, `FileAttachmentLike`, `ToolContentLike`, `AssistantPartLike`, `MessageLike` (module-private unless a test or `src/tui` imports them), `findAssistantUsage`, `promptTokensFromUsage`
  - from `view.ts`: `ModelRefLike`, `ModelInfoLike`, `ViewMessage`, `modelLabelFor`, `matchesModelRef`, `describeModel`, `resolveUsage`, `pressureFeedback`, `bar`, `footerLabel`
  - from `report.ts`: `formatTokens` **without `export`** (it becomes exported in Task 3.2)
  - rename the `Usage` type to `LocalUsage`
- [ ] Change `describeModel` to also return `localLimit`:
  ```ts
  const localLimit =
    limits && (limits.input !== undefined ? Math.min(limits.context, limits.input) : limits.context)
  ```
  and add the resolved model ref to the result as `model: ModelRefLike | undefined` (the model of the latest assistant step, or the fallback). The store's model match (Task 2.1) needs it: add `assistantModel: assistant?.model` too (undefined before any assistant step).
- [ ] Replace `meter()` with:
  ```ts
  export interface FooterServerView {
    readonly trigger: number
    readonly limit: number
  }

  export function footerState(
    local: LocalUsage,
    config: CompactionConfig | undefined,
    server?: FooterServerView,
  ) {
    const tokens = validTokens(local.promptTokens) // finite, ≥ 0, rounded; else undefined
    const limit = server ? server.limit : local.localLimit
    const contextPercent =
      tokens !== undefined && limit !== undefined && Number.isFinite(limit) && limit > 0
        ? Math.round((tokens / limit) * 100)
        : undefined
    const pressure = resolvePressure({
      tokens,
      trigger: server?.trigger,
      config,
      limits: local.limits,
    })

    return { promptTokens: tokens, contextPercent, pressure }
  }
  ```
  `footerLabel({ promptTokens, contextPercent }, pressure)` keeps today's text exactly (`ctx --`, `ctx 45% ▰▰▰▰▱▱▱▱ low`, `ctx 12.3k unknown`).
- [ ] `test/footer.check.ts`: port the footer-related tests from `test/view.check.ts` (resolveUsage, footerLabel, meter→footerState) and the `findAssistantUsage` compaction-boundary and `promptTokensFromUsage` tests from `test/estimate.check.ts`. Add:
  - `limit: { context: 200_000, input: 150_000 }`, 75 000 tokens → `contextPercent` 50
  - `limit: { context: 200_000 }` (no input) → uses 200 000
  - tokens `NaN`, `-1`, `Infinity` → `ctx --`; limit 0 or missing → tokens only
  - with `server: { trigger: 100_000, limit: 120_000 }` and 60 000 tokens → percent 50, pressure `low` 60%; without `server` → local values
- [ ] Run; pass. Do not commit yet if fallow fails on duplicates; commit together with Task 1.5.

### Task 1.5: Delete Desktop, server, estimator, report; stub `/context`

**Files:** Delete `src/gui/`, `src/plugin.toml`, `src/server/`, `src/core/{request,snapshot,view,report,estimate}.ts`, `src/locales/en.json`, `scripts/sync-plugin-version.ts`, `test/{view,estimate,report,request,manifest}.check.ts`, `.changeset/opencode-2-6-desktop-plugin.md`, `.fallow-health.json`. Modify `src/core/advice.ts`, `test/advice.check.ts`, `src/tui/index.tsx`, `oxlint.config.ts`, `.fallowrc.jsonc`, `package.json`, `tsconfig.json`, `.github/workflows/release.yml`.

- [ ] `git rm` the files above. Remove `compactionBenefit`, `BenefitInput`, `CompactionBenefit` and their tests.
- [ ] `oxlint.config.ts`: delete the `src/server/**` and `src/gui/**` overrides. Replace the TUI override's patterns with exactly:
  ```ts
  patterns: [{ group: ['../**', '!../core/**'], message: 'tui may import only core.' }],
  ```
  Update the layering comment ("core is pure and shared; tui uses core.").
- [ ] Verify the rule: create a throwaway `src/tui/probe.ts` with `import '../server/rpc'`, run `pnpm exec oxlint src/tui/probe.ts`, confirm a `no-restricted-imports` error, delete the probe.
- [ ] `.fallowrc.jsonc`: `"entry": ["tui.ts", "test/resolve.ts"]`, remove `ignoreDependencies` and the gui comment, remove `audit.healthBaseline`. `package.json` `fallow` script: `"fallow": "fallow"`.
- [ ] `package.json`: `exports` = `{ "./tui": "./src/tui/index.tsx", "./package.json": "./package.json" }`; `files` add `"tui.ts"`; `typecheck`: `"tsc --noEmit"`; `version-packages`: `"changeset version"`; `description`: `"OpenCode plugin that shows context window usage in the TUI footer and a detailed /context view"`; drop `desktop` and `gui` keywords. Remove devDeps only used by removed code (check with `pnpm run fallow`).
- [ ] `tsconfig.json`: remove the `src/gui` exclude.
- [ ] `.github/workflows/release.yml`: delete the line `      - run: pnpm run build`.
- [ ] `src/tui/index.tsx`: remove the server/RPC/report imports and `showReport`/`openContextReport`. Import `footerLabel`, `footerState`, `pressureFeedback`, `resolveUsage`, `type ModelRefLike` from `'../core/footer'`. Keep the footer behaviour as today (it is rewritten in Task 2.3). The `/context` command `run` becomes:
  ```ts
  run: () => context.ui.dialog.alert({ title: 'Context usage', message: 'The context view is being rebuilt in this version.' }),
  ```
  Command title: `'Show context usage'`.
- [ ] `pnpm run check`. Fix every fallow finding by removing unused exports or adding the missing test. Do **not** create a new baseline.
- [ ] Commit (Tasks 1.4 + 1.5 together): `refactor!: remove desktop and server parts and the composition estimator`

---

## Milestone 2: usage store and reactive footer

Ends with: footer uses the fresh server trigger, updates without remounting, `pnpm run check` green.

### Task 2.1: `usage-store.ts`

**Files:** Create `src/tui/usage-store.ts`, `test/usage-store.check.ts`

Spec § Trigger freshness and § Live updates define every rule. Implement them as written. Milestone 2 only needs the trigger fields; the dialog fields (`usage`, `info`) are stored as `unknown` + a `parse` function injected now, so Milestone 3 plugs in `parseUsage` without changing the store.

- [ ] Interface (put types at the top of the file):
  ```ts
  export type StoreEvent =
    | { type: 'session.step.ended'; sessionID: string }
    | { type: 'session.compaction.ended'; sessionID: string }
    | { type: 'session.revert.committed'; sessionID: string }
    | { type: 'session.model.selected'; sessionID: string }
    | { type: 'config.updated' }

  export interface ModelRef {
    readonly id: string
    readonly providerID: string
  }

  export interface TriggerFields {
    readonly trigger: number | undefined
    readonly limit: number
    readonly model: ModelRef | undefined
  }

  export interface Scheduler {
    set(callback: () => void, ms: number): unknown
    clear(handle: unknown): void
  }

  export interface StoreDeps<Usage> {
    /** Calls client.experimental.session.contextUsage({ sessionID, topItems }). */
    fetch(sessionID: string, topItems: 1 | 20): Promise<unknown>
    /** Subscribes to all five event types; returns an unsubscribe function. */
    subscribe(listener: (event: StoreEvent) => void): () => void
    scheduler: Scheduler
    /** Extracts trigger fields from an unparsed Info; `undefined` when unusable. */
    triggerFields(info: unknown): TriggerFields | undefined
    /** Full parse for dialogs; `null` when unrecognised. Milestone 2 passes a stub. */
    parse(info: unknown): Usage | null
  }

  export interface DialogView<Usage> {
    readonly state: 'loading' | 'ready' | 'failed' | 'unsupported'
    readonly usage?: Usage
    readonly info?: unknown
    readonly updating: boolean
    readonly lastUpdated?: Date
    readonly refreshFailed: boolean
  }

  export interface UsageStore<Usage> {
    watchFooter(sessionID: string): () => void
    watchDialog(sessionID: string): () => void
    /** Fresh trigger only (spec § Trigger freshness), else undefined. */
    footerView(
      sessionID: string,
      localModel: ModelRef | undefined,
    ): { trigger: number; limit: number } | undefined
    dialogView(sessionID: string): DialogView<Usage> | undefined
    /** Immediate fetch for `r`. */
    retry(sessionID: string): void
    subscribe(listener: () => void): () => void
    dispose(): void
  }

  export function createUsageStore<Usage>(deps: StoreDeps<Usage>): UsageStore<Usage>
  ```
- [ ] Rules to implement (cite: spec § Trigger freshness, § Live updates "Interest", "Entry storage", "Fetch scheduling", "Read API", "Dispose"):
  - entry = `{ generation, epoch, footerCount, dialogCount, trigger, limit, model, triggerEpoch, settled, lastFetchFailed, inFlight, followUp, timer, dialog: { state, usage, info, updating, lastUpdated, refreshFailed } }`
  - invalidating events (`compaction.ended`, `model.selected`, `revert.committed` for that session; `config.updated` for all) increment `epoch`
  - footer refetch events: the invalidating ones, plus `step.ended` only while not fresh-because-unsettled / last fetch failed / model mismatch. The store cannot know the local model when an event arrives, so remember the last `localModel` passed to `footerView` per entry and use it for the mismatch check.
  - dialog refetch events: `step.ended`, `compaction.ended`, `revert.committed`
  - 500 ms trailing debounce; immediate fetch on first footer registration of a new entry, on `watchDialog`, on `retry`; an immediate fetch clears a pending timer; one in flight; at most one follow-up; `topItems` chosen at request start (20 if `dialogCount > 0`)
  - results: generation mismatch or deleted entry → drop; same epoch → update trigger fields (`settled = model !== undefined`); always update `lastFetchFailed`; with `topItems: 20` and a dialog open → parse; success replaces `usage`+`info` and sets `ready`; `null` parse on first load → `unsupported` (keep `info` as the unrecognised payload for export); later failure → keep data, `refreshFailed = true`
  - notify subscribers after every state change; releases idempotent; delete entry at count 0 (clear timer, drop follow-up); dispose rules
- [ ] Tests (`test/usage-store.check.ts`) with a fake scheduler (`set` pushes to an array; a `tick(ms)` helper runs due callbacks), a fake fetch returning controllable promises (`const deferred = () => { let resolve!, reject!; const promise = new Promise(...); return { promise, resolve, reject } }`), and a fake event source. Write one `test(...)` per bullet in spec § Testing → `usage-store.check.ts` (Scheduling, Interest, Freshness, Notification and dispose). Await a microtask flush (`await Promise.resolve()` twice) after resolving a fetch.
- [ ] Run; pass. `pnpm run check`. If `createUsageStore` breaches fallow complexity, split per-concern helpers (scheduling, results, events) inside the module.
- [ ] Commit: `feat: add a usage store with trigger freshness`

### Task 2.2: Trigger extraction

**Files:** Create `src/core/usage.ts` (minimal), `test/usage.check.ts`

- [ ] Add `export function triggerFields(value: unknown): TriggerFields | undefined` in `src/core/usage.ts`, reading `window.limit` (non-negative integer, required), `window.compactionTrigger` (optional non-negative integer), `window.model` (optional `{ id: string, providerID: string }`). Define `TriggerFields`/`ModelRef` here and have `usage-store.ts` import them from `'../core/usage'` instead of declaring its own.
- [ ] Tests: valid full; no trigger; no model; `limit` missing → `undefined`; mistyped model → `undefined`.
- [ ] Commit: `feat: extract trigger fields from context usage`

### Task 2.3: Solid bridge and reactive footer

**Files:** Modify `src/tui/index.tsx`

Spec § Live updates "Footer", "Read API and change notification", "Footer reactivity"; spec § Footer.

- [ ] In `setup`: create the store:
  ```ts
  const store = createUsageStore({
    fetch: (sessionID, topItems) =>
      context.client.experimental.session.contextUsage({ sessionID, topItems }),
    subscribe: (listener) => {
      const stops = (
        [
          'session.step.ended',
          'session.compaction.ended',
          'session.revert.committed',
          'session.model.selected',
          'config.updated',
        ] as const
      ).map((type) =>
        context.data.on(type, (event) => listener({ type, ...event.data } as StoreEvent)),
      )
      return () => stops.forEach((stop) => stop())
    },
    scheduler: {
      set: (cb, ms) => setTimeout(cb, ms),
      clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    },
    triggerFields,
    parse: () => null, // replaced in Task 3.3
  })
  const [version, setVersion] = createSignal(0)
  const stopStore = store.subscribe(() => setVersion((v) => v + 1))
  ```
  Check the exact `context.data.on` signature and event payload shape in `node_modules/@opencode/plugin/dist` and adapt the mapping (the event's session ID field is `sessionID`).
- [ ] Footer slot `render`:
  ```tsx
  render: (input) => {
    const id = createMemo(() => input.sessionID ?? currentSessionID(context))
    createEffect(on(id, (value) => { if (value) { onCleanup(store.watchFooter(value)) } }))

    const state = createMemo(() => {
      version()
      const sessionID = id()
      const local = usageFor(context, sessionID)
      const server = sessionID ? store.footerView(sessionID, toModelRef(local.assistantModel)) : undefined
      return footerState(local, configFor(sessionID), server)
    })

    return (
      <text fg={/* colour from pressureFeedback[state().pressure.status] */}>
        {footerLabel(state(), state().pressure)}
      </text>
    )
  }
  ```
  Keep the existing try/catch fallback (`ctx --` muted) by wrapping the memo body. `toModelRef` maps `{ providerID, modelID ?? id }` to `{ providerID, id }`.
- [ ] Dispose: `stopStore()`, `store.dispose()`, plus existing cleanups.
- [ ] `pnpm run check`; commit: `feat: footer uses the server compaction trigger and updates reactively`

---

## Milestone 3: parsing, layout, dialog

### Task 3.1: `parseUsage`

**Files:** Modify `src/core/usage.ts`, `test/usage.check.ts`; Create `test/fixtures/context-usage-2.6.7.json`

- [ ] Types (plugin-owned, mirroring spec § Data source):
  ```ts
  export interface UsageItem {
    id: string
    label: string
    tokens: number
    inTok?: number
    outTok?: number
  }
  export interface UsageBucket {
    id: string
    tokens: number
    count: number
    items: UsageItem[]
    inTok?: number
    outTok?: number
  }
  export interface UsageStep {
    seq: number
    prompt: number
    cacheRead: number
    delta: number
    primary?: string
    label: string
  }
  export interface CacheCounts {
    input: number
    cacheRead: number
    cacheWrite: number
  }
  export interface ServerUsage {
    throughSeq: number
    window: {
      measured: number
      limit: number
      compactionTrigger?: number
      reserve?: number
      model?: ModelRef
    }
    cache: { last: CacheCounts; session: CacheCounts }
    buckets: UsageBucket[]
    steps: UsageStep[]
  }
  export function parseUsage(value: unknown): ServerUsage | null
  ```
- [ ] Fixture: the controller (not the subagent) records a real response with the OpenCode CLI and anonymises labels; if it is missing when you reach this step, build a fixture by hand that has every field above, 3 buckets (one with `inTok`/`outTok`, one `agents_local` with `count: 2`), 5 steps (one with negative `delta`), and mark it `"_synthetic": true` at the top level (ignored by the parser).
- [ ] Tests: one per spec § Parsing rules bullet and spec § Testing → `usage.check.ts` list. Then implement with small validator helpers (`isNonNegInt`, `isInt`, `optional(...)`) to keep complexity low.
- [ ] Commit: `feat: parse the experimental context usage response`

### Task 3.2: `layout.ts`

**Files:** Create `src/core/layout.ts`, `test/layout.check.ts`; Modify `src/core/footer.ts` (export `formatTokens`)

Implement spec § Bucket table, § Header, § Stacked bar, § Added over time, § Rows exactly. Pure functions, no theme objects: return palette indices / colour roles (`{ kind: 'bucket', index } | { kind: 'muted' } | { kind: 'faint' }`); the dialog maps them to theme colours.

- [ ] API:
  ```ts
  export type ColorRole = { kind: 'bucket'; index: number } | { kind: 'muted' } | { kind: 'faint' }
  export type ChartMode = 'added' | 'total' | 'cache'
  export interface Header {
    model: string
    usage: string
    cacheHit: string
    pressure: CompactionPressure
    suggestion?: string
  }
  export interface Segment {
    key: string
    width: number
    color: ColorRole
  }
  export interface Bar {
    segments: Segment[]
    used: number
    track: number
    marker?: { column: number; label: string; labelStart: number; corner: '┘' | '└' }
  }
  export interface Row {
    key: string
    label: string
    color: ColorRole
    tokens?: number
    percent?: number
    share?: number
    inShare?: number
    items: { label: string; tokens: number }[]
    more?: { count: number; tokens?: number }
  }
  export interface Group {
    name: 'Session' | 'Setup & rules'
    total?: number
    rows: Row[]
  }
  export interface Rows {
    groups: Group[]
    hidden: boolean
    note?: string
    segmentsAllowed: boolean
  }
  export interface Chart {
    columns: { level: number; color: ColorRole; negative: boolean }[]
    left: string
    peak: string
    right: string
    empty: boolean
  }

  export function buildHeader(
    usage: ServerUsage,
    fallbackModel: string | undefined,
    config: CompactionConfig | undefined,
  ): Header
  export function buildRows(usage: ServerUsage): Rows
  export function buildBar(usage: ServerUsage, rows: Rows, width: number): Bar | undefined
  export function buildChart(usage: ServerUsage, mode: ChartMode, width: number): Chart
  export function remapCursor(
    previousKeys: readonly string[],
    nextKeys: readonly string[],
    cursorKey: string | undefined,
  ): string | undefined
  ```
  `buildHeader` calls `resolvePressure({ tokens: measured, trigger: window.compactionTrigger, config, limits: undefined })`. Levels: `level` 0–24; the dialog turns a level into 3 rows of eighth blocks.
- [ ] Tests: every item in spec § Testing → `layout.check.ts`, with explicit numbers. Examples to include verbatim:
  - Rows: buckets 50+30 with measured 100 → unattributed 20; buckets 60+50 with measured 100 (S=110 ≤ 115) → scaled to 100, unattributed 0; buckets 70+60 with measured 100 (S=130) → `hidden: true`, `segmentsAllowed: false`
  - Bar: width 60, measured 50, limit 100 → used 30, segment widths sum to 30; trigger 80 → marker column 48; trigger 100 → no marker
  - Chart: 4 steps with deltas [100000, 10, 20, 30] → scale 30 (column 0 excluded), column 0 level 24; 3 steps → column 0 included
  - "+K more": 25 items × 3 tokens, 20 listed (60), bucket total 38 → `more: { count: 5 }` (no tokens)
- [ ] Change `formatTokens` in `footer.ts` to `export`.
- [ ] Commit: `feat: lay out context usage for the TUI`

### Task 3.3: Dialog with live updates

**Files:** Create `src/tui/dialog.tsx`; Modify `src/tui/index.tsx`

Spec § Dialog (all subsections), § Error handling (non-export rows).

- [ ] `dialog.tsx` exports `DIALOG_TITLE = 'Context usage'` and `function showUsageDialog(context, store, sessionID, version)`. It:
  - calls `const release = store.watchDialog(sessionID)`; sets an `open` flag; `context.ui.dialog.show(() => <UsageDialog .../>, () => { open = false; release() })`; `context.ui.dialog.set({ size: 'large', centered: true })`
  - reads `store.dialogView(sessionID)` inside memos that also read `version()`
  - renders loading / failed / unsupported / ready states with spec texts verbatim
  - keys on a focused `<scrollbox>` (same pattern as today's `index.tsx` `onKeyDown`): ↑/↓ cursor (by row key), Enter/Space expand, ←/→ chart mode, `r` retry, `e`/`c` toast "Export arrives in the next version." (replaced in Task 4.1), PgUp/PgDn scroll
  - keeps UI state across updates via `remapCursor`; maps `ColorRole` to `theme.categorical[index % n][500]`, `theme.text.muted`, `theme.text.faint`
  - width: `context.renderer.width` minus dialog padding
- [ ] `index.tsx`: pass `parse: parseUsage` to the store; `/context` runs: no session → alert with `DIALOG_TITLE` and "Open a session first, then run /context."; else `showUsageDialog(...)`. Dispose: if the dialog flag is open, `context.ui.dialog.clear()`.
- [ ] Manual smoke test is done by the controller. Subagent: `pnpm run check` green.
- [ ] Commit: `feat: show OpenCode's context usage in the /context dialog`

---

## Milestone 4: export, docs, release

### Task 4.1: Export and copy

**Files:** Create `src/core/export.ts`, `test/export.check.ts`; Modify `src/tui/dialog.tsx`

Spec § Export, § Error handling (export rows), § Privacy.

- [ ] `export.ts`:
  ```ts
  export function stripText(value: unknown): unknown
  export function exportDocument(input: {
    now: Date
    usage: unknown
    raw?: unknown
    rawError?: string
    unrecognised?: boolean
  }): Record<string, unknown>
  export function exportFileName(sessionID: string, now: Date, retry: boolean): string // opencode-context-<id>-<YYYYMMDDTHHMMSSmmmZ>[-1].json
  export function canCopy(json: string): boolean // UTF-8 bytes ≤ 100_000
  ```
  UTF-8 length without `node:`: `new TextEncoder().encode(json).length`.
- [ ] Tests: spec § Testing → `export.check.ts`. Include `canCopy('é'.repeat(50_000))` true (100 000 bytes) and `canCopy('é'.repeat(50_000) + 'a')` false.
- [ ] `dialog.tsx`: `e` → availability rules → `context.client.experimental.session.contextRaw({ sessionID })` (catch → `rawError`) → `writeFile(join(tmpdir(), name), json, { flag: 'wx', mode: 0o600 })`, on `EEXIST` retry with `retry: true`, toast with path. `c` → compact JSON → `canCopy` → `context.renderer.isOsc52Supported()` → `copyToClipboardOSC52(text)` → toasts per spec.
- [ ] Commit: `feat: export and copy context usage`

### Task 4.2: README and changeset

**Files:** Modify `README.md`; Create `.changeset/tui-context-usage.md`

- [ ] Changeset:
  ```md
  ---
  'opencode-context-meter': major
  ---

  Show OpenCode's own context usage in `/context`, and remove the Desktop part.

  - Requires OpenCode 2.6 or later (0.3.0 declared `@opencode/plugin ^2.0.29`).
  - The OpenCode Desktop part is removed; OpenCode Desktop has a native context view.
  - The server part and the `"."`, `./rpc` and `./gui-experimental` exports are removed. Only `./tui` remains.
  - `/context` now reads OpenCode's experimental context-usage API: usage, cache hit, stacked bar with the compaction threshold, an "Added over time" chart, Session and Setup & rules rows, JSON export and clipboard copy. It refreshes while open.
  - The footer uses OpenCode's compaction trigger when known, and its percent now uses `min(context, input)` limits.
  ```
- [ ] README: per spec § Release (What it does, How it works, Privacy field list from spec § Privacy, Requirements, Development). Remove Desktop sections.
- [ ] Commit: `docs: describe the new /context view and the 1.0 changes`

### Task 4.3: Install and manual checks (controller only)

- [ ] `pnpm pack`, install the tarball as a plugin, restart OpenCode, run every item in spec § Testing → "Install check" and "Manual check". Record results in the final report. Do not adjust numbers to fit Desktop; report mismatches.

---

## Self-review notes

- Spec coverage: every spec section maps to a task (Data source → 2.2/3.1; Architecture/Removed → 1.2–1.5; Bucket table/Dialog → 3.2/3.3; Parsing → 3.1; Pressure → 1.3; Freshness/Live updates → 2.1/2.3; Export/Privacy → 4.1/4.2; Footer → 1.4/2.3; Testing → per task; Release → 1.1/1.5/4.2; Implementation order → milestones).
- Task 2.1 depends on `ModelRef`/`TriggerFields` defined in Task 2.2; do 2.2 first if you prefer, or define them in `usage.ts` at the start of 2.1.
