import { Show, type JSX } from 'solid-js'

/** A log's facts share one filled feed; severity is never conveyed by color alone. */
export function ProductLogRow(props: {
  readonly time: JSX.Element
  readonly source: JSX.Element
  readonly children: JSX.Element
  readonly severity?: { readonly level: 'warning' | 'error'; readonly label: string } | undefined
  readonly detail?: JSX.Element
  readonly testId?: string
  readonly dataAttributes?: Readonly<Record<`data-${string}`, string | undefined>>
}) {
  return <div class="dinkster-log-row" data-testid={props.testId}
    data-level={props.dataAttributes?.['data-level']}
    data-source={props.dataAttributes?.['data-source']}
    data-origin={props.dataAttributes?.['data-origin']}>
    <span class="dinkster-log-time">{props.time}</span>
    <span class="dinkster-log-source">{props.source}</span>
    <div class="dinkster-log-message">
      <Show when={props.severity}>{(severity) =>
        <span class="dinkster-log-severity" data-level={severity().level}>
          <i aria-hidden="true" />{severity().label}
        </span>
      }</Show>
      {props.children}
      <Show when={props.detail}><div class="dinkster-log-detail">{props.detail}</div></Show>
    </div>
  </div>
}
