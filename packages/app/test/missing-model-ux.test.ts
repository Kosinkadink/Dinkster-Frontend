import { describe, expect, it } from 'vitest'
import { unresolvedAssetImportDiagnostic } from '../src/CanvasHost.js'
import { mediaAcceptsFile } from '../src/WidgetEditor.js'

describe('unresolved imported ASSET diagnostics', () => {
  it('matches exact and wildcard media accepts without trusting an empty type', () => {
    expect(mediaAcceptsFile(['image/*'], 'image/png')).toBe(true)
    expect(mediaAcceptsFile(['image/png'], 'image/png')).toBe(true)
    expect(mediaAcceptsFile(['image/*'], 'audio/wav')).toBe(false)
    expect(mediaAcceptsFile(['video/*'], 'video/webm')).toBe(true)
    expect(mediaAcceptsFile(['video/*'], 'image/webp')).toBe(false)
    expect(mediaAcceptsFile(['*/*'], 'video/webm')).toBe(true)
    expect(mediaAcceptsFile(['image/*'], '')).toBe(false)
    expect(mediaAcceptsFile(['.latent'], '', 'example.LATENT')).toBe(true)
    expect(mediaAcceptsFile(['.latent'], 'application/x-comfy-latent', 'example.latent')).toBe(true)
    expect(mediaAcceptsFile(['.latent'], 'application/x-comfy-latent', 'example.latent.bak')).toBe(false)
    expect(mediaAcceptsFile(['image/*', '.latent'], 'audio/wav', 'example.wav')).toBe(false)
  })

  it('uses a distinct anchored warning with the original path, basename, and expected kind', () => {
    const diagnostic = unresolvedAssetImportDiagnostic({
      graphId: 'g0',
      nodeId: 'loader',
      inputId: 'ckpt_name',
      valueKey: 'ckpt_name',
      requested: 'models\\checkpoints/missing-model.safetensors',
      expectedKind: 'model/checkpoint',
    })

    expect(diagnostic.severity).toBe('warning')
    expect(diagnostic.code).toBe('widget.ASSET.unresolvedImport')
    expect(diagnostic.code).not.toBe('widget.ASSET.badValue')
    expect(diagnostic.message).toBe('missing-model.safetensors could not be found. Click to choose a file.')
    expect(diagnostic.data).toMatchObject({
      requested: 'models\\checkpoints/missing-model.safetensors',
      expectedKind: 'model/checkpoint',
    })
    expect(diagnostic.refs).toEqual([{
      graphId: 'g0', nodeId: 'loader', portId: 'ckpt_name', valueKey: 'ckpt_name', direction: 'input',
    }])
  })

})
