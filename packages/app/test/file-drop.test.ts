import { describe, expect, it, vi } from 'vitest'
import type { NodeSchema, WorkflowDocument } from '@dinkster/core'
import { classifyDroppedFile, dropLoader, watchFileDropGraphOwner } from '../src/file-drop.js'
import { readLatentMetadata } from '../src/latent-metadata.js'

const file = (bytes: Uint8Array, name = 'drop.bin') => new File([new Uint8Array(bytes).buffer], name)
const crc32 = (bytes: Uint8Array) => {
  let crc = 0xffffffff
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0) }
  return (crc ^ 0xffffffff) >>> 0
}
const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length)
  new DataView(out.buffer).setUint32(0, data.length)
  out.set([...type].map((c) => c.charCodeAt(0)), 4)
  out.set(data, 8)
  new DataView(out.buffer).setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}
const png = (...chunks: Uint8Array[]) => {
  const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
  const header = new Uint8Array(13); new DataView(header.buffer).setUint32(0, 1); new DataView(header.buffer).setUint32(4, 1); header[8] = 8; header[9] = 6
  const framed = [chunk('IHDR', header), ...chunks, chunk('IDAT', Uint8Array.from([0])), chunk('IEND', new Uint8Array())]
  const length = signature.length + framed.reduce((sum, value) => sum + value.length, 0)
  const out = new Uint8Array(length); out.set(signature)
  let offset = signature.length
  for (const value of framed) { out.set(value, offset); offset += value.length }
  return out
}
const rawSafetensors = (text: string, body = Uint8Array.from([1, 2, 3, 4])) => {
  const raw = new TextEncoder().encode(text)
  const header = new Uint8Array(raw.length + (-raw.length & 7)); header.set(raw); header.fill(0x20, raw.length)
  const out = new Uint8Array(8 + header.length + body.length)
  new DataView(out.buffer).setBigUint64(0, BigInt(header.length), true)
  out.set(header, 8); out.set(body, 8 + header.length)
  return out
}
const safetensors = (table: Record<string, unknown>, metadata: Record<string, string> = {}, body = Uint8Array.from([1, 2, 3, 4])) =>
  rawSafetensors(JSON.stringify({ __metadata__: metadata, ...table }), body)
const tensor = (dtype: 'F16' | 'BF16' | 'F32' | 'F64', shape: number[], start: number, end: number) =>
  ({ dtype, shape, data_offsets: [start, end] })
const latent = (metadata: Record<string, string> = {}, body = Uint8Array.from([1, 2, 3, 4])) =>
  safetensors({ latent_tensor: tensor('F32', [1], 0, body.length) }, metadata, body)
const hint = (entries: Record<string, unknown>): string => JSON.stringify(Object.fromEntries(Object.entries(entries).sort(([left], [right]) => left.localeCompare(right))))

