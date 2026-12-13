import { render } from 'solid-js/web'
import { ProductFieldMessage } from '../../../app/src/ProductForm.js'
import { ChosenRun } from '../../../app/src/RunControls.js'
import { ButtonBoxView } from '../../../app/src/ButtonOverlays.js'
import { CanvasEditorNote } from '../../src/canvas-editor.js'
import { ProductFieldError, ProductIcon } from '../../src/controls.js'
import {
  ProductInlineProblem,
  ProductNotice,
  ProductPanelMessage,
  ProductToast,
} from '../../src/messages.js'
import { ProductProjectHeader } from '../../src/projects.js'
import { ProblemLines } from '../../src/problem-box.js'
import TriangleAlert from 'lucide-solid/icons/triangle-alert'

export function mountProjectHeader() {
  const container = document.createElement('main')
  document.body.replaceChildren(container)
  return render(() => <>
    <ProductProjectHeader title="Portrait project" subtitle="Opened yesterday"
      problem={<ProductInlineProblem message="Could not read unsaved workflows" onRetry={() => {}} />} />
    <p>Project files</p>
  </>, container)
}

export function mount() {
  const container = document.createElement('main')
  document.body.replaceChildren(container)
  const copy =
    'The selected folder is unavailable. Choose another folder to keep all of the existing files.'
  return render(
    () => (
      <>
        <h1>Multiline warning alignment</h1>
        <section id="field">
          <h2>Local field warning</h2>
          <ProductFieldMessage id="field-warning" tone="warning">
            {copy}
          </ProductFieldMessage>
        </section>
        <section id="editor">
          <h2>Wrapped editor note</h2>
          <CanvasEditorNote
            tone="warning"
            wrap
            details={{ label: 'Details', title: 'Folder unavailable' }}
          >
            {copy}
          </CanvasEditorNote>
        </section>
        <section id="run">
          <h2>Chosen run reason</h2>
          <ChosenRun
            name="Folder check"
            reason={copy}
            facts={[]}
            detailsOpen={false}
            onDetails={() => {}}
            onCopyDetails={() => {}}
          />
        </section>
        <section id="boundary">
          <h2>Boundary diagnostic</h2>
          <div class="boundary-tree-problem">
            <ProductIcon icon={TriangleAlert} />
            <span data-message-copy>{copy}</span>
          </div>
        </section>
        <section id="notice">
          <h2>Shared warning notice</h2>
          <ProductNotice tone="warning">{copy}</ProductNotice>
        </section>
        <section id="single-line-dismiss">
          <h2>One-line error with close</h2>
          <ProductNotice tone="error" onDismiss={() => {}}>
            Sign-in timed out. Sign in again.
          </ProductNotice>
        </section>
        <section id="detail-dismiss">
          <h2>Warning with a separate detail</h2>
          <ProductNotice tone="warning" detail="Choose another folder." onDismiss={() => {}}>
            Folder unavailable.
          </ProductNotice>
        </section>
        <section id="panel">
          <h2>Shared panel warning</h2>
          <ProductPanelMessage tone="warning" message={copy} />
        </section>
        <section id="error">
          <h2>Shared field error</h2>
          <ProductFieldError>{copy}</ProductFieldError>
        </section>
        <section id="problem">
          <h2>Node problem line</h2>
          <div class="problem-box">
            <ProblemLines
              lines={[
                { key: 'folder', kind: 'warning', message: copy, actions: [] },
              ]}
            />
          </div>
        </section>
        <section id="button">
          <h2>Button warning</h2>
          <ButtonBoxView
            box={{ tone: 'warn', message: copy }}
            under={{ x: 0, y: 0, width: 320, height: 0 }}
            onCancel={() => {}}
          />
        </section>
        <section id="toast">
          <h2>Error toast</h2>
          <ProductToast
            notification={{ tone: 'error', message: copy, persistent: true }}
            onDismiss={() => {}}
          />
        </section>
      </>
    ),
    container,
  )
}
