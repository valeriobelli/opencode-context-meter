import plugin from '@opencode/plugin'
import ui from '@opencode/ui'
import { effectiveCompactionConfig, type CompactionConfig } from '../core/advice.ts'
import {
  COMPOSITION_RPC,
  rpcOutput,
  type RequestSnapshot,
  type RpcResponseBody,
} from '../core/request.ts'
import {
  DIALOG_TITLE,
  REPORT_TABS,
  footerLabel,
  loadReport,
  meter,
  nextReportRequest,
  pageMarkdown,
  fallbackModelRef,
  reportPanel,
  resolveUsage,
  sessionUsageMessages,
  settleReport,
  shouldStartReportLoad,
  type LoadedReport,
  type ModelInfoLike,
  type ReportPages,
  type ReportRequest,
  type ReportTab,
} from '../core/view.ts'

const PANEL_ID = 'report'

const toneFor = {
  low: undefined,
  warning: 'warning',
  urgent: 'danger',
  unknown: undefined,
  disabled: undefined,
} as const

interface ReportState {
  request?: ReportRequest
  refresh: number
  attempt: number
  loading: boolean
  failed: boolean
  latest?: LoadedReport
  tab: ReportTab
}

const sessionKey = (session: Session) => `${session.serverId}\n${session.id}`

const requestOptions = (session: Session): ServerRequestOptions => ({
  server: session.serverId,
  directory: session.directory,
})

function jsonOf<T>(response: ServerResponse<T>): T {
  if (!response.ok || response.json === undefined) {
    throw new Error(response.error ?? `HTTP ${response.status}`)
  }

  return response.json
}

