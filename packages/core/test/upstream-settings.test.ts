/**
 * Generation settings found in the workflow behind a Save Image node, and the
 * values compile sends for them.
 */
import { describe, expect, it } from 'vitest'
import { compile } from '../src/compile/compile.js'
import type { Json, WorkflowDocument } from '../src/format/document.js'
import { asConnectionId } from '../src/ids.js'
import type { BodyRow, InputSpec, NodeSchema, OutputSpec, TypeExpr, UpstreamSetting } from '../src/schema/model.js'
import { elabInputsOf, elaborateInterface } from '../src/schema/elaborate.js'
import { findUpstreamSetting } from '../src/upstream-settings.js'

const T = (name: string): TypeExpr => ({ kind: 'concrete', name })
const inp = (id: string, type: string, extra?: Partial<InputSpec>): InputSpec => ({ kind: 'input', id, type: T(type), optional: false, ...extra })
const out = (id: string, type: string): OutputSpec => ({ kind: 'output', id, type: T(type) })
const field = (id: string, type: string, widgetType: string, extra?: Partial<InputSpec>): InputSpec =>
  inp(id, type, { widget: { widgetType, options: {} }, ...extra })
const schemaOf = (type: string, body: BodyRow[], isOutputNode = false): NodeSchema =>
  ({ type, displayName: type, category: 'test', source: 'v3', isOutputNode, body })

const SETTINGS: readonly [UpstreamSetting, string, string][] = [
  ['prompt', 'STRING', 'STRING'], ['negative_prompt', 'STRING', 'STRING'], ['seed', 'INT', 'INT'], ['steps', 'INT', 'INT'],
  ['cfg', 'FLOAT', 'FLOAT'], ['sampler', 'STRING', 'STRING'], ['scheduler', 'STRING', 'STRING'], ['model', 'ASSET', 'ASSET'],
]

const schemas: Record<string, NodeSchema> = {
  Checkpoint: schemaOf('Checkpoint', [
    field('ckpt_name', 'ASSET', 'ASSET', { widget: { widgetType: 'ASSET', options: {}, kind: 'model/checkpoint' } }),
    out('MODEL', 'MODEL'), out('CLIP', 'CLIP'), out('VAE', 'VAE'),
  ]),
  Lora: schemaOf('Lora', [
    inp('model', 'MODEL'), inp('clip', 'CLIP'),
    field('lora_name', 'ASSET', 'ASSET', { widget: { widgetType: 'ASSET', options: {}, kind: 'model/lora' } }),
    out('MODEL', 'MODEL'), out('CLIP', 'CLIP'),
  ]),
  TextEncode: schemaOf('TextEncode', [
    field('text', 'STRING', 'STRING', { widget: { widgetType: 'STRING', options: { multiline: true } } }),
    inp('clip', 'CLIP'), out('CONDITIONING', 'CONDITIONING'),
  ]),
  Combine: schemaOf('Combine', [inp('conditioning_1', 'CONDITIONING'), inp('conditioning_2', 'CONDITIONING'), out('CONDITIONING', 'CONDITIONING')]),
  ZeroOut: schemaOf('ZeroOut', [inp('conditioning', 'CONDITIONING'), out('CONDITIONING', 'CONDITIONING')]),
  ApplyControl: schemaOf('ApplyControl', [
    inp('positive', 'CONDITIONING'), inp('negative', 'CONDITIONING'), out('positive', 'CONDITIONING'), out('negative', 'CONDITIONING'),
  ]),
  EmptyLatent: schemaOf('EmptyLatent', [out('LATENT', 'LATENT')]),
  KSampler: schemaOf('KSampler', [
    inp('model', 'MODEL'),
    field('seed', 'INT', 'INT', { seed: true }),
    field('steps', 'INT', 'INT'), field('cfg', 'FLOAT', 'FLOAT'),
    field('sampler_name', 'STRING', 'STRING'), field('scheduler', 'STRING', 'STRING'),
    inp('positive', 'CONDITIONING'), inp('negative', 'CONDITIONING'), inp('latent_image', 'LATENT'),
    out('LATENT', 'LATENT'),
  ]),
  Decode: schemaOf('Decode', [inp('samples', 'LATENT'), inp('vae', 'VAE'), out('IMAGE', 'IMAGE')]),
  Blend: schemaOf('Blend', [inp('image1', 'IMAGE'), inp('image2', 'IMAGE'), out('IMAGE', 'IMAGE')]),
  SaveImage: schemaOf('SaveImage', [
    inp('images', 'IMAGE'),
    ...SETTINGS.map(([setting, type, widgetType]) =>
      field(setting, type, widgetType, { optional: true, automatic: { upstream: setting, input: 'images' } })),
  ], true),
}
const resolve = (type: string): NodeSchema | undefined => schemas[type]

