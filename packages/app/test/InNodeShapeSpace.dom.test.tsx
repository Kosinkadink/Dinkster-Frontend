import type { Json } from '@dinkster/core'
import { render } from 'solid-js/web'
import { afterEach, expect, it } from 'vitest'
import { ShapeSpace } from '../src/InNodeShapeSpace.js'

let dispose: (() => void) | undefined
afterEach(() => { dispose?.(); document.body.replaceChildren() })
const root = () => { const element = document.createElement('div'); document.body.append(element); return element }
/** A 512 x 512 frame drawn 1000 pixels wide, so a frame pixel is at 1000 / 512 on the page. */
const page = (x: number) => x * 1000 / 512
const space = (shape: string, values: Record<string, Json>, commit: (value: Readonly<Record<string, Json>>) => void) => {
  const element = root()
  dispose = render(() => <ShapeSpace source={undefined} color="green" field={(part) => ({ frame_width: 512, frame_height: 512, ...values })[part]}
    choice={(id) => id === 'shape' ? shape : 'typed'} fixed={() => false} commit={commit} />, element)
  const svg = element.querySelector('svg')!
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000 } as DOMRect)
  svg.setPointerCapture = () => {}
  return svg
}

it('puts a point clicked on an edge between its neighbours, in the form the field holds', () => {
  let written: Readonly<Record<string, Json>> | undefined
  const svg = space('polygon', { points: '100,100;400,100;400,400' }, (value) => { written = value })
  svg.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: page(250), clientY: page(102) }))
  expect(written).toEqual({ points: '100,100;250,100;400,100;400,400' })
  dispose?.()
  space('polygon', { points: { width: 512, height: 512, frames: [[{ x: 100, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 400 }]] } }, (value) => { written = value })
    .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: page(300), clientY: page(300) }))
  expect(written).toEqual({ points: { width: 512, height: 512, frames: [[
    { x: 100, y: 100, visible: true }, { x: 400, y: 100, visible: true }, { x: 400, y: 400, visible: true }, { x: 300, y: 300, visible: true }]] } })
})

it('writes a centred box by its middle, rounded down as the node draws it', () => {
  let written: Readonly<Record<string, Json>> | undefined
  const svg = space('rectangle', { x: 100, y: 100, shape_width: 51, shape_height: 40, origin: 'center' }, (value) => { written = value })
  // The box's left edge is at 100 - 25 = 75; moving it 25 pixels right puts it at 100 and its middle at 125.
  svg.querySelector('[data-edge="move"]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: page(100), clientY: page(100) }))
  svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: page(125), clientY: page(100) }))
  svg.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }))
  expect(written).toEqual({ x: 125, y: 100, shape_width: 51, shape_height: 40 })
})

it('stops on the frame it shows when paused, and holds a frame chosen on the ruler', () => {
  // Animation frames run only when the test steps them.
  let queued = new Map<number, FrameRequestCallback>(), next = 1, now = performance.now()
  const realRequest = window.requestAnimationFrame, realCancel = window.cancelAnimationFrame
  window.requestAnimationFrame = (callback) => { queued.set(next, callback); return next++ }
  window.cancelAnimationFrame = (id) => { queued.delete(id) }
  const step = (ms: number) => { now += ms; const due = queued; queued = new Map(); for (const callback of due.values()) callback(now) }
  try {
    const element = root()
    dispose = render(() => <ShapeSpace source={undefined} color="green"
      field={(part) => ({ frame_width: 512, frame_height: 512, x: 256, y: 256, shape_width: 100, shape_height: 100, frames: 49 } as Record<string, Json>)[part]}
      choice={(id) => id === 'shape' ? 'ellipse' : 'typed'} fixed={() => false} commit={() => {}} />, element)
    const shown = () => element.querySelector('[role="slider"]')!.getAttribute('aria-valuenow')
    const play = element.querySelector<HTMLButtonElement>('.dinkster-canvas-editor-picture button')!
    play.click()
    for (let index = 0; index < 20; index++) step(50)
    expect(Number(shown())).toBeGreaterThan(0)
    play.click()
    const paused = shown()
    for (let index = 0; index < 20; index++) step(50)
    expect(shown()).toBe(paused)
    expect(queued.size).toBe(0)
    play.click()
    for (let index = 0; index < 5; index++) step(50)
    const ruler = element.querySelector<HTMLElement>('[role="slider"]')!
    ruler.focus()
    ruler.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    const chosen = shown()
    for (let index = 0; index < 20; index++) step(50)
    expect(shown()).toBe(chosen)
  } finally {
    window.requestAnimationFrame = realRequest; window.cancelAnimationFrame = realCancel
  }
})

it('draws a gradient that is already chosen when the picture opens', () => {
  let written: Readonly<Record<string, Json>> | undefined
  const svg = space('gradient', { start_x: 100, start_y: 100, end_x: 400, end_y: 300 }, (value) => { written = value })
  // Both ends are handles; dragging the end writes the end fields.
  expect(svg.querySelectorAll('circle').length).toBeGreaterThanOrEqual(2)
  svg.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: page(400), clientY: page(300) }))
  svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: page(450), clientY: page(320) }))
  svg.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }))
  expect(written).toEqual({ start_x: 100, start_y: 100, end_x: 450, end_y: 320 })
})
