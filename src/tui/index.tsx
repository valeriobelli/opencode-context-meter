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
import { createConfigCache } from './config-cache.ts'
import { requestDeadline } from './request-deadline.ts'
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
    const [configVersion, setConfigVersion] = createSignal(0)
    const configs = createConfigCache({
      read: (current: typeof location) =>
        context.client.config
          .get({ location: current }, requestDeadline())
          .then(effectiveCompactionConfig),
      onChange: () => setConfigVersion((previous) => previous + 1),
    })

    const configFor = (current: typeof location): CompactionConfig | undefined => {
      configVersion()

      return configs.get(current)
    }

    const store = createUsageStore({
      fetch: (sessionID, topItems) =>
        context.client.experimental.session.contextUsage(
          { sessionID, topItems },
          requestDeadline(),
        ),
      subscribe(listener) {
        const sessionEvents = [
          'session.compaction.ended',
          'session.revert.committed',
          'session.model.selected',
          // `/cd` keeps the session ID, but the new directory's config can change the trigger.
          'session.moved',
        ] as const
        const stops = sessionEvents.map((name) =>
          context.data.on(name, (event) =>
            listener({ type: event.type, sessionID: event.data.sessionID }),
          ),
        )

        stops.push(
          // The step's model lets the store decide on a refetch before the footer re-renders.
          context.data.on('session.step.ended', (event) => {
            const { sessionID, assistantMessageID } = event.data
            const message = context.data.session.message.get(sessionID, assistantMessageID)

            // A settled footer gets no store update on a step, so retry a failed config read here.
            configs.load(locationFor(context, sessionID, location))

            listener({
              type: event.type,
              sessionID,
              model: message?.type === 'assistant' ? toModelRef(message.model) : undefined,
            })
          }),
          context.data.on('config.updated', (event) => {
            batch(() => {
              configs.invalidate()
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

        // A failed read leaves the directory unset, so each store update retries it.
        createEffect(() => {
          version()
          configs.load(configLocation())
          // The footer estimates from this location's models until a fresh trigger arrives.
          void context.data.location.model.sync(configLocation()).catch(() => {})
        })

        const status = createMemo(() => {
          version()

          try {
            const sessionID = id()
            const local = usageFor(context, sessionID)
            const config = configFor(configLocation())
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

          configs.load(current)

          return configFor(current)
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
      stopStore()
      store.dispose()
      closeUsageDialog?.()
      stopSlot()
    }
  },
})
