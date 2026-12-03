import { ProductField, ProductResizeHandle, ProductScrollbar, ProductSection, ProductTextArea } from '../src/index.js'

export function ResizeGallery() {
  let notes!: HTMLTextAreaElement
  let panel!: HTMLDivElement
  let disabled!: HTMLDivElement
  return <ProductSection title="Resize surfaces">
    <p class="dinkster-description">Drag the field's bottom edge or the panel's corner, or focus a handle and use the arrow keys. The text field changes height; the panel changes width and height.</p>
    <ProductField label="Notes">{(attributes) => <div class="dinkster-resize-example" data-example="notes">
      <ProductTextArea {...attributes} ref={notes} rows={5} value="Keep these notes while changing the field height." />
      <ProductResizeHandle target={() => notes} label="Resize notes" axis="vertical" />
    </div>}</ProductField>
    <div class="dinkster-resize-example dinkster-resize-example-panel" ref={panel} data-example="panel">
      <p>Panel content stays available while its surface changes size.</p>
      <ProductResizeHandle target={() => panel} label="Resize panel" />
    </div>
    <ProductScrollbar />
    <div class="dinkster-resize-example dinkster-resize-example-panel" ref={disabled} data-example="disabled">
      <p>This panel keeps its size and has no resize handle.</p>
      <ProductResizeHandle target={() => disabled} label="Resize unavailable panel" disabled />
    </div>
    <ProductScrollbar />
  </ProductSection>
}
