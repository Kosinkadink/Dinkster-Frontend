import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asPromptId } from '@dinkster/core'
import { AppState } from '../src/app-state.js'

let app: AppState
beforeEach(() => {
  vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
  app = new AppState()
})
afterEach(() => {
  app.dispose()
  vi.unstubAllGlobals()
})

describe('core extension door dogfooding', () => {

  it('publishes the built-in commands and executes shell actions from the registry', () => {
    expect(app.keybindings.combo('search.open')).toBe('ctrl+k')
    expect(app.keybindings.combo('workflow.queue')).toBe('ctrl+enter')
    expect(app.searchOpen.get()).toBe(false)
    app.commands.get('search.open')!.run()
    expect(app.searchOpen.get()).toBe(true)
    app.settingsOpenRequest.set({ category: 'canvas', id: 'old' })
    app.commands.get('settings.open')!.run()
    expect(app.settingsOpenRequest.get()).toBeUndefined()
    expect(app.modalPanel.get()).toBe('settings')
    app.commands.get('layout.customize')!.run()
    expect(app.layoutMenuRequests.get()).toBe(1)
  })

  it('cancels window work through a bindable command even without an active workflow', async () => {
    const backend = app.backends.get()[0]!
    const ref = { connection: backend.id, prompt: asPromptId('background-run') }
    const command = app.commands.get('workflow.cancel')!
    expect(command.enabled?.()).toBe(false)
    app.store.apply({ kind: 'started', execution: ref, timestamp: 1 })
    expect(command.enabled?.()).toBe(true)
    vi.spyOn(backend.connection, 'cancel').mockImplementation(async () => {
      app.store.apply({ kind: 'cancelled', execution: ref, timestamp: 2 })
      return 'cancelled'
    })
    app.keybindings.register({ command: 'workflow.cancel', combo: 'Ctrl+Escape' })
    expect(app.keybindings.combo('workflow.cancel')).toBe('ctrl+escape')
    command.run()
    await vi.waitFor(() => expect(app.store.get(ref)?.status).toBe('cancelled'))
    expect(command.enabled?.()).toBe(false)
    expect(app.toastNotifications.get().at(-1)?.message).toBe('Cancelled')
  })

  it('preserves live command properties through the public command door', () => {
    let label = 'First label'
    const unregister = app.frontendDoors.command('test.live-label', {
      get label() {
        return label
      },
      run: () => {},
    })

    expect(app.commands.get('test.live-label')?.label).toBe('First label')
    label = 'Second label'
    expect(app.commands.get('test.live-label')?.label).toBe('Second label')
    unregister()
    expect(app.commands.get('test.live-label')).toBeUndefined()
  })

  it('publishes distinct non-interactive mode badges through the decoration registry', () => {
    const mode = app.nodeDecorations.get().find((decoration) => decoration.id === 'core.node.mode')!
    const node = { documentId: 'doc', graphId: 'g0', id: 'n0', type: 'X', title: 'Example' }
    expect(mode.decorate({ ...node, mode: 'active' })).toBeUndefined()
    expect(mode.decorate({ ...node, mode: 'muted' })?.badges).toEqual([
      expect.objectContaining({ id: 'core.mode.muted', glyph: 'Muted', placement: 'above', icon: 'volume-x', interactive: false }),
    ])
    expect(mode.decorate({ ...node, mode: 'bypassed' })?.badges).toEqual([
      expect.objectContaining({ id: 'core.mode.bypassed', glyph: 'Bypassed', placement: 'above', icon: 'forward', interactive: false }),
    ])
  })
})