type End = { node: string; port: string }
const P = (node: string, port: string): End => ({ node, port })
const docOf = (nodes: Record<string, { type: string; values?: Record<string, Json> }>, links: [End, End][]): WorkflowDocument => ({
  format: 'dinkster-workflow',
  formatVersion: 1,
  lineage: 'test-lineage',
  root: 'g0',
  graphs: {
    g0: {
      id: 'g0',
      name: 'g0',
      nodes: Object.fromEntries(Object.entries(nodes).map(([id, node]) => [id, { id, type: node.type, values: node.values ?? {} }])),
      links: Object.fromEntries(links.map(([from, to], i) => [`l${i}`, { id: `l${i}`, from, to }])),
      nets: {},
      reroutes: {},
      nextOrdinal: 100,
    },
  },
  view: { graphs: {} },
}) as unknown as WorkflowDocument

const checkpoint = { digest: `blake3:${'a'.repeat(64)}`, name: 'base.safetensors', size: 10, mediaType: '', virtualPath: 'checkpoints/base.safetensors' }
const lora = { ...checkpoint, digest: `blake3:${'b'.repeat(64)}`, name: 'style.safetensors', virtualPath: 'loras/style.safetensors' }
const sampled = {
  seed: 42, steps: 30, cfg: 6.5, sampler_name: 'euler_ancestral', scheduler: 'karras',
}

/** Checkpoint -> KSampler -> Decode -> SaveImage, with a prompt and a negative prompt. */
const basic = (): { nodes: Parameters<typeof docOf>[0]; links: [End, End][] } => ({
  nodes: {
    ckpt: { type: 'Checkpoint', values: { ckpt_name: checkpoint } },
    pos: { type: 'TextEncode', values: { text: 'a red fox' } },
    neg: { type: 'TextEncode', values: { text: 'blurry' } },
    latent: { type: 'EmptyLatent' },
    sampler: { type: 'KSampler', values: sampled },
    decode: { type: 'Decode' },
    save: { type: 'SaveImage' },
  },
  links: [
    [P('ckpt', 'MODEL'), P('sampler', 'model')],
    [P('ckpt', 'CLIP'), P('pos', 'clip')],
    [P('ckpt', 'CLIP'), P('neg', 'clip')],
    [P('pos', 'CONDITIONING'), P('sampler', 'positive')],
    [P('neg', 'CONDITIONING'), P('sampler', 'negative')],
    [P('latent', 'LATENT'), P('sampler', 'latent_image')],
    [P('sampler', 'LATENT'), P('decode', 'samples')],
    [P('ckpt', 'VAE'), P('decode', 'vae')],
    [P('decode', 'IMAGE'), P('save', 'images')],
  ],
})

const find = (doc: WorkflowDocument, setting: UpstreamSetting) => findUpstreamSetting(doc, resolve, { graphId: 'g0', instancePath: [] }, 'save', 'images', setting)

