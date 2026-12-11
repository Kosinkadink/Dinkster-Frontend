import { Show } from 'solid-js'
import ExternalLink from 'lucide-solid/icons/external-link'
import Info from 'lucide-solid/icons/info'
import { ProductButton, ProductFacts, ProductIconButton } from '@dinkster/ui'
import type { ModelLicenseDecision } from '@dinkster/client'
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
      <Show when={props.decision.source} fallback={<p>{message('modelLicenses.noSource')}</p>}>{(source) => <ProductFacts label={message('modelLicenses.title')} items={[
        { label: message('modelDownloads.from'), value: source().repo },
        { label: message('modelDownloads.license'), value: source().reportedLicense || message('modelLicenses.notReported') },
        { label: message('modelDownloads.file'), value: source().file },
        { label: message('modelLicenses.revisionLabel'), value: source().revision },
      ]} />}</Show>
    </Show>
    <Show when={evidence()}>{(url) => <ProductButton icon={ExternalLink} onClick={() => window.open(url(), '_blank', 'noopener,noreferrer')}>{message('modelLicenses.terms')}</ProductButton>}</Show>
  </div>
}
