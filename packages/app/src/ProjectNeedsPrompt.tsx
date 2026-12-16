import { createSignal, For, onCleanup, Show } from 'solid-js'
import Workflow from 'lucide-solid/icons/workflow'
import Package from 'lucide-solid/icons/package'
import Eye from 'lucide-solid/icons/eye'
import X from 'lucide-solid/icons/x'
import { PackInstallError, RequestFailure, type PackPreparationProgress } from '@dinkster/client'
import { ProductErrorBanner, ProductIcon, ProductListRow as ProductWorkflowRow, ProductNotice, ProductScrollbar } from '@dinkster/ui'
import { PackPreparationStatus } from './PackPreparationStatus.js'
import type { AppState, ProjectNeedsReview, ProjectPackInstallationReview } from './app-state.js'
import { ProductModalSurface as ModalSurface } from '@dinkster/ui'
import { ProductButton } from './ProductControls.js'
import { ProductActionFooter } from './ProductForm.js'
import { ProductListRow } from './ProductSurfaces.js'
import { useAppMessage } from './locale.js'
import { failureMessage, ProjectNeedsCheckError } from './request-failure.js'

export function ProjectNeedsPrompt(props: { readonly app: AppState; readonly review: ProjectNeedsReview }) {
  const message = useAppMessage()
  const [busy, setBusy] = createSignal(false)
  const [checking, setChecking] = createSignal(false)
  const [checkFailed, setCheckFailed] = createSignal(false)
  const [uncertain] = createSignal(props.app.projectNeeds.projectPackInstallations.has(props.review.backend))
  const [error, setError] = createSignal<string | undefined>(uncertain() ? message('search.installUnknown') : undefined)
  const [plan, setPlan] = createSignal<ProjectPackInstallationReview>()
  const [progress, setProgress] = createSignal<PackPreparationProgress>()
  const [preparing, setPreparing] = createSignal(false)
  let controller: AbortController | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  onCleanup(() => { disposed = true; controller?.abort(); clearTimeout(expiry) })
  const close = (): void => { if (props.app.projectNeeds.projectNeedsReview.get() === props.review) props.app.projectNeeds.projectNeedsReview.set(undefined) }
  const reviewInstallation = async (): Promise<void> => {
    if (busy() || uncertain()) return
    controller?.abort()
    clearTimeout(expiry)
    controller = new AbortController()
    setBusy(true)
    setPreparing(true)
    setError(undefined)
    setPlan(undefined)
    setProgress(undefined)
    try {
      const result = await props.app.projectNeeds.reviewProjectPackInstallation(props.review, controller.signal, (value) => {
        if (!disposed) setProgress(value)
      })
      if (!disposed) {
        if (performance.now() >= result.expiresAt) throw new Error(message('search.installExpired'))
        setPlan(result)
        expiry = setTimeout(() => {
          setPlan(undefined)
          setError(message('search.installExpired'))
        }, Math.min(result.expiresAt - performance.now(), 2_147_483_647))
      }
    } catch (cause) { if (!disposed) setError(cause instanceof RequestFailure || cause instanceof PackInstallError ? failureMessage(cause) : cause instanceof Error ? cause.message : String(cause)) }
    finally { if (!disposed) { setBusy(false); setPreparing(false) } }
  }
  const enable = async (): Promise<void> => {
    if (busy() || uncertain()) return
    setBusy(true)
    setError(undefined)
    try { await props.app.projectNeeds.enableReviewedProjectPacks(props.review) }
    catch (cause) { setError(failureMessage(cause)) }
    finally { setBusy(false) }
  }
  const reviewAgain = async (): Promise<void> => {
    if (busy()) return
    clearTimeout(expiry)
    setPlan(undefined)
    setProgress(undefined)
    setBusy(true)
    setChecking(true)
    try { await props.app.projectNeeds.checkProjectNeeds(props.review.backend) }
    catch (cause) {
      if (!disposed) {
        if (cause instanceof ProjectNeedsCheckError) setCheckFailed(true)
        else setError(failureMessage(cause))
      }
    }
    finally { if (!disposed) { setBusy(false); setChecking(false) } }
  }
  const openWorkflow = async (open: () => Promise<boolean>): Promise<void> => {
    if (busy()) return
    setBusy(true)
    try { if (await open()) close() }
    catch (cause) { setError(failureMessage(cause)) }
    finally { setBusy(false) }
  }
  return <ModalSurface title={message('projectNeeds.title')} modalId="project-needs" dismissBlocked={busy() && !preparing()} onRequestClose={close}>
    <div class="projects-dialog" data-testid="project-needs">
      <div class="project-needs-content">
      <Show when={checkFailed()}><ProductNotice>{message('projectNeeds.reviewFailed')}</ProductNotice></Show>
      <Show when={error()}>{(detail) => <ProductErrorBanner onDismiss={() => setError(undefined)}>{detail()}</ProductErrorBanner>}</Show>
      <p>{props.review.project.name}</p>
      <Show when={props.review.enable.length > 0}>
        <p>{message('projectNeeds.enableDescription')}</p>
        <ul class="projects-dialog-list">
          <For each={props.review.enable}>{(pack) => <li><ProductListRow primary={pack}>
            <span>{props.review.needs.installed.find((entry) => entry.pack === pack)?.version ?? message('projectNeeds.unpinned')}</span>
          </ProductListRow></li>}</For>
        </ul>
      </Show>
      <Show when={props.review.changes.length > 0}>
        <ProductNotice>{message('projectNeeds.environmentChange')}</ProductNotice>
        <ul class="projects-dialog-list">
          <For each={props.review.changes}>{(pack) => <li><ProductListRow primary={pack.pack}>
            <span>{pack.version ?? message('projectNeeds.unpinned')}</span>
          </ProductListRow></li>}</For>
        </ul>
      </Show>
      <Show when={props.review.unknownWorkflows.length > 0}>
        <ProductNotice>{props.review.unknownWorkflows.length === 1
          ? message('projectNeeds.unknown', { name: props.review.unknownWorkflows[0]!.name })
          : message('projectNeeds.unknownMultiple')}</ProductNotice>
        <ul class="projects-dialog-list"><For each={props.review.unknownWorkflows}>{(workflow) =>
          <ProductWorkflowRow title={workflow.name} leading={<ProductIcon icon={Workflow} />}
            onActivate={() => { void openWorkflow(workflow.open) }} />
        }</For></ul>
      </Show>
      <Show when={preparing()}><p role="status"><PackPreparationStatus progress={progress()} /></p></Show>
      <Show when={plan()}>{(reviewed) => <>
        <ProductNotice>{message('projectNeeds.reviewOnly')}</ProductNotice>
        <ProductNotice>{message(reviewed().scope === 'only-project' ? 'projectNeeds.impactIsolated'
          : reviewed().affectedProjects === null ? 'projectNeeds.impactUnknown'
            : reviewed().affectedProjects?.length === 0 ? 'projectNeeds.impactNone' : 'projectNeeds.impactShared')}</ProductNotice>
        <Show when={reviewed().scope !== 'only-project' && reviewed().affectedProjects}>{(projects) => <ul class="projects-dialog-list">
          <For each={projects()}>{(project) => <li><ProductListRow primary={project.name} /></li>}</For>
        </ul>}</Show>
        <pre class="node-install-review">{reviewed().installation.review}</pre>
      </>}</Show>
      </div>
      <ProductScrollbar />
      <ProductActionFooter>
        <Show when={props.review.enable.length > 0}><ProductButton icon={Package} variant="primary" loading={busy() && !checking()} disabled={busy() || uncertain() || checkFailed()} onClick={() => { void enable() }}>{message('projectNeeds.enable')}</ProductButton></Show>
        <Show when={props.review.changes.length > 0}><ProductButton icon={Eye} disabled={busy() || uncertain() || checkFailed()} onClick={() => { void reviewInstallation() }}>{message('projectNeeds.reviewInstallation')}</ProductButton></Show>
        <ProductButton icon={Eye} loading={checking()} disabled={busy()} onClick={() => { void reviewAgain() }}>{message('projectNeeds.reviewAgain')}</ProductButton>
        <ProductButton icon={X} disabled={busy() && !preparing()} onClick={close}>{message('common.close')}</ProductButton>
      </ProductActionFooter>
    </div>
  </ModalSurface>
}
