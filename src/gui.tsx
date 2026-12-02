// @jsxImportSource solid-js
/* oxlint-disable typescript/unbound-method -- ctx.ui members are Solid components the SDK types as interface methods; they never use `this`. */
import {
  Command,
  ComposerPill,
  MenuItem,
  Panel,
  Plugin,
  createKeyed,
  createLatest,
  usePlugin,
  type MountedSession,
  type PanelTab,
} from '@opencode/plugin/gui'
import { createSignal, For, onCleanup, Show } from 'solid-js'
import { createStore } from 'solid-js/store'
import { effectiveCompactionConfig, type CompactionConfig } from './advice.ts'
import { ContextMeter } from './rpc.ts'
import type { RequestSnapshot } from './index.ts'
import {
  DIALOG_TITLE,
  REPORT_TABS,
  footerLabel,
  loadReport,
  meter,
  pageMarkdown,
  resolveUsage,
  type ModelRefLike,
  type ReportTab,
} from './view.ts'

const TAB_ID = 'report'

const toneFor = {
  low: undefined,
  warning: 'warning',
  urgent: 'danger',
  unknown: undefined,
  disabled: undefined,
} as const

function sessionData(session: MountedSession) {
  const data = session.server.data
  const info = () => data.session.get(session.id)
  const location = () => info()?.location ?? session.location

  return { data, info, location }
}

export default Plugin.define({
  i18n: {
    en: {
      'command.show': 'Show estimated context composition',
      'command.group': 'Context',
      'panel.title': 'Context',
      'panel.refresh': 'Refresh',
      'panel.changed': 'The session changed while loading. Refresh for an updated report.',
      'panel.failed': 'Unable to read context usage for this session.',
      'pill.title': 'Context window usage and compaction pressure',
    },
  },
  setup(ctx) {
    // Effective compaction config per server + directory; cleared when the config changes.
    const [configs, setConfigs] = createStore<Record<string, CompactionConfig | null>>({})
    const pending = new Set<string>()
    let generation = 0

    const configFor = (session: MountedSession): CompactionConfig | undefined => {
      const { location } = sessionData(session)
      const ref = location()

      if (!ref) {
        return undefined
      }

      const key = `${session.server.id}\n${ref.directory}`
      const cached = configs[key]

      if (cached === undefined && !pending.has(key)) {
        pending.add(key)
        const started = generation

        void session.server.client.config
          .get({ location: ref })
          .then(effectiveCompactionConfig)
          .catch(() => null)
          .then((config) => {
            pending.delete(key)

            if (generation === started) {
              setConfigs(key, config)
            }
          })
      }

      return cached ?? undefined
    }

    createKeyed(
      () => ctx.servers.get('sidecar')?.data,
      (data) =>
        onCleanup(
          data.on('config.updated', () => {
            generation += 1
            pending.clear()

            setConfigs((previous) =>
              Object.fromEntries(Object.keys(previous).map((key) => [key, undefined])),
            )
          }),
        ),
    )

    const fallbackModel = (session: MountedSession): ModelRefLike | undefined => {
      const selected = ctx.screen.current()?.composer.model()

      return (
        (ctx.sessions.current()?.key === session.key ? selected : undefined) ??
        sessionData(session).info()?.model
      )
    }

    const usageFor = (session: MountedSession) => {
      const { data, location } = sessionData(session)

      return resolveUsage(
        data.session.message.list(session.id),
        data.location.model.list(location()),
        fallbackModel(session),
      )
    }

    const open = (session: MountedSession | undefined) => {
      if (session) {
        ctx.layout.open(`${ctx.id}:${TAB_ID}`, session, { tab: 'select' })
      }
    }

    ctx.add(ComposerPill, {
      id: 'meter',
      show: (input) => {
        try {
          const { report, pressure } = meter(usageFor(input.session), configFor(input.session))

          return {
            label: footerLabel(report, pressure),
            tone: toneFor[pressure.status],
            title: ctx.t('pill.title'),
            run: () => open(input.session),
          }
        } catch {
          return { label: 'ctx --', run: () => open(input.session) }
        }
      },
    })

    ctx.add(Command, (): Command => ({
      id: 'show',
      title: ctx.t('command.show'),
      group: ctx.t('command.group'),
      keywords: 'context tokens window compaction',
      slash: { name: 'context' },
      enabled: !!ctx.sessions.current(),
      run: () => open(ctx.sessions.current()),
    }))

    ctx.add(MenuItem, (): MenuItem => {
      const session = ctx.sessions.current()

      return {
        menu: 'session.panel',
        id: 'open',
        title: ctx.t('panel.title'),
        icon: 'status',
        keybind: `${ctx.id}.show`,
        opened: !!session && ctx.layout.state(`${ctx.id}:${TAB_ID}`, session) !== 'closed',
        run: () => open(session),
      }
    })

    const tab: PanelTab = {
      id: TAB_ID,
      get title() {
        return ctx.t('panel.title')
      },
      closable: 'hover',
    }

    ctx.add(Panel, {
      id: TAB_ID,
      region: 'side',
      width: 'narrow',
      list: (input) => (input.open.includes(TAB_ID) ? [tab] : []),
      render: (props) => <ReportView session={props.session} />,
    })
  },
})

