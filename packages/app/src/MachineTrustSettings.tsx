import { createEffect, createMemo, createSignal, Index, onCleanup, Show, untrack } from 'solid-js'
import { RequestFailure, type DinksterConnection, type MachineInfo } from '@dinkster/client'
import { createPageLoad, PageLoadError, ProductConfirmation, ProductInlineProblem, ProductLink, ProductSettingsSection, ProductSettingRow, ProductSwitch, ProductButton } from '@dinkster/ui'
import { dataRead, dataChanged } from './data-invalidation.js'
import { useAppMessage } from './locale.js'
import { failureMessage, pageLoadFailure } from './request-failure.js'
import Square from 'lucide-solid/icons/square'
import { useSignal } from './solid-adapter.js'

/**
 * Settings / Machines: which machines this account trusts with its secrets.
 * A node that uses a secret runs only on a trusted machine; this engine is
 * always trusted, and a machine without a verified identity never is.
 */
export function MachineTrustSettings(props: {
  readonly connection: Pick<DinksterConnection, 'principalGeneration'> & { readonly api: { readonly identity: Pick<DinksterConnection['api']['identity'], 'machines' | 'trustMachine' | 'stopMachineTrust'> } }
  readonly accountMachinesUrl?: string | undefined
  /** The machine whose trust control takes the keyboard once the list arrives. */
  readonly focusMachine?: string | undefined
  readonly onFocused?: () => void
  readonly onTrusted: (machine: string) => void
  readonly onCopyId?: (id: string) => void
}) {
  const message = useAppMessage()
  let root!: HTMLElement
  const page = createPageLoad<readonly MachineInfo[]>()
  const principal = createMemo(() => useSignal(props.connection.principalGeneration))
  const read = createMemo(() => {
    const connection = props.connection
    return dataRead(connection, 'machine-trust', [principal()()], async () => {
      try { return await connection.api.identity.machines() }
      catch (cause) { throw pageLoadFailure(cause, message('machineSettings.loadFailed')) }
    }, { live: false })
  })
  const [machines, setMachines] = createSignal<readonly MachineInfo[]>([])
  const [saving, setSaving] = createSignal<string>()
  const [error, setError] = createSignal<{ readonly name: string; readonly text: string }>()
  const [stopping, setStopping] = createSignal<string>()
  let generation = 0
  createEffect(() => {
    const request = read()
    generation++
    setMachines([])
    setSaving(undefined)
    setStopping(undefined)
    setError(undefined)
    onCleanup(() => { generation++ })
    untrack(() => { void page.load(request) })
  })
  createEffect(() => { const value = page.value(); if (value !== undefined && !saving()) setMachines(value) })
  const acceptMachine = async (next: MachineInfo) => {
    const list = machines().map((entry) => entry.name === next.name ? next : entry)
    setMachines(list)
    await page.load(dataRead<readonly MachineInfo[]>(props.connection, 'machine-trust', [principal()()], async () => list, { live: false }))
  }

  const change = async (machine: MachineInfo, trusted: boolean): Promise<void> => {
    if (machine.machineId === null || saving() !== undefined) return
    const owner = generation
    setSaving(machine.name)
    setError(undefined)
    dataChanged(props.connection, 'machine-trust')
    try {
      const next = await props.connection.api.identity.trustMachine(machine.name, machine.machineId, trusted)
      if (owner !== generation) return
      await acceptMachine(next)
      if (owner !== generation) return
      if (next.trusted) props.onTrusted(next.name)
    } catch (cause) {
      if (owner !== generation) return
      const changed = cause instanceof RequestFailure && cause.status === 409
      setError({ name: machine.name, text: changed ? message('machineSettings.changed', { name: machine.name }) : failureMessage(cause, message('machineSettings.saveFailed')) })
      if (changed) await page.load(read())
    } finally {
      if (owner === generation) setSaving(undefined)
    }
  }

  const stop = async (machine: MachineInfo): Promise<void> => {
    if (machine.machineId === null || saving() !== undefined) return
    const owner = generation
    setSaving(machine.name)
    setError(undefined)
    dataChanged(props.connection, 'machine-trust')
    try {
      const next = await props.connection.api.identity.stopMachineTrust(machine.name, machine.machineId)
      if (owner !== generation) return
      await acceptMachine(next)
      if (owner !== generation) return
      setStopping(undefined)
    } catch (cause) {
      if (owner !== generation) return
      const changed = cause instanceof RequestFailure && cause.status === 409
      const unreachable = cause instanceof RequestFailure && cause.status === 503
      setError({ name: machine.name, text: message(unreachable ? 'machineSettings.stopUnreachable' : 'machineSettings.stopFailed', { name: machine.name }) })
      if (changed) {
        setStopping(undefined)
        await page.load(read())
      }
    } finally {
      if (owner === generation) setSaving(undefined)
    }
  }

  createEffect(() => {
    const name = props.focusMachine
    if (name === undefined || page.value() === undefined) return
    if (!machines().some((machine) => machine.name === name)) {
      props.onFocused?.()
      return
    }
    queueMicrotask(() => {
      const row = root.querySelector<HTMLElement>(`[data-machine="${CSS.escape(name)}"]`)
      const control = row?.querySelector<HTMLElement>('[role="switch"]') ?? row?.querySelector<HTMLElement>('output')
      if (control === null || control === undefined) return
      control.scrollIntoView?.({ block: 'nearest' })
      // Shown even when a pointer opened Settings, so the person sees where the keyboard landed.
      control.focus({ focusVisible: true } as FocusOptions)
      props.onFocused?.()
    })
  })

  const label = (machine: MachineInfo) => machine.machineId === 'local' ? message('machineSettings.thisMachine') : machine.name
  const status = (machine: MachineInfo) => machine.status === 'connected' ? message('machineSettings.connected')
    : machine.status === 'disconnected' ? message('machineSettings.disconnected') : machine.status
  const state = (machine: MachineInfo) => machine.machineId === null ? message('machineSettings.cannotTrust')
    : machine.trustSource === 'account' ? message('machineSettings.signedInAsYou')
    : machine.trustSource === 'service' ? message('machineSettings.service')
    : message(machine.trusted ? 'machineSettings.trusted' : 'machineSettings.notTrusted')
  return <section ref={root} class="dinkster-stack" data-testid="machine-trust-settings">
    <ProductSettingsSection title={message('machineSettings.title')}>
      <div class="dinkster-stack">
        <p class="dinkster-settings-note">{message('machineSettings.description')}</p>
        <Show when={props.accountMachinesUrl}>{(url) => <p class="dinkster-settings-note">
          <ProductLink href={url()} target="_blank" rel="noopener noreferrer">{message('machineSettings.accountComputers')}</ProductLink>
        </p>}</Show>
        <div aria-busy={page.pending()}>
          <Show when={page.loading()}>
            <p class="dinkster-settings-note" role="status">{message('machineSettings.loading')}</p>
          </Show>
          <Index each={machines()}>{(machine, index) => {
            const id = `machine-trust-${index}`
            const rowError = () => error()?.name === machine().name && stopping() !== machine().name ? error()!.text : undefined
            return <div data-machine={machine().name}>
              <ProductSettingRow id={id} label={label(machine())} description={status(machine())} error={rowError()}
                modified={false} resetLabel="" menuLabel={message('settingsPage.actions', { name: label(machine()) })}
                copyIdLabel={message('runtimeSettings.page.copyId')} onReset={() => {}} onCopyId={() => props.onCopyId?.(machine().name)}
                menuItems={props.onCopyId ? [{ label: message('runtimeSettings.page.copyId'), description: machine().name, copy: true, onSelect: () => props.onCopyId?.(machine().name) }] : []}>
                <Show when={machine().canChangeTrust && machine().machineId !== null && machine().trustSource !== 'account' && machine().trustSource !== 'service'} fallback={
                  // The engine knows nothing about an offline machine without an identity, so its row says nothing about trust.
                  <Show when={machine().machineId !== null || machine().status === 'connected'}><div class="machine-trust-locked" data-insecure={machine().machineId === null}>
                    <output id={id} class="dinkster-setting-locked" tabIndex={-1}>{state(machine())}</output>
                    <Show when={machine().canStopTrust && stopping() !== machine().name}>
                      <ProductButton density="panel" icon={Square} intent="remove" disabled={saving() !== undefined}
                        onClick={() => { setError(undefined); setStopping(machine().name) }}>{message('machineSettings.stop')}</ProductButton>
                    </Show>
                  </div></Show>
                }>
                  <ProductSwitch id={id} label={message('machineSettings.trust', { name: machine().name })}
                    aria-describedby={`${id}-description${rowError() === undefined ? '' : ` ${id}-error`}`}
                    checked={machine().trusted} onChange={(trusted) => { void change(machine(), trusted) }} />
                </Show>
              </ProductSettingRow>
              <Show when={stopping() === machine().name}>
                <ProductConfirmation surface="inherit"
                  consequence={message('machineSettings.stopConsequence', { name: machine().name })}
                  actionLabel={message('machineSettings.stop')} intent="remove"
                  pending={saving() === machine().name}
                  error={error()?.name === machine().name ? error()!.text : undefined}
                  onCancel={() => { setStopping(undefined) }} onConfirm={() => { void stop(machine()) }} />
              </Show>
            </div>
          }}</Index>
          <Show when={page.error()} keyed>{(failure) => <p class="dinkster-settings-note">
            <ProductInlineProblem message={failure.message} retryPending={page.pending()}
              onRetry={!(failure instanceof PageLoadError) || failure.retryable ? () => { void page.load(read()) } : undefined} />
          </p>}</Show>
        </div>
      </div>
    </ProductSettingsSection>
  </section>
}