describe('safe file-drop classification', () => {
  it('requires transport framing and video payloads even for camera filenames', async () => {
    for (const size of [188, 192]) {
      const bytes = new Uint8Array(size * 4)
      for (let i = size - 188; i < bytes.length; i += size) bytes.set([0x47, 0x41, 0, 0x10], i)
      const name = size === 188 ? 'recording.ts' : 'camera.M2TS'
      const payload = 2 * size - 184
      bytes.set([0, 0, 1, 0xc0, 0, 0, 0x80, 0, 0], payload)
      expect((await classifyDroppedFile(file(bytes, name))).kind).toBe('rejected')
      bytes[payload + 3] = 0xe0
      expect(await classifyDroppedFile(file(bytes, name))).toEqual({ kind: 'video', mediaType: 'video/mp2t' })
      bytes[size - 188] = 0
      expect((await classifyDroppedFile(file(bytes, name))).kind).toBe('rejected')
    }
    expect((await classifyDroppedFile(file(new TextEncoder().encode('export const x = 1'), 'source.ts'))).kind).toBe('rejected')
  })

  it('recognizes workflow JSON by UTF-8 bytes, not its filename or MIME metadata', async () => {
    await expect(classifyDroppedFile(file(new TextEncoder().encode(' {"version":1}')))).resolves.toEqual({ kind: 'workflow', document: { version: 1 } })
    await expect(classifyDroppedFile(file(new TextEncoder().encode(`${' '.repeat(64 * 1024)}{"version":2}`)))).resolves.toEqual({ kind: 'workflow', document: { version: 2 } })
  })

  it('recognizes JPEG and WebP signatures and rejects script-shaped bytes', async () => {
    await expect(classifyDroppedFile(file(Uint8Array.from([0xff, 0xd8, 0xff, 0x00])))).resolves.toMatchObject({ kind: 'image', mediaType: 'image/jpeg' })
    await expect(classifyDroppedFile(file(new TextEncoder().encode('<script>alert(1)</script>'), 'fake.mp4'))).resolves.toMatchObject({ kind: 'rejected', code: 'fileDrop.unsupported' })
  })

  it('classifies large media without materializing the file and still validates complete PNG framing', async () => {
    for (const [bytes, expected] of [
      [Uint8Array.from([0xff, 0xd8, 0xff, 0x00]), { kind: 'image', mediaType: 'image/jpeg' }],
      [new TextEncoder().encode('GIF87a'), { kind: 'image', mediaType: 'image/gif' }],
      [new TextEncoder().encode('GIF89a'), { kind: 'image', mediaType: 'image/gif' }],
      [Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]), { kind: 'video', mediaType: 'video/webm' }],
      [Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]), { kind: 'video', mediaType: 'video/mp4' }],
    ] as const) {
      const source = file(bytes, 'untrusted.bin')
      Object.defineProperty(source, 'size', { value: 500_000_000 })
      source.arrayBuffer = async () => { throw new Error('Whole-file read forbidden') }
      source.slice = (start = 0, end = source.size) => {
        if (end - start > 64 * 1024) throw new Error('Unbounded classification read forbidden')
        return Blob.prototype.slice.call(source, start, end)
      }
      await expect(classifyDroppedFile(source)).resolves.toEqual(expected)
    }

    const framed = file(png(chunk('tEXt', new TextEncoder().encode('workflow\0{"nodes":[]}'))))
    framed.arrayBuffer = async () => { throw new Error('Whole-file read forbidden') }
    await expect(classifyDroppedFile(framed)).resolves.toMatchObject({ kind: 'image', embeddedWorkflow: { nodes: [] } })
  })

  it('checks large and many PNG image-data chunks in bounded reads without imposing a metadata admission cap', async () => {
    const source = file(png(
      chunk('IDAT', new Uint8Array(16 * 1024 * 1024 + 1)),
      ...Array.from({ length: 512 }, () => chunk('IDAT', new Uint8Array())),
    ))
    source.arrayBuffer = async () => { throw new Error('Whole-file read forbidden') }
    source.slice = (start = 0, end = source.size) => {
      if (end - start > 64 * 1024) throw new Error('Unbounded PNG read forbidden')
      return Blob.prototype.slice.call(source, start, end)
    }
    await expect(classifyDroppedFile(source)).resolves.toEqual({ kind: 'image', mediaType: 'image/png' })
  })

  it('extracts bounded uncompressed Comfy workflow text from PNG', async () => {
    const text = new TextEncoder().encode('workflow\0{"nodes":[]}')
    await expect(classifyDroppedFile(file(png(chunk('tEXt', text))))).resolves.toEqual({
      kind: 'image', mediaType: 'image/png', embeddedWorkflow: { nodes: [] },
    })
  })

  it('opens the Dinkster document a picture was saved from rather than its ComfyUI workflow', async () => {
    const text = (key: string, value: string) => chunk('tEXt', new TextEncoder().encode(`${key}\0${value}`))
    const dinkster = { graphs: { g0: { nodes: {} } } }
    for (const chunks of [
      [text('workflow', '{"nodes":[]}'), text('dinkster_workflow', JSON.stringify(dinkster))],
      [text('dinkster_workflow', JSON.stringify(dinkster)), text('workflow', '{"nodes":[]}')],
    ]) {
      await expect(classifyDroppedFile(file(png(...chunks)))).resolves.toEqual({
        kind: 'image', mediaType: 'image/png', embeddedWorkflow: dinkster,
      })
    }
    // Save Image writes JPEG and WebP metadata as a JSON object of strings in EXIF UserComment.
    const comment = new TextEncoder().encode('ASCII\0\0\0' + JSON.stringify({ workflow: '{"nodes":[]}', dinkster_workflow: JSON.stringify(dinkster) }))
    const tiff = new Uint8Array(26 + comment.length)
    const view = new DataView(tiff.buffer)
    tiff.set([0x49, 0x49, 42, 0]); view.setUint32(4, 8, true); view.setUint16(8, 1, true)
    view.setUint16(10, 0x9286, true); view.setUint16(12, 7, true); view.setUint32(14, comment.length, true); view.setUint32(18, 26, true)
    tiff.set(comment, 26)
    const app1 = new Uint8Array(4 + 6 + tiff.length)
    app1.set([0xff, 0xe1]); new DataView(app1.buffer).setUint16(2, app1.length - 2); app1.set(new TextEncoder().encode('Exif\0\0'), 4); app1.set(tiff, 10)
    const jpeg = new Uint8Array([0xff, 0xd8, ...app1, 0xff, 0xda, 0, 2, 0xff, 0xd9])
    await expect(classifyDroppedFile(file(jpeg))).resolves.toMatchObject({ kind: 'image', mediaType: 'image/jpeg', embeddedWorkflow: dinkster })
  })

  it('retains the actual PNG prompt independently of workflow metadata', async () => {
    for (const type of ['tEXt', 'iTXt']) {
      const text = (key: string, value: string) => chunk(type, new TextEncoder().encode(
        `${key}\0${type === 'iTXt' ? '\0\0\0\0' : ''}${value}`,
      ))
      await expect(classifyDroppedFile(file(png(
        text('workflow', '{"nodes":[]}'), text('prompt', '{"7":{"class_type":"Original","inputs":{"seed":17}}}'),
      )))).resolves.toEqual({
        kind: 'image', mediaType: 'image/png', embeddedWorkflow: { nodes: [] },
        embeddedPrompt: { '7': { class_type: 'Original', inputs: { seed: 17 } } },
      })
      await expect(classifyDroppedFile(file(png(text('prompt', '{}'))))).resolves.toEqual({
        kind: 'image', mediaType: 'image/png', embeddedPrompt: {},
      })
      await expect(classifyDroppedFile(file(png(text('prompt', '[]'))))).resolves.toMatchObject({ kind: 'rejected' })
      await expect(classifyDroppedFile(file(png(text('prompt', '{}'), text('prompt', '{}'))))).resolves.toMatchObject({ kind: 'rejected' })
    }
  })

  it('fails closed for malformed embedded workflow JSON and malformed PNG chunks', async () => {
    await expect(classifyDroppedFile(file(png(chunk('tEXt', new TextEncoder().encode('workflow\0{')))))).resolves.toMatchObject({ kind: 'rejected', code: 'fileDrop.invalidPngMetadata' })
    await expect(classifyDroppedFile(file(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0])))).resolves.toMatchObject({ kind: 'rejected', code: 'fileDrop.invalidPngMetadata' })
  })

  it('validates the complete PNG before publishing workflow metadata', async () => {
    const text = chunk('tEXt', new TextEncoder().encode('workflow\0{"nodes":[]}'))
    const badCrc = png(text); badCrc[badCrc.length - 1] = badCrc[badCrc.length - 1]! ^ 1
    await expect(classifyDroppedFile(file(badCrc))).resolves.toMatchObject({ kind: 'rejected', code: 'fileDrop.invalidPngMetadata' })
    await expect(classifyDroppedFile(file(png(text, text)))).resolves.toMatchObject({ kind: 'rejected', code: 'fileDrop.invalidPngMetadata' })
    const trailing = new Uint8Array([...png(text), 0])
    await expect(classifyDroppedFile(file(trailing))).resolves.toMatchObject({ kind: 'rejected', code: 'fileDrop.invalidPngMetadata' })
  })

  it('reads only a bounded latent header and retains workflow and display hints', async () => {
    const workflow = { format: 'dinkster-workflow', formatVersion: 1 }
    const bytes = latent({
      workflow: JSON.stringify(workflow),
      prompt: '{"ignored":true}',
      dinkster_vae_hint: hint({ version: 1, sourceDigest: `blake3:${'a'.repeat(64)}`, sourceName: '<vae & name>', latentSpace: 'dinkster.test' }),
      unrelated: 'not retained',
    })
    const source = file(bytes, 'sample.latent')
    const slice = vi.spyOn(source, 'slice')
    await expect(classifyDroppedFile(source)).resolves.toEqual({
      kind: 'latent', metadata: { workflow, vaeHint: '<vae & name>', latentSpace: 'dinkster.test' },
    })
    expect(slice).toHaveBeenCalledTimes(2)
    expect(slice.mock.calls).toEqual([[0, 8], [8, 8 + Number(new DataView(bytes.buffer).getBigUint64(0, true))]])
  })

  it('validates large latent extents without a transport cap or reading tensor bodies', async () => {
    const bodyBytes = 8 * 1024 * 1024 * 1024 + 4
    const header = safetensors({ latent_tensor: tensor('F32', [bodyBytes / 4], 0, bodyBytes) }, {}, new Uint8Array())
    const source = file(header, 'large.latent')
    Object.defineProperty(source, 'size', { value: header.length + bodyBytes, configurable: true })
    source.arrayBuffer = async () => { throw new Error('Tensor body read forbidden') }
    await expect(classifyDroppedFile(source)).resolves.toEqual({ kind: 'latent', metadata: {} })
    Object.defineProperty(source, 'size', { value: header.length + bodyBytes - 1 })
    await expect(classifyDroppedFile(source)).resolves.toMatchObject({ kind: 'rejected', code: 'fileDrop.invalidLatent' })
  })

  it('rejects latent uint64, header extent, UTF-8, duplicate-key, tensor, and retained metadata violations', async () => {
    const tooLarge = new Uint8Array(9); new DataView(tooLarge.buffer).setBigUint64(0, BigInt(4 * 1024 * 1024 + 8), true)
    await expect(readLatentMetadata(file(tooLarge, 'bad.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.headerLimit' } })
    const beyond = new Uint8Array(9); new DataView(beyond.buffer).setBigUint64(0, 16n, true)
    await expect(readLatentMetadata(file(beyond, 'bad.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.headerBeyond' } })
    const invalidUtf8 = new Uint8Array(16); new DataView(invalidUtf8.buffer).setBigUint64(0, 8n, true); invalidUtf8.fill(0x20, 8); invalidUtf8[8] = 0xff
    await expect(readLatentMetadata(file(invalidUtf8, 'bad.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.invalidJson' } })
    const duplicateText = '{"latent_tensor":{"dtype":"F32","shape":[1],"data_offsets":[0,4]},"latent_tensor":{"dtype":"F32","shape":[1],"data_offsets":[0,4]}}   '
    const duplicateHeader = new TextEncoder().encode(duplicateText)
    const duplicate = new Uint8Array(9 + duplicateHeader.length); new DataView(duplicate.buffer).setBigUint64(0, BigInt(duplicateHeader.length), true); duplicate.set(duplicateHeader, 8)
    await expect(readLatentMetadata(file(duplicate, 'bad.latent'))).resolves.toMatchObject({ ok: false })
    const badOffsets = latent({}, Uint8Array.from([1, 2, 3]))
    await expect(readLatentMetadata(file(badOffsets, 'bad.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.tensorTable' } })
    await expect(readLatentMetadata(file(latent({ dinkster_vae_hint: 'x'.repeat(8 * 1024 + 1) }), 'bad.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.metadataTooLarge', params: { keyword: 'dinkster_vae_hint' } } })

    const gapRaw = new TextEncoder().encode(JSON.stringify({ latent_tensor: tensor('F32', [1], 1, 5) }))
    const gapHeader = new Uint8Array(gapRaw.length + (-gapRaw.length & 7)); gapHeader.set(gapRaw); gapHeader.fill(0x20, gapRaw.length)
    const gap = new Uint8Array(13 + gapHeader.length); new DataView(gap.buffer).setBigUint64(0, BigInt(gapHeader.length), true); gap.set(gapHeader, 8)
    await expect(readLatentMetadata(file(gap, 'bad.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.tensorTable' } })
    const padded = latent(); const originalLength = Number(new DataView(padded.buffer).getBigUint64(0, true)); padded[8 + originalLength - 1] = 0x09
    await expect(readLatentMetadata(file(padded, 'bad.latent'))).resolves.toMatchObject({ ok: false })
  })

  it('accepts exact native single/multi and ComfyUI flat profiles', async () => {
    const singleSchema = JSON.stringify({
      format: 'LATENT', version: 1, structure: 'single',
      streams: [{ tensor: 'dinkster_samples', dtype: 'F16', shape: [1, 2] }],
    })
    await expect(readLatentMetadata(file(safetensors({ dinkster_samples: tensor('F16', [1, 2], 0, 4) }, {
      dinkster_latent_schema: singleSchema,
    }), 'single.latent'))).resolves.toMatchObject({ ok: true })

    const multiSchema = JSON.stringify({
      format: 'LATENT', version: 1, structure: 'multi', streams: [
        { order: 0, role: 'video', tensor: 'dinkster_stream_0000', dtype: 'F16', shape: [1] },
        { order: 1, role: 'audio', tensor: 'dinkster_stream_0001', dtype: 'F16', shape: [1] },
      ],
    })
    await expect(readLatentMetadata(file(safetensors({
      dinkster_stream_0000: tensor('F16', [1], 0, 2),
      dinkster_stream_0001: tensor('F16', [1], 2, 4),
    }, { dinkster_latent_schema: multiSchema }), 'multi.latent'))).resolves.toMatchObject({ ok: true })

    await expect(readLatentMetadata(file(latent({ format: 'anything', prompt: '{}' }), 'legacy.latent'))).resolves.toMatchObject({ ok: true })
    await expect(readLatentMetadata(file(safetensors({
      latent_tensor: tensor('F32', [1], 0, 4),
      latent_format_version_0: tensor('F32', [0], 4, 4),
    }, { format: 'irrelevant' }), 'current.latent'))).resolves.toMatchObject({ ok: true })
  })

  it('rejects indexed-only, model, malformed markers, extra tensors, malformed native, and unaligned profiles', async () => {
    await expect(readLatentMetadata(file(safetensors({
      latent_tensor_0: tensor('F16', [1], 0, 2), latent_tensor_1: tensor('F16', [1], 2, 4),
    }), 'indexed.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.profile' } })
    await expect(readLatentMetadata(file(safetensors({ model_weight: tensor('F32', [1], 0, 4) }), 'model.safetensors')))
      .resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.profile' } })
    await expect(readLatentMetadata(file(safetensors({
      latent_tensor: tensor('F16', [1], 0, 2), extra: tensor('F16', [1], 2, 4),
    }), 'extra-flat.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.profile' } })
    for (const marker of [
      tensor('F16', [0], 4, 4),
      tensor('F32', [1], 4, 8),
      tensor('F32', [0], 0, 0),
    ]) {
      const body = marker.shape[0] === 1 ? new Uint8Array(8) : new Uint8Array(4)
      await expect(readLatentMetadata(file(safetensors({
        latent_tensor: tensor('F32', [1], 0, 4), latent_format_version_0: marker,
      }, {}, body), 'bad-marker.latent'))).resolves.toMatchObject({ ok: false })
    }
    await expect(readLatentMetadata(file(safetensors({
      latent_tensor: tensor('F32', [1], 0, 4),
      extra: tensor('F16', [1], 4, 6),
      latent_format_version_0: tensor('F32', [0], 6, 6),
    }, {}, new Uint8Array(6)), 'marker-extra.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.profile' } })

    const schema = (version: number, extra = false) => JSON.stringify({
      format: 'LATENT', version, structure: 'single',
      streams: [{ tensor: 'dinkster_samples', dtype: 'F32', shape: [1] }], ...(extra ? { extra: true } : {}),
    })
    for (const dinkster_latent_schema of [schema(2), schema(1, true), '{']) {
      await expect(readLatentMetadata(file(safetensors({ dinkster_samples: tensor('F32', [1], 0, 4) }, {
        dinkster_latent_schema,
      }), 'native.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.profile' } })
    }
    await expect(readLatentMetadata(file(safetensors({
      dinkster_samples: tensor('F32', [1], 0, 4), extra: tensor('F32', [1], 4, 8),
    }, { dinkster_latent_schema: schema(1) }, new Uint8Array(8)), 'extra.latent')))
      .resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.profile' } })
    const controlledRole = JSON.stringify({
      format: 'LATENT', version: 1, structure: 'multi',
      streams: [{ order: 0, role: 'video\nunsafe', tensor: 'dinkster_stream_0000', dtype: 'F32', shape: [1] }],
    })
    await expect(readLatentMetadata(file(safetensors({ dinkster_stream_0000: tensor('F32', [1], 0, 4) }, {
      dinkster_latent_schema: controlledRole,
    }), 'controlled-role.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.profile' } })

    const aligned = latent(); const length = Number(new DataView(aligned.buffer).getBigUint64(0, true))
    const unaligned = new Uint8Array(aligned.length - 1); unaligned.set(aligned.subarray(0, 8 + length - 1)); unaligned.set(aligned.subarray(8 + length), 8 + length - 1)
    new DataView(unaligned.buffer).setBigUint64(0, BigInt(length - 1), true)
    await expect(readLatentMetadata(file(unaligned, 'unaligned.latent'))).resolves.toMatchObject({ ok: false, failure: { key: 'fileDrop.latent.headerLimit' } })
  })

  it('requires integer JSON tokens for tensor dimensions and offsets without restricting metadata JSON numbers', async () => {
    for (const descriptor of [
      '"shape":[1e0],"data_offsets":[0,4]',
      '"shape":[1.0],"data_offsets":[0,4]',
      '"shape":[1],"data_offsets":[0e0,4]',
      '"shape":[1],"data_offsets":[0.0,4]',
      '"shape":[true],"data_offsets":[0,4]',
    ]) {
      const bytes = rawSafetensors(`{"__metadata__":{"workflow":"{\\"value\\":1e0}"},"latent_tensor":{"dtype":"F32",${descriptor}}}`)
      await expect(classifyDroppedFile(file(bytes, 'numeric.latent'))).resolves.toMatchObject({
        kind: 'rejected', code: 'fileDrop.invalidLatent',
      })
    }
    await expect(readLatentMetadata(file(latent({ workflow: '{"value":1e0}' }), 'workflow-number.latent')))
      .resolves.toEqual({ ok: true, metadata: { workflow: { value: 1 } } })
  })

  it('omits malformed or path-bearing VAE hints without rejecting the latent', async () => {
    const digest = `blake3:${'b'.repeat(64)}`
    await expect(readLatentMetadata(file(latent({
      dinkster_vae_hint: hint({ version: 1, sourceDigest: digest, sourceName: '../private/model.safetensors', latentSpace: 'dinkster.test' }),
    }), 'safe.latent'))).resolves.toEqual({ ok: true, metadata: {} })
    await expect(readLatentMetadata(file(latent({
      dinkster_vae_hint: hint({ version: 2, sourceDigest: digest, sourceName: 'model.safetensors' }),
    }), 'safe.latent'))).resolves.toEqual({ ok: true, metadata: {} })
    for (const unsafe of [
      { sourceName: 'line\nbreak' }, { sourceLogicalId: 'data:text/plain,bad' },
      { sourceName: 'ssh:host' }, { latentSpace: '../private' },
      { latentSpace: 'https://example.test/model' }, { latentSpace: 'not a registered id' },
    ]) {
      await expect(readLatentMetadata(file(latent({
        dinkster_vae_hint: hint({ version: 1, sourceDigest: digest, ...unsafe }),
      }), 'safe.latent'))).resolves.toEqual({ ok: true, metadata: {} })
    }
    await expect(readLatentMetadata(file(latent({
      dinkster_vae_hint: JSON.stringify({ version: 1, sourceDigest: digest, sourceName: 'ordered-wrongly' }),
    }), 'safe.latent'))).resolves.toEqual({ ok: true, metadata: {} })
  })
})

