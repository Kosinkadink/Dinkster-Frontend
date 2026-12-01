import { For, Show } from 'solid-js'
import { ProductCommandBlock } from '@dinkster/ui'

export function sandboxRemediationCommands(detail: string): readonly string[] {
  return (detail.startsWith('AppArmor restricts') || detail.startsWith('user namespaces are disabled')) && detail.includes('; fix: ')
    ? detail.slice(detail.indexOf('; fix: ') + '; fix: '.length).split(' && ') : []
}

export function SandboxRemediation(props: { readonly detail: string }) {
  const commands = () => sandboxRemediationCommands(props.detail)
  return <For each={commands()} fallback={<Show when={props.detail}><p class="dinkster-description">{props.detail}</p></Show>}>
    {(command) => <ProductCommandBlock value={command} />}
  </For>
}
