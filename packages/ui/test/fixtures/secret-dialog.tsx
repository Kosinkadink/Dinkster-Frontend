import { render } from 'solid-js/web'
import { ProductSecretDialog } from '../../src/secrets.js'

export function mount() {
  const container = document.createElement('div')
  document.body.replaceChildren(container)
  let answerNames!: (names: readonly string[]) => void
  let refuseNames!: () => void
  let answerAuthority!: (allowed: boolean) => void
  let refuseAuthority!: () => void
  const names = new Promise<readonly string[]>((resolve, reject) => {
    answerNames = resolve
    refuseNames = () => reject(new Error('Unavailable'))
  })
  const authority = new Promise<boolean>((resolve, reject) => {
    answerAuthority = resolve
    refuseAuthority = () => reject(new Error('Unavailable'))
  })
  const dispose = render(() => <ProductSecretDialog name="selected-service" contextKey="isolated-dialog"
    readNames={() => Promise.all([names, authority]).then(([names, canManageDeployment]) => ({ names, canManageDeployment }))}
    onRead={async () => ({ set: true, source: 'account', fallback: false })}
    onSave={async () => { throw new Error('Unexpected write') }}
    onUse={async () => { throw new Error('Unexpected write') }}
    onRemove={async () => { throw new Error('Unexpected write') }}
    onSaved={() => {}} onCancel={() => {}} />, container)
  return { answerNames, refuseNames, answerAuthority, refuseAuthority, dispose }
}
