import { describe, expect, it, vi } from 'vitest'
import {
  loadDocument,
  syntheticWorkflow,
  type SchemaResolver,
} from '@dinkster/core'
import {
  SettingsRegistry,
  CommandRegistry,
  KeybindingRegistry,
} from '../src/settings.js'
import { registerAppSettings } from '../src/app-settings.js'
import { peekRecoveryStorage } from '../src/workflow-recovery-storage.js'
import { WorkflowSummaryClient } from '../src/workflow-summary-worker.js'

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>()
  get length(): number {
    return this.map.size
  }
  clear(): void {
    this.map.clear()
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
}

describe('SettingsRegistry in-window sibling sync', () => {
  it('propagates global setting updates across sibling registries sharing one Storage without synthetic StorageEvents', () => {
    const storage = new MemoryStorage()
    const shellSettings = new SettingsRegistry(storage)
    const editorSettings = new SettingsRegistry(
      storage,
      'dinkster.p.demo.settings',
    )
    registerAppSettings(shellSettings)
    registerAppSettings(editorSettings)

    let editorNotified = 0
    editorSettings.changed.subscribe(() => {
      editorNotified += 1
    })

    shellSettings.set('canvas.grid.visible', false)
    expect(editorNotified).toBe(1)
    expect(editorSettings.get<boolean>('canvas.grid.visible')).toBe(false)
  })

  it('allows multiple KeybindingRegistry mounts on the shared ShellSession settings registry', () => {
    const shellSettings = new SettingsRegistry(new MemoryStorage())
    registerAppSettings(shellSettings)
    const first = new KeybindingRegistry(shellSettings, new CommandRegistry())
    const second = new KeybindingRegistry(shellSettings, new CommandRegistry())
    expect(first).toBeDefined()
    expect(second).toBeDefined()
  })
})

describe('peekRecoveryStorage', () => {
  it('reads legacy localStorage recovery keys without spawning a SharedWorker', async () => {
    const prevStorage = globalThis.localStorage
    const prevWorker = (globalThis as { SharedWorker?: unknown }).SharedWorker
    const storage = new MemoryStorage()
    const scope = 'dinkster.p.alpha.openTabs'
    storage.setItem(scope, JSON.stringify({ version: 1, tabs: [] }))
    const workerSpy = vi.fn()
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
    })
    ;(globalThis as { SharedWorker?: unknown }).SharedWorker = workerSpy
    try {
      const snapshot = await peekRecoveryStorage(scope)
      expect(snapshot?.getItem(scope)).toBe(
        JSON.stringify({ version: 1, tabs: [] }),
      )
      expect(workerSpy).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: prevStorage,
        configurable: true,
      })
      ;(globalThis as { SharedWorker?: unknown }).SharedWorker = prevWorker
    }
  })
})

describe('WorkflowSummaryClient', () => {
  it('computes and digest-caches workflow minimap geometry', async () => {
    const client = new WorkflowSummaryClient()
    const doc = loadDocument(
      syntheticWorkflow({ chains: 1, chainLength: 2 }),
    ).document!
    const resolver: SchemaResolver = Object.assign((_t: string) => undefined, {
      forEditorRole: (_role: string) => undefined,
    })

    const first = await client.summarizeMinimap(doc, resolver, {
      digest: 'sha256:abc',
    })
    const second = await client.summarizeMinimap(doc, resolver, {
      digest: 'sha256:abc',
    })
    expect(first).toBe(second)
    expect(client.cachedMinimap(doc, resolver, 'sha256:abc')).toBe(first)
    expect(Array.isArray(first.nodes)).toBe(true)
    client.dispose()
  })
})
