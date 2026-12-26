// @jsxImportSource @opentui/solid
import { Plugin, usePlugin } from '@opencode/plugin/tui'
import { batch, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js'
import { effectiveCompactionConfig, type CompactionConfig } from '../core/advice.ts'
import {
  footerLabel,
  footerState,
  pressureFeedback,
  resolveUsage,
  type ModelRefLike,
} from '../core/footer.ts'
import { parseUsage, triggerFields, type ModelRef } from '../core/usage.ts'
import { DIALOG_TITLE, showUsageDialog } from './dialog.tsx'
import { createUsageStore } from './usage-store.ts'

type TuiContext = ReturnType<typeof usePlugin>

function currentSessionID(context: TuiContext): string | undefined {
  const route = context.ui.router.current()

  return route.type === 'session' ? route.sessionID : undefined
}

function fallbackModel(context: TuiContext, sessionID: string): ModelRefLike | undefined {
  return context.ui.model.current() ?? context.data.session.get(sessionID)?.model
}

function usageFor(context: TuiContext, sessionID: string | undefined) {
  if (!sessionID) {
    return resolveUsage([], undefined, undefined)
  }

  const location = context.data.session.get(sessionID)?.location ?? context.location

  return resolveUsage(
    context.data.session.message.list(sessionID),
    context.data.location.model.list(location),
    fallbackModel(context, sessionID),
  )
}

function toModelRef(model: ModelRefLike | undefined): ModelRef | undefined {
  if (!model) {
    return undefined
  }

  const id = model.modelID ?? model.id

  return id === undefined ? undefined : { id, providerID: model.providerID }
}

// The client sets no deadline, and the store allows one usage request in flight per session, so a
// request that never settles would block every later refresh and `r`.
const requestDeadline = () => ({ signal: AbortSignal.timeout(15_000) })

function locationFor(
  context: TuiContext,
  sessionID: string | undefined,
  fallback: NonNullable<TuiContext['location']>,
) {
  return (sessionID && context.data.session.get(sessionID)?.location) || fallback
}

export default Plugin.define({
  id: 'valerio.context-meter',
  setup(context) {
    const location = context.location ?? context.data.location.default()
    const [configs, setConfigs] = createSignal<Record<string, CompactionConfig | undefined>>({})
    const pending = new Set<string>()
    let generation = 0

    const loadConfig = (current: typeof location) => {
      const key = current.directory

      if (!(key in configs()) && !pending.has(key)) {
        pending.add(key)
        const started = generation

        void context.client.config
          .get({ location: current }, requestDeadline())
          .then(effectiveCompactionConfig)
          .catch(() => undefined)
          .then((config) => {
            if (generation === started) {
              pending.delete(key)
              setConfigs((previous) => ({ ...previous, [key]: config }))
            }
          })
      }
    }

    const store = createUsageStore({
      fetch: (sessionID, topItems) =>
        context.client.experimental.session.contextUsage(
          { sessionID, topItems },
          requestDeadline(),
        ),
      subscribe(listener) {
        const sessionEvents = [
          'session.step.ended',
          'session.compaction.ended',
          'session.revert.committed',
          'session.model.selected',
        ] as const
        const stops = sessionEvents.map((name) =>
          context.data.on(name, (event) =>
            listener({ type: event.type, sessionID: event.data.sessionID }),
          ),
        )

        stops.push(
          context.data.on('config.updated', (event) => {
            batch(() => {
              generation += 1
              pending.clear()
              setConfigs({})
              listener({ type: event.type })
            })
          }),
        )

        return () => stops.forEach((stop) => stop())
      },
      scheduler: {
        set: (callback, ms) => setTimeout(callback, ms),
        clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
      triggerFields,
      parse: parseUsage,
    })
    const [version, setVersion] = createSignal(0)
    const stopStore = store.subscribe(() => setVersion((previous) => previous + 1))

    void context.data.location.model.sync(location).catch(() => {})

    const stopSlot = context.ui.slot({
      append: 'prompt.footer.status',
      render: (input) => {
        const id = createMemo(() => input.sessionID ?? currentSessionID(context))
        const configLocation = createMemo(() => locationFor(context, id(), location))

        createEffect(
          on(id, (sessionID) => {
            if (sessionID) {
              onCleanup(store.watchFooter(sessionID))
            }
          }),
        )
        createEffect(() => loadConfig(configLocation()))

        const status = createMemo(() => {
          version()

          try {
            const sessionID = id()
            const local = usageFor(context, sessionID)
            const config = configs()[configLocation().directory]
            const server = sessionID
              ? store.footerView(sessionID, toModelRef(local.assistantModel))
              : undefined
            const state = footerState(local, config, server)
            const feedback = pressureFeedback[state.pressure.status]
            const color = feedback
              ? context.theme.text.feedback[feedback].base
              : context.theme.text.muted

            return { label: footerLabel(state, state.pressure), color }
          } catch {
            return { label: 'ctx --', color: context.theme.text.muted }
          }
        })

        return <text fg={status().color}>{status().label}</text>
      },
    })

    let closeUsageDialog: (() => void) | undefined

    function openUsageDialog() {
      const sessionID = currentSessionID(context)

      if (!sessionID) {
        return context.ui.dialog.alert({
          title: DIALOG_TITLE,
          message: 'Open a session first, then run /context.',
        })
      }

      closeUsageDialog = showUsageDialog({
        context,
        store,
        sessionID,
        version,
        modelLabel: () => usageFor(context, sessionID).modelLabel,
        loadConfig() {
          const current = locationFor(context, sessionID, location)

          loadConfig(current)

          return configs()[current.directory]
        },
      })
    }

    context.keymap.layer(() => ({
      mode: 'global',
      commands: [
        {
          id: 'context-meter.show',
          title: 'Show context usage',
          group: 'Context',
          palette: true,
          slash: { name: 'context' },
          run: openUsageDialog,
        },
      ],
    }))

    return () => {
      generation += 1
      stopStore()
      store.dispose()
      closeUsageDialog?.()
      stopSlot()
    }
  },
})