describe('file-drop lifecycle gates', () => {
  const source = <T>() => {
    const listeners = new Set<(value: T) => void>()
    return {
      signal: { subscribe: (listener: (value: T) => void) => { listeners.add(listener); return () => listeners.delete(listener) } },
      emit: (value: T) => { for (const listener of [...listeners]) listener(value) },
    }
  }

  it.each(['deletion', 'navigation', 'instance deletion', 'sibling navigation'] as const)('aborts immediately and idempotently on graph %s', (loss) => {
    const documents = source<WorkflowDocument>()
    const stacks = source<readonly string[]>()
    const paths = source<readonly string[]>()
    const concrete = loss === 'instance deletion' || loss === 'sibling navigation'
    const abort = new AbortController()
    const retired = vi.fn()
    const stop = watchFileDropGraphOwner({
      graphId: 'g0', document: documents.signal, graphStack: stacks.signal,
      instancePath: concrete ? ['left'] : undefined, instancePathSignal: paths.signal,
      cancel: () => abort.abort(), onRetired: retired,
    })
    expect(abort.signal.aborted).toBe(false)
    if (loss === 'deletion') documents.emit({ graphs: {} } as unknown as WorkflowDocument)
    else if (loss === 'navigation') stacks.emit(['g0', 'g1'])
    else if (loss === 'instance deletion') documents.emit({ root: 'root', graphs: {
      root: { id: 'root', nodes: { right: { id: 'right', type: '#g0', values: {} } } },
      g0: { id: 'g0', nodes: {} },
    } } as unknown as WorkflowDocument)
    else paths.emit(['right'])
    expect(abort.signal.aborted).toBe(true)
    const retirement = loss === 'deletion' || loss === 'instance deletion' ? 1 : 0
    expect(retired).toHaveBeenCalledTimes(retirement)
    documents.emit({ graphs: {} } as unknown as WorkflowDocument)
    stacks.emit(['g0', 'g2'])
    paths.emit(['left'])
    expect(retired).toHaveBeenCalledTimes(retirement)
    stop(); stop()
  })

  it('keeps a frame drop alive while its enclosing occurrence survives', () => {
    const documents = source<WorkflowDocument>()
    const stacks = source<readonly string[]>()
    const paths = source<readonly string[]>()
    const abort = new AbortController()
    const stop = watchFileDropGraphOwner({
      graphId: 'frame', navigationGraphId: 'outer',
      instancePath: ['left'], instancePathSignal: paths.signal,
      document: documents.signal, graphStack: stacks.signal,
      cancel: () => abort.abort(), onRetired: () => {},
    })
    const document = { root: 'root', graphs: {
      root: { id: 'root', nodes: { left: { id: 'left', type: '#outer', values: {} } } },
      outer: { id: 'outer', nodes: {} }, frame: { id: 'frame', nodes: {} },
    } } as unknown as WorkflowDocument
    documents.emit(document)
    stacks.emit(['root', 'outer'])
    expect(abort.signal.aborted).toBe(false)
    documents.emit({ ...document, graphs: { ...document.graphs,
      root: { ...document.graphs.root!, nodes: {} },
    } })
    expect(abort.signal.aborted).toBe(true)
    stop()
  })
})

