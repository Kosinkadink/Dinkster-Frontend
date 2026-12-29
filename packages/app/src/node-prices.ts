import type { NodeBadge, SceneNode } from '@dinkster/canvas'
import type { DinksterConnection } from '@dinkster/client'
import { buildGraphConnectivity, inputsOf, nanoBanana3, nanoMaskResolution, normalizedComboOptions, outputsOf, seedance26, t, type NodeSchema, type WorkflowDocument } from '@dinkster/core'
import { dataChanged, dataRead, dataRevision } from './data-invalidation.js'

// Only the badge rounds: one thousandth of a dollar is 100,000 uc.
function dollars(uc: string): string {
  const amount = BigInt(uc)
  if (amount < 100_000n) return '<$0.001'
  if (amount > 99_900_000_000n) return '>$999'
  const mills = (amount + 50_000n) / 100_000n
  const fraction = String(mills % 1000n).padStart(3, '0').replace(/0$/, '')
  return `$${mills / 1000n}.${fraction}`
}

interface DisplayPrice {
  amount?: string | null
}

/** Only settings still on this canvas can supply a label to its next overlay pass. */
export function createNodePrices(repaint: () => void) {
  let current = new Map<string, DisplayPrice>()
  let owner: DinksterConnection | undefined
  let stop: (() => void) | undefined
  const clear = () => {
    stop?.()
    stop = undefined
    owner = undefined
    current.clear()
  }
  const refresh = () => {
    if (!current.size) return
    current.clear()
    repaint()
  }
  const focus = () => {
    if (owner && current.size) dataChanged(owner, 'node-estimate')
  }
  window.addEventListener('focus', focus)
  return {
    clear,
    dispose() { window.removeEventListener('focus', focus); clear() },
    begin(connection: DinksterConnection, doc: WorkflowDocument, graphId: string, color: string) {
      if (owner !== connection) {
        clear()
        owner = connection
        stop = dataRevision(connection, 'node-estimate').subscribe(refresh)
      }
      const next = new Map<string, DisplayPrice>()
      const badge = (glyph: string, selection = glyph, detail = glyph): NodeBadge => ({
        id: 'core.price', icon: 'coins', glyph, color, neutralGround: true,
        price: { selection, exact: t('canvas.price.paid', { detail }) },
      })
      const invalid = (reason: string) => badge(t('canvas.price.unavailable'), reason, reason)
      return {
        price(node: SceneNode, schema: NodeSchema, count: (port: string) => number | undefined) {
          const type = schema.type
          if (!type.startsWith('dinkster.remote.')) return
          const inputs = inputsOf(schema)
          const input = inputs.find(row => row.id === 'resolution')
          if (!input) return
          const outputs = outputsOf(schema)
          const single = outputs.length === 1 ? outputs[0] : undefined
          const asset = single && !single.isList && !single.optional && single.type.kind === 'asset' ? single.type.element : undefined
          const kind = asset?.kind === 'concrete' ? asset.name : undefined
          const seconds = kind === 'VIDEO' ? inputs.find(row => row.id === 'duration') : undefined
          const graph = doc.graphs[node.source?.graphId ?? graphId]
          const connected = graph && buildGraphConnectivity(graph)(node.node.id)
          const linked = (id: string) => connected?.isInputConnected(id) || connected?.isInputBound?.(id)
          const masked = type === nanoBanana3 && linked('mask')
          if (type === nanoBanana3) {
            const images = count('images')
            if (masked && (!linked('images') || (images !== undefined && images !== 1))) return invalid(t('canvas.price.maskImage'))
            if (images !== undefined && images > 14) return invalid(t('canvas.price.imageLimit', { limit: 14 }))
          }
          if (type === seedance26) {
            if (linked('reference_images') && (linked('first_frame') || linked('last_frame'))) return invalid(t('canvas.price.frameMix'))
            if ((count('reference_images') ?? 0) > 30) return invalid(t('canvas.price.imageLimit', { limit: 30 }))
            if ((count('reference_audios') ?? 0) > 10) return invalid(t('canvas.price.audioLimit'))
          }
          if ((!masked && linked(input.id)) || (seconds && linked(seconds.id))) return badge(t('canvas.price.linked'))
          const version = (schema.ext?.['dinkster'] as { version?: number } | undefined)?.version
          const value = (row: typeof input) => Object.hasOwn(node.node.values, row.id) ? node.node.values[row.id] : row.widget?.default
          const resolution = masked ? nanoMaskResolution : value(input)
          let duration: number | undefined
          if (seconds) {
            const selected = value(seconds)
            const { min, max } = seconds.widget?.options ?? {}
            if (typeof selected !== 'number' || !Number.isSafeInteger(selected) || selected <= 0 ||
              (typeof min === 'number' && selected < min) || (typeof max === 'number' && selected > max)) return badge(t('canvas.price.unavailable'))
            duration = selected
          }
          if (!connected || schema.unavailableReason || !version || !input.widget || typeof resolution !== 'string' ||
            !normalizedComboOptions(input.widget).some(option => option.value === resolution)) return badge(t('canvas.price.unavailable'))
          const params = [connection.principalGeneration.get(), type, version, resolution, duration]
          const key = JSON.stringify(params)
          let price = next.get(key) ?? current.get(key)
          if (!price) {
            const read = dataRead(connection, 'node-estimate', params, () => connection.api.catalog.estimate(type, version, resolution, duration),
              { shared: () => false, live: false })
            const pending: DisplayPrice = {}
            price = pending
            void read().catch(() => null).then(amount => {
              if (current.get(key) !== pending) return
              pending.amount = amount
              repaint()
            })
          }
          next.set(key, price)
          if (price.amount === undefined) return badge(t('canvas.price.pending'), key)
          if (price.amount === null) return badge(t('canvas.price.unavailable'), key)
          const output = kind === 'IMAGE' ? 'image' : kind === 'VIDEO' ? 'video' : 'generation'
          const digits = price.amount.padStart(9, '0')
          const fraction = digits.slice(-8).replace(/0+$/, '').padEnd(2, '0')
          const exact = t(`canvas.price.${output}`, { amount: `$${digits.slice(0, -8)}.${fraction}` })
          return badge(t(`canvas.price.compact.${output}`, { amount: dollars(price.amount) }), key, exact)
        },
        finish() { current = next },
      }
    },
  }
}
