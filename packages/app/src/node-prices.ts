import type { NodeBadge, SceneNode } from '@dinkster/canvas'
import type { DinksterConnection } from '@dinkster/client'
import { buildGraphConnectivity, inputsOf, normalizedComboOptions, outputsOf, t, type NodeSchema, type WorkflowDocument } from '@dinkster/core'
import { dataChanged, dataRead, dataRevision } from './data-invalidation.js'

// One USD is 100,000,000 uc. Keep all significant digits without rounding through a float.
function dollars(uc: string): string {
  const digits = uc.padStart(9, '0')
  return `${digits.slice(0, -8)}.${digits.slice(-8).replace(/0+$/, '').padEnd(2, '0')}`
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
          const output = outputsOf(schema)[0]?.id
          if (!input || (output !== 'image' && output !== 'video')) return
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
          const amount = dollars(price.amount)
          return badge(t(`canvas.price.${output}${amount.length > 7 ? 'Compact' : ''}`, { amount }))
        },
        finish() { current = next },
      }
    },
  }
}
