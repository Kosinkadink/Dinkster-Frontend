import type { Json, JsonObject } from '@dinkster/core'
import type { CanvasRegionFields } from '@dinkster/ui'

const object = (value: Json | undefined): JsonObject | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
const number = (value: Json | undefined) => typeof value === 'number' && Number.isFinite(value) ? value : undefined

export interface EditableRegion {
  readonly fields: CanvasRegionFields
  readonly record: JsonObject
}

/** The legacy boxes/elements inputs and a lossless regions value share this editor. */
export function regionsInput(value: Json | undefined, frame: { readonly width: number; readonly height: number }): JsonObject | undefined {
  if (typeof value === 'string') {
    if (!value.trim()) value = []
    else { try { value = JSON.parse(value) as Json } catch { return undefined } }
  }
  if (editableRegions(value) !== undefined) {
    const record = object(value)!, frames = record['frames'] as readonly Json[]
    return { ...record, frames: [frames[0] ?? []], image_size: [frame.height, frame.width] }
  }
  if (Array.isArray(value) && Array.isArray(value[0])) value = value[0]
  const entries = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]
  const records: JsonObject[] = []
  for (const entry of entries) {
    const box = object(entry)
    if (!box) return undefined
    const bounds = box['bbox'], element = Array.isArray(bounds) && bounds.length === 4 && bounds.every((item) => number(item) !== undefined)
    const metadata = object(box['metadata']) ?? {}, properties = object(metadata['properties']) ?? {}
    let x = number(box['x']), y = number(box['y']), width = number(box['width']), height = number(box['height'])
    if (element) {
      const [y1, x1, y2, x2] = bounds as readonly number[]
      x = Math.round(Math.min(x1!, x2!) * frame.width / 1000); y = Math.round(Math.min(y1!, y2!) * frame.height / 1000)
      width = Math.round(Math.abs(x2! - x1!) * frame.width / 1000); height = Math.round(Math.abs(y2! - y1!) * frame.height / 1000)
    }
    if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined
    if (width < 0) { x += width; width = -width }
    if (height < 0) { y += height; height = -height }
    const label = element ? box['desc'] : metadata['desc'], text = element ? box['text'] : metadata['text']
    const colors = element ? box['color_palette'] : metadata['palette']
    records.push({ box: { x, y, width, height }, label: typeof label === 'string' && label ? label : null,
      score: null, id: null, mask: null, properties: { ...properties,
        ...(typeof text === 'string' && text ? { text } : {}),
        ...(Array.isArray(colors) && colors.length ? { colors: colors.slice(0, 5) } : {}),
      } })
  }
  return writeRegions(records, frame)
}

/** Frame zero in wire order. Masks remain opaque, including their encoded bytes. */
export function editableRegions(value: Json | undefined): readonly EditableRegion[] | undefined {
  const frames = object(value)?.['frames']
  if (!Array.isArray(frames)) return undefined
  if (!frames.length) return []
  if (!Array.isArray(frames[0])) return undefined
  const result: EditableRegion[] = []
  for (const entry of frames[0]) {
    const record = object(entry), box = object(record?.['box'])
    if (!record || !box) return undefined
    const x = number(box['x']), y = number(box['y']), width = number(box['width']), height = number(box['height'])
    if (x === undefined || y === undefined || width === undefined || height === undefined || width < 0 || height < 0) return undefined
    const properties = object(record['properties']), colors = properties?.['colors']
    result.push({ record, fields: { x, y, width, height,
      label: typeof record['label'] === 'string' ? record['label'] : '',
      text: typeof properties?.['text'] === 'string' ? properties['text'] : '',
      colors: Array.isArray(colors) ? colors.filter((color): color is string => typeof color === 'string').slice(0, 5) : [],
    } })
  }
  return result
}

/** Only a real geometry change invalidates the mask; all other fields pass through. */
export function changeRegion(region: EditableRegion, change: Partial<CanvasRegionFields>): JsonObject {
  const box = { ...object(region.record['box']) }
  let moved = false
  for (const part of ['x', 'y', 'width', 'height'] as const) {
    if (change[part] !== undefined && change[part] !== region.fields[part]) {
      box[part] = change[part]
      moved = true
    }
  }
  const properties = { ...object(region.record['properties']) }
  if (change.text !== undefined) properties['text'] = change.text
  if (change.colors !== undefined) properties['colors'] = [...change.colors].slice(0, 5)
  return { ...region.record, box, properties,
    ...(change.label === undefined ? {} : { label: change.label }),
    ...(moved ? { mask: null } : {}),
  }
}

export function writeRegions(regions: readonly JsonObject[], frame: { readonly width: number; readonly height: number }): JsonObject {
  return { frames: [[...regions]], image_size: [frame.height, frame.width] }
}