describe('settings found upstream', () => {
  it('finds all eight settings through the decode behind the image', () => {
    const { nodes, links } = basic()
    const doc = docOf(nodes, links)
    expect(Object.fromEntries(SETTINGS.map(([setting]) => [setting, find(doc, setting)]))).toEqual({
      prompt: 'a red fox', negative_prompt: 'blurry', seed: 42, steps: 30, cfg: 6.5,
      sampler: 'euler_ancestral', scheduler: 'karras', model: checkpoint,
    })
  })

  it('finds nothing when two different samplers are equally near', () => {
    const { nodes, links } = basic()
    const doc = docOf({
      ...nodes,
      sampler2: { type: 'KSampler', values: { ...sampled, steps: 12 } },
      decode2: { type: 'Decode' },
      blend: { type: 'Blend' },
    }, [
      ...links.filter(([, to]) => to.node !== 'save'),
      [P('ckpt', 'MODEL'), P('sampler2', 'model')],
      [P('pos', 'CONDITIONING'), P('sampler2', 'positive')],
      [P('neg', 'CONDITIONING'), P('sampler2', 'negative')],
      [P('latent', 'LATENT'), P('sampler2', 'latent_image')],
      [P('sampler2', 'LATENT'), P('decode2', 'samples')],
      [P('decode', 'IMAGE'), P('blend', 'image1')],
      [P('decode2', 'IMAGE'), P('blend', 'image2')],
      [P('blend', 'IMAGE'), P('save', 'images')],
    ])
    for (const [setting] of SETTINGS) expect(find(doc, setting)).toBeUndefined()
  })

  it('follows a LoRA chain back to the checkpoint file', () => {
    const { nodes, links } = basic()
    const doc = docOf({
      ...nodes,
      lora1: { type: 'Lora', values: { lora_name: lora } },
      lora2: { type: 'Lora', values: { lora_name: lora } },
    }, [
      ...links.filter(([, to]) => !(to.node === 'sampler' && to.port === 'model')),
      [P('ckpt', 'MODEL'), P('lora1', 'model')],
      [P('lora1', 'MODEL'), P('lora2', 'model')],
      [P('lora2', 'MODEL'), P('sampler', 'model')],
    ])
    expect(find(doc, 'model')).toEqual(checkpoint)
  })

  it('finds no prompt when two text encoders are combined', () => {
    const { nodes, links } = basic()
    const doc = docOf({
      ...nodes,
      extra: { type: 'TextEncode', values: { text: 'in a forest' } },
      combine: { type: 'Combine' },
    }, [
      ...links.filter(([, to]) => !(to.node === 'sampler' && to.port === 'positive')),
      [P('ckpt', 'CLIP'), P('extra', 'clip')],
      [P('pos', 'CONDITIONING'), P('combine', 'conditioning_1')],
      [P('extra', 'CONDITIONING'), P('combine', 'conditioning_2')],
      [P('combine', 'CONDITIONING'), P('sampler', 'positive')],
    ])
    expect(find(doc, 'prompt')).toBeUndefined()
    expect(find(doc, 'negative_prompt')).toBe('blurry')
  })

  it('follows a prompt kept under its own name and finds none through changed conditioning', () => {
    const { nodes, links } = basic()
    const doc = docOf({ ...nodes, control: { type: 'ApplyControl' }, zero: { type: 'ZeroOut' } }, [
      ...links.filter(([, to]) => !(to.node === 'sampler' && (to.port === 'positive' || to.port === 'negative'))),
      [P('pos', 'CONDITIONING'), P('control', 'positive')],
      [P('neg', 'CONDITIONING'), P('control', 'negative')],
      [P('control', 'positive'), P('sampler', 'positive')],
      [P('control', 'negative'), P('zero', 'conditioning')],
      [P('zero', 'CONDITIONING'), P('sampler', 'negative')],
    ])
    expect(find(doc, 'prompt')).toBe('a red fox')
    expect(find(doc, 'negative_prompt')).toBeUndefined()
  })

  it('leaves a row whose setting is not found empty and unmarked', () => {
    const save = schemas['SaveImage']!
    const rows = (upstream: (input: string, setting: UpstreamSetting) => Json | undefined) =>
      Object.fromEntries(elabInputsOf(elaborateInterface(save, { values: { cfg: 3 } }, undefined, { upstream }))
        .map((item) => [item.address.port, item]))
    const none = rows(() => undefined)
    for (const [setting] of SETTINGS) {
      expect(none[setting]).not.toHaveProperty('automatic')
      expect(none[setting]).not.toHaveProperty('automaticIfEmptied')
    }
    expect(rows((_, setting) => setting === 'steps' || setting === 'cfg' ? 9 : undefined)).toMatchObject({
      steps: { automatic: { value: 9, state: 'worked-out' } }, cfg: { automaticIfEmptied: { value: 9, state: 'worked-out' } },
    })
  })

  it('sends a found value, leaves out one not found, and keeps a typed value', () => {
    const { nodes, links } = basic()
    const doc = docOf({
      ...nodes,
      // No text to find for the negative prompt.
      neg: { type: 'TextEncode' },
      save: { type: 'SaveImage', values: { steps: 7 } },
    }, links)
    const result = compile({ document: doc, revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('c0'), schemaHash: 'test' })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    const inputs = result.artifact.prompt['save']!.inputs
    expect(inputs).toMatchObject({ prompt: 'a red fox', seed: 42, steps: 7, cfg: 6.5, sampler: 'euler_ancestral', scheduler: 'karras', model: checkpoint })
    expect(inputs).not.toHaveProperty('negative_prompt')
  })
})