function ReportView(props: { readonly session: MountedSession }) {
  const ctx = usePlugin()
  const ui = ctx.ui
  const [selected, setSelected] = createSignal<ReportTab>('Overview')
  const [refresh, setRefresh] = createSignal(0)

  // Reload when the session changes, when a new assistant step reports usage, or on Refresh.
  const source = () => {
    const session = props.session
    const messages = session.server.data.session.message.list(session.id)
    const latest = messages.findLast((message) => message.type === 'assistant' && message.tokens)

    return { session, key: `${session.key}\n${latest?.id ?? ''}\n${refresh()}` }
  }

  const report = createLatest(
    () => source().key,
    async () => {
      const { session } = source()
      const { data, info } = sessionData(session)
      const client = session.server.client
      const sessionID = session.id
      const location = info()?.location ?? session.location

      await Promise.allSettled([
        data.session.sync(sessionID),
        data.session.message.sync(sessionID),
        data.location.model.sync(location),
      ])

      return loadReport({
        readMessages: async () => {
          try {
            const res = await client.session.context({ sessionID })

            return Array.isArray(res) ? res : []
          } catch {
            return data.session.message.list(sessionID)
          }
        },
        readServerMessages: () => client.session.context({ sessionID }),
        models: () => data.location.model.list(location),
        fallbackModel: () => info()?.model,
        readConfig: () => client.config.get({ location }),
        readSnapshot: () =>
          client
            .rpc(ContextMeter)
            .composition({ sessionID }, { location }) as Promise<RequestSnapshot | null>,
        status: () => data.session.status(sessionID),
      })
    },
  )

  return (
    <div
      style={{
        display: 'flex',
        'flex-direction': 'column',
        gap: '12px',
        padding: '12px',
        overflow: 'auto',
        height: '100%',
      }}
    >
      <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
        <strong style={{ flex: '1' }}>{DIALOG_TITLE}</strong>
        <ui.IconButton
          icon="refresh"
          label={ctx.t('panel.refresh')}
          variant="ghost"
          size="small"
          busy={report.loading}
          onClick={() => setRefresh((value) => value + 1)}
        />
      </div>
      <div style={{ display: 'flex', gap: '4px', 'flex-wrap': 'wrap' }}>
        <For each={REPORT_TABS}>
          {(name) => (
            <ui.Button
              size="small"
              variant={selected() === name ? 'neutral' : 'ghost-muted'}
              onClick={() => setSelected(name)}
            >
              {name}
            </ui.Button>
          )}
        </For>
      </div>
      <Show
        when={report.latest !== undefined}
        fallback={
          <Show when={report.error} fallback={<ui.Loader size="normal" />}>
            <span>{ctx.t('panel.failed')}</span>
          </Show>
        }
      >
        <Show when={report.latest} fallback={<span>{ctx.t('panel.changed')}</span>}>
          {(pages) => <ui.Markdown text={pageMarkdown(pages()[selected()])} />}
        </Show>
      </Show>
    </div>
  )
}
