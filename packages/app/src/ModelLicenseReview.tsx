import { For, Show } from 'solid-js'
import Check from 'lucide-solid/icons/check'
import ExternalLink from 'lucide-solid/icons/external-link'
import { ProductButton, ProductDialog, ProductNotice } from '@dinkster/ui'
import type { ModelLicenseDecision } from '@dinkster/client'
import type { AssetConsentRequest } from './dialog-requests.js'
import { useAppMessage } from './locale.js'

export function ModelLicenseFacts(props: { readonly decision: ModelLicenseDecision }) {
  const message = useAppMessage()
  const evidence = () => {
    try {
      const url = new URL(props.decision.evidence)
      return url.protocol === 'https:' && url.hostname === 'huggingface.co' && !url.username && !url.password ? url.href : undefined
    } catch { return undefined }
  }
  return <>
    <p>{message(`modelLicenses.category.${props.decision.category}`)}</p>
    <Show when={props.decision.source} fallback={<p>{message('modelLicenses.noSource')}</p>}>{(source) => <>
      <p>{source().repo} / {source().file}</p>
      <p>{message('modelLicenses.reported', { license: source().reportedLicense || message('modelLicenses.notReported') })}</p>
      <p>{message('modelLicenses.revision', { revision: source().revision })}</p>
    </>}</Show>
    <Show when={evidence()}>{(url) => <ProductButton icon={ExternalLink} onClick={() => window.open(url(), '_blank', 'noopener,noreferrer')}>{message('modelLicenses.terms')}</ProductButton>}</Show>
  </>
}

export function ModelLicenseReview(props: { readonly request: AssetConsentRequest; readonly onClose: () => void }) {
  const message = useAppMessage()
  const refused = () => props.request.licensesRequired?.some((decision) => decision.action === 'refuse') === true
  return <ProductDialog title={message('modelLicenses.reviewTitle')} onDismiss={props.onClose} pending={props.request.busy}
    testId="model-license-review" action={<Show when={!refused()}><ProductButton icon={Check} intent="add" fill="solid"
      disabled={props.request.busy || !props.request.retry} onClick={() => void props.request.retry?.([])}>{message('modelLicenses.continue')}</ProductButton></Show>}>
    <ProductNotice tone={refused() ? 'error' : 'warning'}>{message(refused() ? 'modelLicenses.refused' : 'modelLicenses.warning')}</ProductNotice>
    <For each={props.request.licensesRequired}>{(decision) => <section>
      <h4>{decision.name ?? decision.source?.file}</h4>
      <ModelLicenseFacts decision={decision} />
    </section>}</For>
    <p>{message('modelLicenses.obligations')}</p>
  </ProductDialog>
}
