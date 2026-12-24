// @jsxImportSource @opentui/solid
import { Plugin, usePlugin } from '@opencode/plugin/tui'
import { createSignal } from 'solid-js'
import { effectiveCompactionConfig, type CompactionConfig } from '../core/advice'
import {
  footerLabel,
  footerState,
  pressureFeedback,
  resolveUsage,
  type ModelRefLike,
} from '../core/footer'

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

function renderFooterStatus(
  context: TuiContext,
  sessionID: string | undefined,
  config: CompactionConfig | undefined,
) {
  try {
    const activeID = sessionID ?? currentSessionID(context)
    const state = footerState(usageFor(context, activeID), config)
    const feedback = pressureFeedback[state.pressure.status]
    const color = feedback ? context.theme.text.feedback[feedback].base : context.theme.text.muted

    return <text fg={color}>{footerLabel(state, state.pressure)}</text>
  } catch {
    return <text fg={context.theme.text.muted}>ctx --</text>
  }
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
    const [configs, setConfigs] = createSignal<Record<string, CompactionConfig | undefined>>({})
    const pending = new Set<string>()
    let generation = 0

    const configFor = (sessionID: string | undefined) => {
      const current = locationFor(context, sessionID, location)
      const key = current.directory
      const cached = configs()

      if (!(key in cached) && !pending.has(key)) {
        pending.add(key)
        const started = generation

        void context.client.config
          .get({ location: current })
          .then(effectiveCompactionConfig)
          .catch(() => undefined)
          .then((config) => {
            pending.delete(key)

            if (generation === started) {
              setConfigs((previous) => ({ ...previous, [key]: config }))
            }
          })
      }

      return cached[key]
    }

    const stopConfig = context.data.on('config.updated', () => {
      generation += 1
      pending.clear()
      setConfigs({})
    })

    void context.data.location.model.sync(location).catch(() => {})

    const stopSlot = context.ui.slot({
      append: 'prompt.footer.status',
      render: (input) =>
        renderFooterStatus(
          context,
          input.sessionID,
          configFor(input.sessionID ?? currentSessionID(context)),
        ),
    })

    context.keymap.layer(() => ({
      mode: 'global',
      commands: [
        {
          id: 'context-meter.show',
          title: 'Show context usage',
          group: 'Context',
          palette: true,
          slash: { name: 'context' },
          run: () =>
            context.ui.dialog.alert({
              title: 'Context usage',
              message: 'The context view is being rebuilt in this version.',
            }),
        },
      ],
    }))

    return () => {
      generation += 1
      stopConfig()
      stopSlot()
    }
  },
})