describe('dropped file loader', () => {
  const schema = {
    type: 'dinkster.load_image', displayName: 'Load Image', category: 'image', source: { kind: 'dinkster' }, isOutputNode: false,
    body: [{ kind: 'input', id: 'image', type: { kind: 'asset', element: { kind: 'concrete', name: 'comfy.IMAGE' } }, required: true, widget: { widgetType: 'ASSET', options: { accept: ['image/*'] } } }],
  } as unknown as NodeSchema

  it.each(['image/jpeg', 'video/webm'])('chooses a catalog loader whose ASSET input exactly accepts %s', (mediaType) => {
    const pngOnly = {
      ...schema,
      body: [{ ...schema.body[0]!, widget: { widgetType: 'ASSET', options: { accept: ['image/png'] } } }],
    } as NodeSchema
    const synthetic = {
      ...schema,
      type: 'pack.synthetic_media_loader',
      body: [{ ...schema.body[0]!, id: 'source', widget: { widgetType: 'ASSET', options: { accept: [mediaType] } } }],
    } as NodeSchema
    expect(dropLoader([pngOnly, synthetic], mediaType, 'drop')).toMatchObject({ schema: { type: 'pack.synthetic_media_loader' }, input: { id: 'source' } })
  })

  it('chooses Load Video for an MP4 even when Load Audio also accepts video', () => {
    const audio = {
      ...schema, type: 'dinkster.audio.load_audio', displayName: 'Load Audio',
      body: [{ ...schema.body[0]!, id: 'audio', widget: { widgetType: 'ASSET', kind: 'media/audio', options: { accept: ['audio/*', 'video/*'] } } }],
    } as NodeSchema
    const video = {
      ...schema, type: 'dinkster.video.load_video_preview', displayName: 'Load Video',
      body: [{ ...schema.body[0]!, id: 'file', widget: { widgetType: 'ASSET', kind: 'media/video', options: { accept: ['video/*'] } } }],
    } as NodeSchema
    const hidden = { ...video, type: 'pack.hidden_loader', searchVisibility: 'hidden' as const }
    expect(dropLoader([audio, hidden, video], 'video/mp4', 'clip.mp4')).toMatchObject({ schema: { type: video.type }, input: { id: 'file' } })
    expect(dropLoader([hidden], 'video/mp4', 'clip.mp4')).toBeUndefined()
  })
})