export default plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService('Sessions')
  const Server = ctx.GetService('Server')
  const Layout = ctx.GetService('Layout')
  const Composer = ctx.GetService('Composer')
  const Models = ctx.GetService('Models')
  const I18n = ctx.GetService('I18n')
  const changed = ctx.CreateSignal()
  const catalog = ctx.CreateSignal()
  const configs = ctx.CreateSignal()
  const states = new Map<string, ReportState>()

  Models.Changed.Connect(() => catalog.Fire())
  Server.OnEvent('config.updated', { allServers: true }).Connect(() => configs.Fire())
  I18n.Changed.Connect(() => changed.Fire())

  // `Resource` has no location option, so the location goes in the query as @opencode/client encodes it.
  const located = (path: string, session: Session) =>
    `${path}?location%5Bdirectory%5D=${Server.EncodeUri(session.directory)}`

  const fallbackModel = (session: Session) =>
    fallbackModelRef(Sessions.Routed()?.id === session.id ? Composer.Model() : null, session)

  // Cached GETs that are safe to read while drawing; the window redraws when they land.
  const modelsFor = (session: Session): ModelInfoLike[] | undefined =>
    Server.Resource<{ data?: ModelInfoLike[] }>(located('/api/model', session), catalog.Version(), {
      server: session.serverId,
    }).json?.data

  const configFor = (session: Session): CompactionConfig | undefined => {
    const entries = Server.Resource<Parameters<typeof effectiveCompactionConfig>[0]>(
      located('/api/config', session),
      configs.Version(),
      { server: session.serverId },
    ).json

    return Array.isArray(entries) ? effectiveCompactionConfig(entries) : undefined
  }

  const stateFor = (session: Session): ReportState => {
    const key = sessionKey(session)
    const state = states.get(key) ?? {
      refresh: 0,
      attempt: 0,
      loading: false,
      failed: false,
      tab: 'Overview',
    }

    states.set(key, state)

    return state
  }

  const readPages = async (session: Session): Promise<ReportPages | null> => {
    const options = requestOptions(session)
    const get = async <T>(path: string) =>
      jsonOf(await Server.RequestAsync<T>('GET', path, undefined, options))
    const models = await get<{ data?: ModelInfoLike[] }>(located('/api/model', session)).catch(
      () => undefined,
    )

    return loadReport({
      readServerMessages: async () =>
        (await get<{ data: unknown }>(`/api/session/${Server.EncodeUri(session.id)}/context`)).data,
      // The desktop keeps no message cache for plugins, so a failed context read fails the report.
      models: () => models?.data,
      fallbackModel: () => fallbackModel(session),
      readConfig: () => get(located('/api/config', session)),
      readSnapshot: async () =>
        rpcOutput(
          jsonOf(
            await Server.RpcAsync<RpcResponseBody<RequestSnapshot | null>>(
              COMPOSITION_RPC.id,
              COMPOSITION_RPC.method,
              { sessionID: session.id },
              options,
            ),
          ),
        ),
      status: () => (Sessions.Get(session.id, session.serverId)?.busy ? 'running' : 'idle'),
    })
  }

  const start = (session: Session, state: ReportState, request: ReportRequest) => {
    const attempt = state.attempt + 1

    Object.assign(state, { request, attempt, loading: true })
    changed.Fire()

    task.spawn(async () => {
      const result = await readPages(session).then(
        (pages) => ({ pages }),
        (error: unknown) => {
          console.warn(
            'context-meter: could not load the report',
            { sessionId: session.id, serverId: session.serverId, attempt },
            error,
          )

          return undefined
        },
      )

      if (state.attempt === attempt) {
        if (result) {
          state.latest = settleReport(state.latest, sessionKey(session), result.pages)
        }

        Object.assign(state, { loading: false, failed: !result })
        changed.Fire()
      }
    })
  }

  const reload = (session: Session) => {
    const state = stateFor(session)
    const next = nextReportRequest(
      state.request,
      {
        sessionKey: sessionKey(session),
        step: session.usageMessageId ?? '',
        refresh: state.refresh,
      },
      session.busy,
    )

    if (shouldStartReportLoad(state, state.request, next)) {
      start(session, state, next)
    }
  }

  const refresh = (session: Session) => {
    stateFor(session).refresh += 1
    reload(session)
  }

  const reloadIfOpen = (session: Session | null | undefined) => {
    if (session && Layout.PanelState(PANEL_ID, session.id) !== 'closed') {
      reload(session)
    }
  }

  const open = (sessionId: string | undefined) => {
    const session = sessionId ? Sessions.Get(sessionId) : Sessions.Routed()

    if (session) {
      Layout.OpenPanel(PANEL_ID, { sessionId: session.id, mode: 'select' })
      reload(session)
    }
  }

  // Desktop 2.6.4 sends these signals a partial session, without `serverId` or `usageMessageId`,
  // so read the full one.
  Sessions.Changed.Connect(({ id }) => reloadIfOpen(Sessions.Get(id)))
  Sessions.RoutedChanged.Connect(() => reloadIfOpen(Sessions.Routed()))

  const pill = (session: Session): ComposerPillView => {
    const usage = resolveUsage(
      sessionUsageMessages(session),
      modelsFor(session),
      fallbackModel(session),
    )
    const { report, pressure } = meter(usage, configFor(session))
    const label = footerLabel(report, pressure)

    // Desktop tints only the icon, and reads `title` in place of the label.
    return {
      label,
      icon: 'status',
      tone: toneFor[pressure.status],
      title: I18n.T('pill.title', { label }),
    }
  }

  ctx.AddComposerPill({
    id: 'meter',
    show: (props) => {
      const session = Sessions.Get(props.sessionId)

      try {
        return session ? pill(session) : { label: 'ctx --' }
      } catch {
        return { label: 'ctx --' }
      }
    },
    run: (props) => open(props.sessionId),
  })

  ctx.AddCommand({
    id: 'show',
    title: I18n.T('command.show'),
    group: I18n.T('command.group'),
    keywords: 'context tokens window compaction',
    slash: { name: 'context' },
    requiresSession: true,
    run: () => open(undefined),
  })

  ctx.AddMenuItem({
    menu: 'session.panel',
    id: 'open',
    title: I18n.T('panel.title'),
    icon: 'status',
    keybind: `${ctx.id}.show`,
    opened: (sessionId) => Layout.PanelState(PANEL_ID, sessionId) !== 'closed',
    run: (sessionId) => open(sessionId),
  })

  ctx.AddPanel({
    id: PANEL_ID,
    title: I18n.T('panel.title'),
    icon: 'status',
    launcher: false,
    onFocus: (props) => reloadIfOpen(Sessions.Get(props.sessionId)),
    render: (view, props) => {
      const session = Sessions.Get(props.sessionId)

      return view.Memo(
        'report',
        `${props.sessionId}:${session?.serverId}:${changed.Version()}`,
        () => session && reportView(view, session, stateFor(session)),
      )
    },
  })

  // A reload of the plugin doesn't focus an already-open panel again, and an idle session sends no
  // event, so load it now.
  task.defer(() => reloadIfOpen(Sessions.Routed()))

  const currentReport = (session: Session, state: ReportState) =>
    state.latest?.sessionKey === sessionKey(session) ? state.latest : undefined

  const selectTab = (state: ReportState, value: string | undefined) => {
    state.tab = REPORT_TABS.find((tab) => tab === value) ?? state.tab
    changed.Fire()
  }

  function reportView(view: View, session: Session, state: ReportState): UiNode {
    const panel = reportPanel(currentReport(session, state), state.failed, state.loading)

    return ui.col({ w: 'full', h: 'full', pad: 12, gap: 12, scrollY: true }, [
      ui.row({ w: 'full', align: 'center', gap: 8 }, [
        ui.text(DIALOG_TITLE, { weight: 'semibold', grow: 1 }),
        ui.iconButton({
          icon: 'refresh',
          label: I18n.T('panel.refresh'),
          help: I18n.T('panel.refresh'),
          size: 'small',
          disabled: state.loading,
          onPress: view.Handler(() => refresh(session)),
        }),
      ]),
      ui.tabs({
        items: REPORT_TABS.map((tab) => ({ id: tab, label: tab })),
        value: state.tab,
        size: 'small',
        onChange: view.Handler((event) => selectTab(state, event.value)),
      }),
      ...panel.notices.map((key) => ui.text(I18n.T(`panel.${key}`), { color: 'text-weak' })),
      panel.loader && ui.loader(),
      panel.pages && ui.markdown({ source: pageMarkdown(panel.pages[state.tab]), size: 'small' }),
    ])
  }
})
