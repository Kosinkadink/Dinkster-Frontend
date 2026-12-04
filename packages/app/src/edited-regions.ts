import type { Json, JsonObject } from '@dinkster/core'
import type { CanvasRegionFields } from '@dinkster/ui'

const object = (value: Json | undefined): JsonObject | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
const number = (value: Json | undefined) => typeof value === 'number' && Number.isFinite(value) ? value : undefined

export interface EditableRegion {
  readonly fields: CanvasRegionFields
  readonly record: JsonObject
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
