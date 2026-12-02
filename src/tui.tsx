// @jsxImportSource @opentui/solid
import { Plugin, usePlugin } from '@opencode/plugin/tui'
import { createSignal, For, Show } from 'solid-js'
import { effectiveCompactionConfig, type CompactionConfig } from './advice.ts'
import { ContextMeter } from './rpc.ts'
import type { RequestSnapshot } from './index.ts'
import {
  DIALOG_TITLE,
  REPORT_TABS,
  footerLabel,
  loadReport,
  meter,
  pressureFeedback,
  resolveUsage,
  type ModelRefLike,
  type ReportPages,
  type ViewMessage,
} from './view.ts'

type TuiContext = ReturnType<typeof usePlugin>
type Location = NonNullable<TuiContext['location']>

function currentSessionID(context: TuiContext): string | undefined {
  const route = context.ui.router.current()

  return route.type === 'session' ? route.sessionID : undefined
}

function fallbackModel(context: TuiContext, sessionID: string): ModelRefLike | undefined {
  return context.ui.model.current() ?? context.data.session.get(sessionID)?.model
}

function usageFor(context: TuiContext, sessionID: string, messages?: readonly ViewMessage[]) {
  const location = context.data.session.get(sessionID)?.location ?? context.location

  return resolveUsage(
    messages ?? context.data.session.message.list(sessionID),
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
    const usage = activeID
      ? usageFor(context, activeID)
      : {
          promptTokens: undefined,
          contextLimit: undefined,
          limits: undefined,
          modelLabel: undefined,
        }
    const { report, pressure } = meter(usage, config)
    const feedback = pressureFeedback[pressure.status]
    const color = feedback ? context.theme.text.feedback[feedback].base : context.theme.text.muted

    return <text fg={color}>{footerLabel(report, pressure)}</text>
  } catch {
    return <text fg={context.theme.text.muted}>ctx --</text>
  }
}

function showReport(context: TuiContext, messages: ReportPages) {
  const { dialog } = context.ui

  function ReportDialog() {
    const [selected, setSelected] = createSignal(0)
    const page = () => messages[REPORT_TABS[selected()]!]
    let scrollbox: { scrollTo(position: number): void } | undefined

    return (
      <box padding={1} paddingLeft={2} paddingRight={2} gap={1}>
        <text fg={context.theme.text.base}>
          <b>{DIALOG_TITLE}</b>
        </text>
        <box flexDirection="row" gap={2}>
          <For each={REPORT_TABS}>
            {(tab, index) => (
              <box>
                <text
                  fg={index() === selected() ? context.theme.text.base : context.theme.text.muted}
                >
                  {tab}
                </text>
                <text fg={context.theme.text.action.primary.base}>
                  {index() === selected() ? '─'.repeat(tab.length) : ' '.repeat(tab.length)}
                </text>
              </box>
            )}
          </For>
        </box>
        <scrollbox
          ref={(element) => {
            scrollbox = element
          }}
          focused
          maxHeight={Math.max(3, context.renderer.height - 10)}
          onKeyDown={(event) => {
            if (event.name === 'left' || event.name === 'right') {
              setSelected(
                (current) =>
                  (current + (event.name === 'right' ? 1 : REPORT_TABS.length - 1)) %
                  REPORT_TABS.length,
              )
              scrollbox?.scrollTo(0)
              event.preventDefault()
              event.stopPropagation()
            }
          }}
        >
          <box gap={1} width="100%">
            <Show when={page().summary}>
              <text fg={context.theme.text.muted} wrapMode="word">
                {page().summary}
              </text>
            </Show>
            <For each={page().categories}>
              {(category) => (
                <box width="100%">
                  <box flexDirection="row" width="100%" gap={2}>
                    <text fg={context.theme.text.base} flexGrow={1} flexShrink={1} wrapMode="word">
                      <b>{category.name}</b>
                    </text>
                    <text fg={context.theme.text.base} flexShrink={0}>
                      <b>{category.value}</b>
                    </text>
                  </box>
                  <For each={category.items}>
                    {(item) => (
                      <box flexDirection="row" width="100%" paddingLeft={2} gap={2}>
                        <text
                          fg={context.theme.text.base}
                          flexGrow={1}
                          flexShrink={1}
                          wrapMode="word"
                        >
                          {item.name}
                        </text>
                        <text fg={context.theme.text.base} flexShrink={0}>
                          {item.value}
                        </text>
                      </box>
                    )}
                  </For>
                </box>
              )}
            </For>
            <For each={page().notes}>
              {(note) => (
                <text fg={context.theme.text.muted} wrapMode="word">
                  {note}
                </text>
              )}
            </For>
          </box>
        </scrollbox>
        <text fg={context.theme.text.muted}>←/→ tabs · ↑/↓ scroll · Esc close</text>
      </box>
    )
  }

  dialog.show(() => <ReportDialog />)
  dialog.set({ size: 'large', centered: true })
}

async function openContextReport(context: TuiContext, location: Location) {
  try {
    const sessionID = currentSessionID(context)

    if (!sessionID) {
      await context.ui.dialog.alert({
        title: DIALOG_TITLE,
        message: 'Open a session first, then run /context.',
      })

      return
    }

    await Promise.allSettled([
      context.data.session.sync(sessionID),
      context.data.session.message.sync(sessionID),
      context.data.location.model.sync(location),
    ])

    const sessionLocation = locationFor(context, sessionID, location)
    const pages = await loadReport({
      readMessages: async () => {
        try {
          const res = await context.client.session.context({ sessionID })

          return Array.isArray(res) ? res : []
        } catch {
          return context.data.session.message.list(sessionID)
        }
      },
      readServerMessages: () => context.client.session.context({ sessionID }),
      models: () => context.data.location.model.list(sessionLocation),
      fallbackModel: () => fallbackModel(context, sessionID),
      readConfig: () => context.client.config.get({ location: sessionLocation }),
      readSnapshot: () =>
        context.client
          .rpc(ContextMeter)
          .composition(
            { sessionID },
            { location: sessionLocation },
          ) as Promise<RequestSnapshot | null>,
      status: () => context.data.session.status(sessionID),
    })

    if (pages === null) {
      await context.ui.dialog.alert({
        title: DIALOG_TITLE,
        message: 'The session changed while loading. Run /context again for an updated report.',
      })

      return
    }

    showReport(context, pages)
  } catch {
    context.ui.toast.show({
      title: 'Context meter',
      message: 'Unable to read context usage for this session.',
      variant: 'warning',
    })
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
          title: 'Show estimated context composition',
          group: 'Context',
          palette: true,
          slash: { name: 'context' },
          run: () => openContextReport(context, location),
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
