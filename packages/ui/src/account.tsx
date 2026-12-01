import { For, Show, createSignal, onCleanup, type JSX } from 'solid-js'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Copy from 'lucide-solid/icons/copy'
import { ProductActionLabel, ProductButton, ProductIcon, ProductIconButton } from './controls.js'
import { ProductErrorBanner } from './messages.js'
import { useProductStrings } from './strings.js'

export function ProductCommandBlock(props: {
  value: string
  disabled?: boolean
  copy?: (value: string) => Promise<void>
}) {
  const strings = useProductStrings()
  const [pending, setPending] = createSignal(false)
  const [copied, setCopied] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  onCleanup(() => { disposed = true; clearTimeout(timer) })
  return <div class="dinkster-stack">
    <Show when={failed()}><ProductErrorBanner onDismiss={() => setFailed(false)}>{strings.copyFailed}</ProductErrorBanner></Show>
    <div class="dinkster-command">
      <pre><code><For each={props.value.split(/(\s+)/)}>{(word) => /\s/.test(word) ? word :
        <span class="dinkster-command-word"><For each={word.split(/(-{2,})/)}>{(part) => /^-{2,}$/.test(part)
          ? <span class="dinkster-command-option-prefix">{part}</span> : part
        }</For></span>
      }</For></code></pre>
      <ProductIconButton icon={Copy} label={copied() ? strings.copied : strings.copy}
        labelContent={<ProductActionLabel labels={[strings.copy, strings.copied]}><span role="status">{copied() ? strings.copied : strings.copy}</span></ProductActionLabel>}
        disabled={props.disabled} pending={pending()} onClick={async () => {
          if (pending()) return
          clearTimeout(timer)
          setCopied(false)
          setFailed(false)
          setPending(true)
          try {
            await (props.copy ? props.copy(props.value) : navigator.clipboard.writeText(props.value))
            if (!disposed) {
              setCopied(true)
              timer = setTimeout(() => setCopied(false), 2000)
            }
          } catch {
            if (!disposed) setFailed(true)
          } finally {
            if (!disposed) setPending(false)
          }
        }} />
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
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  return (
    <div class="dinkster-stack">
      <Show when={failed()}>
        <ProductErrorBanner onDismiss={() => setFailed(false)}>
          {strings.copyFailed}
        </ProductErrorBanner>
      </Show>
      <ProductCodeBlock
        label={props.label}
        value={props.value}
        action={
          <ProductButton
            icon={Copy}
            pending={pending()}
            onClick={async () => {
              if (pending()) return
              setPending(true)
              try {
                await navigator.clipboard.writeText(props.value)
                setFailed(false)
                props.onCopied()
              } catch {
                setFailed(true)
              } finally {
                setPending(false)
              }
            }}
          >
            {strings.copy}
          </ProductButton>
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
