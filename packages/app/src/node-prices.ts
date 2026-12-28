import type { NodeBadge, SceneNode } from '@dinkster/canvas'
import type { DinksterConnection } from '@dinkster/client'
import { buildGraphConnectivity, inputsOf, normalizedComboOptions, outputsOf, t, type NodeSchema, type WorkflowDocument } from '@dinkster/core'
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
      const badge = (glyph: string): NodeBadge => ({ id: 'core.price', glyph, color, interactive: false, neutralGround: true })
      return {
        price(node: SceneNode, schema: NodeSchema) {
          const type = schema.type
          if (!type.startsWith('dinkster.remote.')) return
          const input = inputsOf(schema).find(row => row.id === 'resolution')
          if (!input) return
          const graph = doc.graphs[node.source?.graphId ?? graphId]
          const connected = graph && buildGraphConnectivity(graph)(node.node.id)
          if (connected?.isInputConnected(input.id) || connected?.isInputBound?.(input.id)) return badge(t('canvas.price.linked'))
          const version = (schema.ext?.['dinkster'] as { version?: number } | undefined)?.version
          const resolution = Object.hasOwn(node.node.values, input.id) ? node.node.values[input.id] : input.widget?.default
          if (!connected || schema.unavailableReason || !version || !input.widget || typeof resolution !== 'string' ||
            !normalizedComboOptions(input.widget).some(option => option.value === resolution)) return badge(t('canvas.price.unavailable'))
          const params = [connection.principalGeneration.get(), type, version, resolution]
          const key = JSON.stringify(params)
          let price = next.get(key) ?? current.get(key)
          if (!price) {
            const read = dataRead(connection, 'node-estimate', params, () => connection.api.catalog.estimate(type, version, resolution),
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
          if (price.amount === undefined) return badge(t('canvas.price.pending'))
          if (price.amount === null) return badge(t('canvas.price.unavailable'))
          const outputs = outputsOf(schema)
          const single = outputs.length === 1 ? outputs[0] : undefined
          const asset = single && !single.isList && !single.optional && single.type.kind === 'asset' ? single.type.element : undefined
          const kind = asset?.kind === 'concrete' ? asset.name : undefined
          const output = kind === 'IMAGE' ? 'image' : kind === 'VIDEO' ? 'video' : 'generation'
          const digits = price.amount.padStart(9, '0')
          const fraction = digits.slice(-8).replace(/0+$/, '').padEnd(2, '0')
          const exact = t(`canvas.price.${output}`, { amount: `$${digits.slice(0, -8)}.${fraction}` })
          return {
            id: 'core.price', color, neutralGround: true,
            glyph: t(`canvas.price.${output}`, { amount: dollars(price.amount) }),
            price: { selection: key, exact },
          } satisfies NodeBadge
        },
        finish() { current = next },
      }
    },
  }
}
