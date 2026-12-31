import { Show, createMemo } from 'solid-js'
import { ProductToastStack, type ProductToastItem } from '@dinkster/ui'
import type { AppState, Tab } from './app-state.js'
import { FixesNotice } from './FixesNotice.js'
import { useAppMessage } from './locale.js'
import type { PanelIndicator } from './panels.js'
import { useSignal } from './solid-adapter.js'
import CircleAlert from 'lucide-solid/icons/circle-alert'

export function AppToasts(props: {
  app: AppState
  tab: () => Tab | undefined
  problems: () => PanelIndicator | undefined
  openProblems: () => void
}) {
  const message = useAppMessage()
  const notifications = useSignal(props.app.toastNotifications)
  const queueRefusal = useSignal(props.app.queueRefusal)
  const problems = useSignal(props.app.problems)
  const projectPack = useSignal(props.app.projectNeeds.projectPackNotification)
  let sequence = 0
  const project = createMemo(() => {
    const notification = projectPack()
    return notification === undefined ? undefined : { ...notification, id: `project:${++sequence}` }
  })
  const refusal = createMemo((): ProductToastItem | undefined => {
    const tab = props.tab()
    const summary = props.problems()
    const uncertain = problems().find(problem => problem.owner === tab?.id && problem.code === 'submit.unconfirmed')
    return tab === undefined || queueRefusal() !== tab || summary === undefined ? undefined : {
      id: `refusal:${tab.id}`,
      message: message(uncertain ? 'runs.status.unconfirmed' : 'problems.queueRefused'),
      detail: uncertain?.message ?? problems().find((problem) => problem.owner === tab.id &&
        ['submit.homeUnavailable', 'submit.environmentChanged', 'submit.targetRequired', 'submit.approvalChanged'].includes(problem.code))?.message
        ?? message('shell.status.problemCount', { count: summary.count }),
      tone: 'error',
      persistent: true,
      action: { label: message('problems.action.open'), icon: CircleAlert, onSelect: () => {
        props.openProblems()
        props.app.queueRefusal.set(undefined)
      } },
    }
  })
  const items = createMemo<readonly ProductToastItem[]>((previous) => {
    const incoming = [...notifications().map(({ message: summary, detail, ...item }): ProductToastItem => ({ ...item,
      message: typeof summary === 'string' ? summary : message(summary.key, summary.params),
      ...(detail === undefined ? {} : { detail: typeof detail === 'string'
        ? detail : message(detail.key, detail.params) }),
    })), ...(project() === undefined ? [] : [project()!]),
      ...(refusal() === undefined ? [] : [refusal()!])]
    const byId = new Map(incoming.map((item) => [item.id, item]))
    const kept = new Set(previous.map((item) => item.id))
    return [...previous.flatMap((item) => byId.has(item.id) ? [byId.get(item.id)!] : []),
      ...incoming.filter((item) => !kept.has(item.id))]
  }, [])
  const dismissAdjusted = createMemo(() => {
    const tab = props.tab()
    return () => { if (tab !== undefined) props.app.adjustments.dismissAdjustmentNotice(tab.id) }
  })
  return <ProductToastStack placement="canvas" notifications={items()} onDismiss={(id) => {
    props.app.toastNotifications.update((current) => current.filter((item) => item.id !== id))
    if (id === project()?.id) props.app.projectNeeds.projectPackNotification.set(undefined)
    if (id === `refusal:${queueRefusal()?.id}`) props.app.queueRefusal.set(undefined)
  }} adjusted={<Show when={props.tab()?.id} keyed>{(_id) => <FixesNotice app={props.app} tab={props.tab()!} />}</Show>}
  onDismissAdjusted={dismissAdjusted()} />
}
