import type { NodeBadge, SceneNode } from '@dinkster/canvas'
import type { DinksterConnection } from '@dinkster/client'
import { buildGraphConnectivity, inputsOf, isPartnerSetting, t, type NodeSchema, type WorkflowDocument } from '@dinkster/core'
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
          const { type, partner } = schema
          if (!partner?.generation) return
          const inputs = new Map(inputsOf(schema).map(input => [input.id, input]))
          const label = (id: string) => inputs.get(id)?.displayName ?? id.replaceAll('_', ' ')
          const graph = doc.graphs[node.source?.graphId ?? graphId]
          const connected = graph && buildGraphConnectivity(graph)(node.node.id)
          const version = (schema.ext?.['dinkster'] as { version?: number } | undefined)?.version
          if (!connected || schema.unavailableReason || !version || !Number.isSafeInteger(version) || version < 1) return badge(t('canvas.price.unavailable'))
          const linked = (id: string) => connected.isInputConnected(id) || connected.isInputBound?.(id)
          for (const [id, other] of Object.entries(partner.requiresSingle ?? {})) {
            if (linked(id) && (!linked(other) || (count(other) ?? 1) !== 1))
              return invalid(t('canvas.price.single', { input: label(id), other: label(other) }))
          }
          for (const [id, others] of Object.entries(partner.excludes ?? {})) {
            const other = linked(id) && others.find(linked)
            if (other) return invalid(t('canvas.price.excludes', { input: label(id), other: label(other) }))
          }
          for (const [id, limit] of Object.entries(partner.limits ?? {})) {
            if ((count(id) ?? 0) > limit) return invalid(t('canvas.price.limit', { input: label(id), limit }))
          }
          const providedInputs = Object.fromEntries(partner.presence.filter(linked).map(id => [id, true]))
          const settings: Record<string, string | number | boolean> = Object.create(null)
          for (const id of partner.selectors) {
            if (linked(id)) return badge(t('canvas.price.linked'))
            const input = inputs.get(id)
            const value = Object.hasOwn(node.node.values, id) ? node.node.values[id] : input?.widget?.default
            if (!input || !isPartnerSetting(input, value)) return badge(t('canvas.price.unavailable'))
            settings[id] = value
          }
          const params = [connection.principalGeneration.get(), type, version, JSON.stringify(settings), JSON.stringify(providedInputs)]
          const key = JSON.stringify(params)
          let price = next.get(key) ?? current.get(key)
          if (!price) {
            const read = dataRead(connection, 'node-estimate', params, () => connection.api.catalog.estimate(type, version, settings, providedInputs),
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
          const output = partner.unit ?? 'generation'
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
