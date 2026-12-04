import { For, Show } from 'solid-js'
import Check from 'lucide-solid/icons/check'
import ExternalLink from 'lucide-solid/icons/external-link'
import Info from 'lucide-solid/icons/info'
import { ProductButton, ProductDialog, ProductFacts, ProductIconButton, ProductNotice } from '@dinkster/ui'
import type { ModelLicenseDecision } from '@dinkster/client'
import type { AssetConsentRequest } from './dialog-requests.js'
import { useAppMessage } from './locale.js'

export function ModelLicenseFacts(props: { readonly decision: ModelLicenseDecision; readonly sourceDetails?: boolean }) {
  const message = useAppMessage()
  const evidence = () => {
    try {
      const url = new URL(props.decision.evidence)
      return url.protocol === 'https:' && url.hostname === 'huggingface.co' && !url.username && !url.password ? url.href : undefined
    } catch { return undefined }
  }
  return <div class="dinkster-stack">
    <div class="dinkster-actions">{message(`modelLicenses.category.${props.decision.category}`)}<ProductIconButton icon={Info} label={message('modelLicenses.obligations')} /></div>
    <Show when={props.sourceDetails !== false}>
      <Show when={props.decision.source} fallback={<p>{message('modelLicenses.noSource')}</p>}>{(source) => <ProductFacts label={message('modelLicenses.reviewTitle')} items={[
        { label: message('modelDownloads.from'), value: source().repo },
        { label: message('modelDownloads.license'), value: source().reportedLicense || message('modelLicenses.notReported') },
        { label: message('modelDownloads.file'), value: source().file },
        { label: message('modelLicenses.revisionLabel'), value: source().revision },
      ]} />}</Show>
    </Show>
    <Show when={evidence()}>{(url) => <ProductButton icon={ExternalLink} onClick={() => window.open(url(), '_blank', 'noopener,noreferrer')}>{message('modelLicenses.terms')}</ProductButton>}</Show>
  </div>
}

export function ModelLicenseReview(props: { readonly request: AssetConsentRequest; readonly onClose: () => void }) {
  const message = useAppMessage()
  const refused = () => props.request.licensesRequired?.some((decision) => decision.action === 'refuse') === true
  const one = () => props.request.licensesRequired?.length === 1
  return <ProductDialog title={message('modelLicenses.reviewTitle')} onDismiss={props.onClose} pending={props.request.busy}
    dismissLabel={refused() ? message('common.close') : undefined}
    testId="model-license-review" action={<Show when={!refused()}><ProductButton icon={Check} intent="add" fill="solid"
      disabled={props.request.busy || !props.request.retry} onClick={() => void props.request.retry?.([])}>{message('modelLicenses.continue')}</ProductButton></Show>}>
    <ProductNotice tone={refused() ? 'error' : 'warning'}>{message(refused() ? one() ? 'modelLicenses.refusedOne' : 'modelLicenses.refused' : one() ? 'modelLicenses.warningOne' : 'modelLicenses.warning')}</ProductNotice>
    <For each={props.request.licensesRequired}>{(decision) => <section>
      <h4>{decision.name ?? decision.source?.file}</h4>
      <ModelLicenseFacts decision={decision} />
    </section>}</For>
  </ProductDialog>
}
