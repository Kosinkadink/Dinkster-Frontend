import { t, type WidgetRegistry } from '@dinkster/core'
import { canvasPaintTokens, defaultTokens, registryWidgetMeasure, type TextMeasurer, type WidgetMeasure } from '@dinkster/canvas'

/**
 * The height of the recorder's one sentence on a backend that cannot take
 * uploads, wrapped at the narrowest editor space, as the editor draws it.
 */
const noUploadsHeights = new Map<string, number>()
function noUploadsHeight(): number {
  const sentence = t('audioRecordWidget.native')
  const known = noUploadsHeights.get(sentence)
  if (known !== undefined) return known
  const space = canvasPaintTokens.node.editorSpace
  const probe = document.createElement('div')
  probe.className = 'dinkster-canvas-editor'
  probe.style.left = '-10000px'
  probe.style.width = `${space.minWidth - defaultTokens.rowGeometry.fieldInsetX * 2}px`
  const note = document.createElement('div')
  note.className = 'dinkster-canvas-editor-note'
  note.dataset['wrap'] = 'true'
  note.textContent = sentence
  probe.append(note)
  document.body.append(probe)
  const height = note.offsetHeight
  probe.remove()
  // An unstyled page measures nothing; measure again once the styles are in.
  if (height > 0) noUploadsHeights.set(sentence, height)
  return height
}

/**
 * The scene and command paths must measure the same geometry. `uploadsRefused`
 * says the backend cannot take uploads, so a recorder is only its sentence.
 */
export function canvasMeasures(registry: () => WidgetRegistry, uploadsRefused?: () => boolean): {
  measure: TextMeasurer
  widgetMeasure: WidgetMeasure
} {
  let context: CanvasRenderingContext2D | null | undefined
  const measure: TextMeasurer = (text, role) => {
    context ??= document.createElement('canvas').getContext('2d')!
    context.font = role === 'title' || role === 'renamedTitle'
      ? `${role === 'renamedTitle' ? 'italic ' : ''}${canvasPaintTokens.type.semiboldWeight} ${defaultTokens.titleFontSize}px ${defaultTokens.fontFamily}`
      : `${defaultTokens.fontSize}px ${defaultTokens.fontFamily}`
    return context.measureText(text).width
  }
  // The registry can change between calls, so each question asks the current one.
  const widgetMeasure = registryWidgetMeasure(
    { kind: (type) => registry().kind(type), viewsFor: (type) => registry().viewsFor(type) },
    (measured) => {
      // Live media editors mount without controls until their inputs resolve.
      if (measured.viewId === 'core.imageCompare' || measured.viewId === 'core.crop' || measured.viewId === 'core.trim')
        return { ...measured, editorControls: 0 }
      return measured.viewId === 'core.audioRecord' && uploadsRefused?.() === true
        ? { ...measured, editorControls: noUploadsHeight() } : measured
    },
  )
  return { measure, widgetMeasure }
}
