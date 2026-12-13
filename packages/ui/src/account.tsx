import { For, Show, createSignal, onCleanup, splitProps, type ComponentProps, type JSX } from 'solid-js'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Copy from 'lucide-solid/icons/copy'
import Check from 'lucide-solid/icons/check'
import { ProductActionLabel, ProductIcon, ProductIconButton } from './controls.js'
import { useProductStrings } from './strings.js'
import { copyText } from './clipboard.js'
import { ProductTooltip } from './tooltip.js'

export function ProductCopyButton(props: Omit<ComponentProps<typeof ProductIconButton>, 'label' | 'labelContent' | 'icon' | 'pending' | 'onClick'> & {
  label?: string
  copiedLabel?: string
  iconOnly?: boolean
  checkOnSuccess?: boolean
  copy: () => Promise<void>
}) {
  const strings = useProductStrings()
  const [local, button] = splitProps(props, ['label', 'copiedLabel', 'iconOnly', 'checkOnSuccess', 'copy', 'ref'])
  const [pending, setPending] = createSignal(false)
  const [result, setResult] = createSignal<'copied' | 'failed'>()
  let anchor!: HTMLButtonElement
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  onCleanup(() => { disposed = true; clearTimeout(timer) })
  const label = () => result() === 'failed' ? strings.copyFailed
    : result() === 'copied' ? local.copiedLabel ?? local.label ?? strings.copy : local.label ?? strings.copy
  return <>
    <ProductIconButton {...button} ref={(element) => {
      anchor = element
      if (typeof local.ref === 'function') local.ref(element)
    }} icon={result() === 'copied' && local.checkOnSuccess ? Check : Copy} label={label()}
      data-tooltip-label={result() === 'failed' || !local.iconOnly ? '' : label()}
      labelContent={local.iconOnly ? undefined : <ProductActionLabel labels={[local.label ?? strings.copy, local.copiedLabel ?? local.label ?? strings.copy, strings.copyFailed]}><span role="status">{label()}</span></ProductActionLabel>}
      pending={pending()} onClick={async () => {
        if (pending()) return
        clearTimeout(timer)
        setResult(undefined)
        setPending(true)
        try {
          await local.copy()
          if (!disposed) setResult('copied')
        } catch {
          if (!disposed) setResult('failed')
        } finally {
          if (!disposed) {
            setPending(false)
            timer = setTimeout(() => setResult(undefined), 2000)
          }
        }
      }} />
    <Show when={local.iconOnly && result() === 'failed'}>
      <ProductTooltip label={strings.copyFailed} tip={{ element: anchor, x: 0, y: 0, detailed: false, lines: [strings.copyFailed] }} />
    </Show>
  </>
}

export function ProductCommandBlock(props: {
  value: string
  disabled?: boolean
  copy?: (value: string) => Promise<void>
}) {
  const strings = useProductStrings()
  return <div class="dinkster-stack">
    <div class="dinkster-command">
      <pre><code><For each={props.value.split(/(\s+)/)}>{(word) => /\s/.test(word) ? word :
        <span class="dinkster-command-word"><For each={word.split(/(-{2,})/)}>{(part) => /^-{2,}$/.test(part)
          ? <span class="dinkster-command-option-prefix">{part}</span> : part
        }</For></span>
      }</For></code></pre>
      <ProductCopyButton copiedLabel={strings.copied} disabled={props.disabled}
        copy={() => props.copy ? props.copy(props.value) : copyText(props.value)} />
    </div>
  </div>
}

export function ProductFacts(props: {
  label: string
  items: readonly { label: string; value: JSX.Element }[]
}) {
  return (
    <dl class="dinkster-facts" aria-label={props.label}>
      <For each={props.items}>
        {(item) => (
          <div class="dinkster-fact">
            <dt class="dinkster-description">{item.label}</dt>
            <dd>{item.value}</dd>
          </div>
        )}
      </For>
    </dl>
  )
}

export function ProductCodeBlock(props: {
  label?: string
  value: string
  action?: JSX.Element
}) {
  return (
    <section class="dinkster-stack" aria-label={props.label}>
      <Show when={props.label}>{(label) => <span class="dinkster-description">{label()}</span>}</Show>
      <pre class="dinkster-code">
        <code>{props.value}</code>
      </pre>
      {props.action}
    </section>
  )
}

/** The caller owns show-once lifetime and success feedback. Copying never
 * persists the value, and a refused clipboard write leaves it selectable. */
export function ProductCopyValue(props: {
  label: string
  value: string
  onCopied: () => void
}) {
  const strings = useProductStrings()
  return (
    <div class="dinkster-stack">
      <ProductCodeBlock
        label={props.label}
        value={props.value}
        action={
          <ProductCopyButton fill="outline" label={strings.copy} copy={async () => {
            await copyText(props.value)
            props.onCopied()
          }} />
        }
      />
    </div>
  )
}

export function ProductDisclosure(props: {
  title: JSX.Element
  ariaLabel?: string
  surface?: string
  open?: boolean
  onClick?: JSX.EventHandler<HTMLDetailsElement, MouseEvent>
  onToggle?: (open: boolean) => void
  children: JSX.Element
}) {
  return (
    <details class="dinkster-disclosure" data-surface={props.surface} open={props.open}
      onClick={props.onClick} onToggle={(event) => props.onToggle?.(event.currentTarget.open)}>
      <summary aria-label={props.ariaLabel}>
        <ProductIcon icon={ChevronRight} />
        {props.title}
      </summary>
      <div class="dinkster-stack">{props.children}</div>
    </details>
  )
}

export function ProductStatusPill(props: {
  tone: 'good' | 'warning' | 'problem' | 'neutral'
  children: JSX.Element
}) {
  return (
    <span class="dinkster-status-pill" data-tone={props.tone}>
      <span>{props.children}</span>
    </span>
  )
}

export function ProductQrCode(props: { src: string; alt: string }) {
  return <img class="dinkster-qr" src={props.src} alt={props.alt} />
}
