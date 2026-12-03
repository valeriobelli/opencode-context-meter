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
import { createMemo, createSignal, For, mapArray, onCleanup, Show, untrack } from 'solid-js'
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
  nextReportRequest,
  settleReport,
  type LoadedReport,
  type ModelRefLike,
  type ReportRequest,
  type ReportTab,
} from './view.ts'

type GuiContext = Pick<ReturnType<typeof usePlugin>, 'sessions' | 'screen'>
type RequestFor = ReportRequest & { readonly session: MountedSession }
type LocationRef = NonNullable<MountedSession['location']>

const TAB_ID = 'report'

const toneFor = {
  low: undefined,
  warning: 'warning',
  urgent: 'danger',
  unknown: undefined,
  disabled: undefined,
} as const

function sessionInfo(session: MountedSession) {
  return session.server.data.session.get(session.id)
}

/** The session's location, else its workspace directory, so reads never fall back to the server default. */
function sessionLocation(session: MountedSession): LocationRef {
  return (
    sessionInfo(session)?.location ??
    session.location ?? { directory: session.directory as LocationRef['directory'] }
  )
}

/** The model shown before any usage: the composer's choice for the routed session, else the session's model. */
function fallbackModel(ctx: GuiContext, session: MountedSession): ModelRefLike | undefined {
  const routed = ctx.sessions.current()?.key === session.key

  return (
    (routed ? ctx.screen.current()?.composer.model() : undefined) ?? sessionInfo(session)?.model
  )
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
      'panel.stale': 'Showing the last complete report: the session changed while loading.',
      'pill.title': 'Context window usage and compaction pressure',
    },
  },
  setup(ctx) {
    // Effective compaction config per server + directory, loaded with the model list on first use.
    const [configs, setConfigs] = createStore<Record<string, CompactionConfig | null>>({})
    const pending = new Set<string>()
    const generations = new Map<string, number>()

    const configFor = (session: MountedSession): CompactionConfig | undefined => {
      const location = sessionLocation(session)
      const server = session.server.id
      const key = `${server}\n${location.directory}`
      const cached = configs[key]

      if (cached === undefined && !pending.has(key)) {
        pending.add(key)
        const started = generations.get(server) ?? 0

        void session.server.data.location.model.sync(location).catch(() => {})

        void session.server.client.config
          .get({ location })
          .then(effectiveCompactionConfig)
          .catch(() => null)
          .then((config) => {
            pending.delete(key)

            if ((generations.get(server) ?? 0) === started) {
              setConfigs(key, config)
            }
          })
      }

      return cached ?? undefined
    }

    // Invalidate one server's cached configs when that server reports a config change.
    const invalidate = (server: string) => {
      const prefix = `${server}\n`

      generations.set(server, (generations.get(server) ?? 0) + 1)

      for (const key of pending) {
        if (key.startsWith(prefix)) {
          pending.delete(key)
        }
      }

      setConfigs((previous) =>
        Object.fromEntries(
          Object.entries(previous).map(([key, value]) => [
            key,
            key.startsWith(prefix) ? undefined : value,
          ]),
        ),
      )
    }

    const subscriptions = mapArray(
      () => ctx.servers.list(),
      (server) =>
        createKeyed(
          () => ctx.servers.get(server)?.data,
          (data) => onCleanup(data.on('config.updated', () => invalidate(server))),
        ),
    )

    createMemo(subscriptions)

    const usageFor = (session: MountedSession) => {
      const data = session.server.data

      return resolveUsage(
        data.session.message.list(session.id),
        data.location.model.list(sessionLocation(session)),
        fallbackModel(ctx, session),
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

  // Reload when the session changes, on Refresh, and once a run ends with new usage.
  const request = createMemo<RequestFor>((previous) => {
    const session = props.session
    const data = session.server.data
    const step = data.session.message
      .list(session.id)
      .findLast((message) => message.type === 'assistant' && message.tokens)

    return nextReportRequest(
      previous,
      { session, sessionKey: session.key, step: step?.id ?? '', refresh: refresh() },
      data.session.status(session.id) === 'running',
    )
  })

  const report = createLatest(request, async ({ session }): Promise<LoadedReport> => {
    const data = session.server.data
    const client = session.server.client
    const sessionID = session.id
    const location = sessionLocation(session)

    await Promise.allSettled([
      data.session.sync(sessionID),
      data.session.message.sync(sessionID),
      data.location.model.sync(location),
    ])

    const pages = await loadReport({
      readServerMessages: () => client.session.context({ sessionID }),
      cachedMessages: () => data.session.message.list(sessionID),
      models: () => data.location.model.list(location),
      fallbackModel: () => fallbackModel(ctx, session),
      readConfig: () => client.config.get({ location }),
      readSnapshot: () =>
        client
          .rpc(ContextMeter)
          .composition({ sessionID }, { location }) as Promise<RequestSnapshot | null>,
      status: () => data.session.status(sessionID),
    })

    return settleReport(
      untrack(() => report.latest),
      session.key,
      pages,
    )
  })

  // Only show a result that belongs to the session on screen.
  const current = () => {
    const latest = report.latest

    return latest?.sessionKey === props.session.key ? latest : undefined
  }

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
      <Show when={report.error && !report.loading}>
        <span>{ctx.t('panel.failed')}</span>
      </Show>
      <Show
        when={current()}
        fallback={<Show when={!report.error}>{<ui.Loader size="normal" />}</Show>}
      >
        {(loaded) => (
          <Show when={loaded().pages} fallback={<span>{ctx.t('panel.changed')}</span>}>
            {(pages) => (
              <>
                <Show when={loaded().stale}>
                  <span>{ctx.t('panel.stale')}</span>
                </Show>
                <ui.Markdown text={pageMarkdown(pages()[selected()])} />
              </>
            )}
          </Show>
        )}
      </Show>
    </div>
  )
}
