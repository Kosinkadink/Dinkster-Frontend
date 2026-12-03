// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { createSignal, onCleanup } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  asPromptId,
  coreMenuContributions,
  createMenuRegistry,
  registerCatalog,
  setLocale,
  type NodeSchema,
  type ResolvedMenuGroup,
  type WorkflowDocument,
} from '@dinkster/core'
import {
  DinksterAppMenu,
  dispatchAppCommandKey,
} from '../src/App.js'
import { ActivityBarButton, DockZoneHost, FloatingPanelHost, IconBar, ShellResizeHandle } from '../src/ShellChrome.js'
import { CanvasCornerControls, CanvasViewControls, type CanvasCornerMenu } from '../src/CanvasChrome.js'
import { ContextMenu } from '../src/ContextMenu.js'
import { APP_EDITOR_KIND, GRAPH_EDITOR_KIND } from '../src/editors.js'
import { AppState, workflowExportFilename } from '../src/app-state.js'
import type { PanelDescriptor } from '../src/panels.js'
import { CommandRegistry, KeybindingRegistry, SettingsRegistry } from '../src/settings.js'
import { canvasMenuContext, resolveNodeMenuGroups } from '../src/menu-target.js'
import { attachDomTooltips, DOM_TOOLTIP_SESSION_GRACE_MS, TooltipController } from '../src/tooltips.js'
import { prepareWorkflowApp } from './fixtures/workflow-app.js'

beforeEach(() => {
  // Immediate-dismiss checks exercise the reduced-motion path.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)', addEventListener() {}, removeEventListener() {},
  }))
})

afterEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  setLocale('en')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const click = (element: Element): void => {
  element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

const openSubmenu = (root: Element, id: string): void => {
  root.querySelector(`[data-item-id="${id}"]`)!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
}

function menuFixture(saveDisabled = false) {
  const commands = new CommandRegistry()
  const settings = new SettingsRegistry(undefined)
  const keybindings = new KeybindingRegistry(settings)
  const save = vi.fn()
  const register = (id: string, label: string, combo: string, run = vi.fn(), enabled?: () => boolean) => {
    commands.register({ id, label, run, ...(enabled ? { enabled } : {}) })
    keybindings.register({ command: id, combo })
  }
  register('workflow.open', 'Open workflow library', 'Ctrl+O')
  commands.register({ id: 'workflow.importFile', label: 'Import workflow from file', run: vi.fn() })
  register('workflow.save', 'Save workflow', 'Ctrl+S', save, () => !saveDisabled)
  commands.register({ id: 'workflow.export', label: 'Export workflow', run: vi.fn() })
  register('edit.undo', 'Undo', 'Ctrl+Z')
  register('edit.redo', 'Redo', 'Ctrl+Shift+Z')
  register('edit.selectAll', 'Select all', 'Ctrl+A')
  register('view.zoomIn', 'Zoom in', 'Alt+=')
  register('view.zoomOut', 'Zoom out', 'Alt+-')
  register('view.fitSelection', 'Fit view to selection', '.')
  commands.register({ id: 'layout.customize', label: 'Customize layout', run: vi.fn() })
  register('settings.open', 'Open settings', 'Ctrl+,')
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => (
    <DinksterAppMenu commands={commands} keybindings={keybindings} />
  ), root)
  return { root, save, keybindings, dispose }
}

it('dismisses menus immediately while retaining inert exit paint, and cancels that paint on reopen or reduced motion', async () => {
  vi.useFakeTimers()
  let reduced = false
  const changes = new EventTarget()
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return reduced },
    addEventListener: changes.addEventListener.bind(changes),
    removeEventListener: changes.removeEventListener.bind(changes),
  }))
  const view = menuFixture()
  try {
    const trigger = view.root.querySelector<HTMLButtonElement>('[data-testid="dinkster-menu-button"]')!
    click(trigger)
    await Promise.resolve()
    const menu = view.root.querySelector<HTMLElement>('[role="menu"]')!
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await Promise.resolve()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
    expect(menu.hasAttribute('inert')).toBe(true)
    expect(menu.getAttribute('aria-hidden')).toBe('true')
    expect(view.root.contains(menu)).toBe(true)
    click(trigger)
    await Promise.resolve()
    vi.advanceTimersByTime(80)
    const reopened = view.root.querySelector<HTMLElement>('[role="menu"]')!
    expect(reopened.hasAttribute('inert')).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    reopened.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    vi.advanceTimersByTime(80)
    expect(view.root.querySelector('[role="menu"]')).toBeNull()
    click(trigger)
    await Promise.resolve()
    view.root.querySelector<HTMLElement>('[role="menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    reduced = true
    changes.dispatchEvent(new Event('change'))
    expect(view.root.querySelector('[role="menu"]')).toBeNull()
  } finally {
    view.dispose()
  }
})

function canvasViewControlsFixture(appViewEnabled = true, lens = { id: 'standard', label: 'Standard' }) {
  const root = document.createElement('div')
  document.body.append(root)
  const [activeView, setActiveView] = createSignal<string>(GRAPH_EDITOR_KIND)
  const [viewMenuOpen, setViewMenuOpen] = createSignal(false)
  const [lensMenuOpen, setLensMenuOpen] = createSignal(false)
  const [disabled, setDisabled] = createSignal(false)
  const selectView = vi.fn((kind: string) => {
    setActiveView(kind)
    setViewMenuOpen(false)
  })
  const selectLens = vi.fn()
  const setAllNetsDisplay = vi.fn((_mode: 'noodle' | 'tags' | 'guide') => ({
    ok: true as const, doc: {} as WorkflowDocument, forward: [], inverse: [], diagnostics: [],
  }))
  const dispose = render(() => (
    <CanvasViewControls
      drilled={false}
      disabled={disabled()}
      activeView={activeView()}
      appViewEnabled={appViewEnabled}
      activeLens={lens}
      lenses={[
        { id: 'standard', label: 'Standard', description: 'Default graph presentation.' },
        { id: 'types', label: 'Types', description: 'Show type details.' },
        { id: 'data', label: 'Data', description: 'Show recorded execution data.' },
      ]}
      viewMenuOpen={viewMenuOpen()}
      lensMenuOpen={lensMenuOpen()}
      onToggleViewMenu={() => setViewMenuOpen((open) => !open)}
      onToggleLensMenu={() => setLensMenuOpen((open) => !open)}
      onSelectView={selectView}
      onSelectLens={selectLens}
      onSetAllNetsDisplay={setAllNetsDisplay}
    />
  ), root)
  return { root, selectView, selectLens, setAllNetsDisplay, setViewMenuOpen, setLensMenuOpen, setDisabled, dispose }
}

describe('icon bar', () => {
  it('keeps the left bar hooks the editor and its tests rely on, and draws the logo only when given', () => {
    const [hidden, setHidden] = createSignal(false)
    const [logo, setLogo] = createSignal(false)
    const settings = vi.fn()
    const place = vi.fn()
    render(() => (
      <IconBar
        hidden={hidden()}
        logo={logo() ? () => <button type="button">Dinkster</button> : undefined}
        account={<span data-testid="account" />}
        onSettings={settings}
      >
        <ActivityBarButton label="Projects" accessibleName="Projects" tooltip="Projects" pressed={true} testId="place" onActivate={place} />
      </IconBar>
    ), document.body)
    const bar = document.querySelector<HTMLElement>('nav.left-sidebar')!
    expect(bar.getAttribute('aria-label')).toBe('Primary navigation')
    expect(bar.dataset['tooltipSession']).toBe('left-rail')
    expect(bar.querySelector('.sidebar-logo')).toBeNull()
    expect(bar.querySelector('.sidebar-toggle-stack > [data-testid="dock-toggle-group"] [data-testid="place"]')).not.toBeNull()
    expect(bar.querySelector('.sidebar-account > [data-testid="account"]')).not.toBeNull()
    const settingsButton = bar.querySelector<HTMLButtonElement>('[data-testid="settings-button"]')!
    expect(settingsButton.classList.contains('sidebar-settings-button')).toBe(true)
    expect(settingsButton.dataset['tooltipShortcut']).toBe('Ctrl+,')
    click(settingsButton)
    expect(settings).toHaveBeenCalledTimes(1)
    expect(place).not.toHaveBeenCalled()

    setLogo(true)
    expect(bar.firstElementChild?.matches('.sidebar-logo')).toBe(true)
    expect(bar.querySelector('.sidebar-logo')?.textContent).toBe('Dinkster')
    setHidden(true)
    expect(bar.hidden).toBe(true)
  })
})

describe('canvas view controls', () => {
  it('hides unavailable view controls and their open menu without changing the lens control', () => {
    const { root, setDisabled, setViewMenuOpen, setLensMenuOpen, dispose } = canvasViewControlsFixture()
    const lens = root.querySelector('[data-testid="lens-switcher"]')!
    setViewMenuOpen(true)
    expect(root.querySelector('.view-menu')).not.toBeNull()
    setDisabled(true)
    expect(root.querySelector('[data-testid="views-switcher"]')).toBeNull()
    expect(root.querySelector('.view-menu')).toBeNull()
    expect(root.querySelector('.canvas-chrome-divider')).toBeNull()
    expect(root.querySelector('[data-testid="lens-switcher"]')).toBe(lens)
    click(lens)
    expect(root.querySelector('.lens-menu')?.textContent).toContain('Lenses')
    setLensMenuOpen(false)
    setViewMenuOpen(false)
    setDisabled(false)
    const view = root.querySelector<HTMLButtonElement>('[data-testid="views-switcher"]')!
    expect(view.disabled).toBe(false)
    expect(root.querySelector('.canvas-chrome-divider')).not.toBeNull()
    click(view)
    expect(root.querySelector('[data-testid="net-display-all-tags"]')).not.toBeNull()
    dispose()
  })

  it('omits App View when its feature is disabled without hiding graph controls', () => {
    const { root, setViewMenuOpen, dispose } = canvasViewControlsFixture(false)
    setViewMenuOpen(true)
    expect([...root.querySelectorAll('.view-menu [role="menuitemradio"]')].map((item) => item.textContent?.trim())).toEqual(['Graph'])
    expect(root.querySelector('[data-testid="net-display-all-tags"]')).not.toBeNull()
    dispose()
  })

  it('names the active view on its icon button and lists both views', () => {
    const { root, setViewMenuOpen, dispose } = canvasViewControlsFixture()
    expect(root.querySelector('[data-testid="views-switcher"]')?.textContent).toBe('')
    expect(root.querySelector('[data-testid="views-switcher"]')?.getAttribute('aria-label')).toBe('View: Graph')
    setViewMenuOpen(true)
    const items = [...root.querySelectorAll('.view-menu [role="menuitemradio"]')]
    expect(items.map((item) => item.textContent?.trim())).toEqual(['Graph', 'App'])
    dispose()
  })

  it('shows the lens name on the lens button only while it is not Standard', () => {
    const standard = canvasViewControlsFixture()
    expect(standard.root.querySelector('[data-testid="lens-switcher"]')?.textContent).toBe('')
    expect(standard.root.querySelector('[data-testid="lens-switcher"]')?.getAttribute('aria-label')).toBe('Lens: Standard')
    standard.dispose()
    const types = canvasViewControlsFixture(true, { id: 'types', label: 'Types' })
    expect(types.root.querySelector('[data-testid="lens-switcher"]')?.textContent).toBe('Types')
    expect(types.root.querySelector('[data-testid="lens-switcher"]')?.getAttribute('data-lens-named')).toBe('true')
    types.dispose()
  })

  it('switches the editor kind and updates the active view name', () => {
    const { root, selectView, setViewMenuOpen, dispose } = canvasViewControlsFixture()
    setViewMenuOpen(true)
    click([...root.querySelectorAll('.view-menu [role="menuitemradio"]')][1]!)
    expect(selectView).toHaveBeenCalledWith(APP_EDITOR_KIND)
    expect(root.querySelector('[data-testid="views-switcher"]')?.getAttribute('aria-label')).toBe('View: App')
    dispose()
  })

  it('reactively translates mounted view chrome without replacing menus or registry-owned lens data', () => {
    registerCatalog('de-DE', {
      'canvas.viewControls.active.graph': '[Diagrammansicht]',
      'canvas.viewControls.heading.lenses': '[Ansichtenlinsen]',
      'canvas.viewControls.heading.namedNets': '[Benannte Netze]',
      'canvas.viewControls.heading.views': '[Editoransichten]',
      'canvas.viewControls.lens.tooltip': '[Diagrammdarstellung wahlen]',
      'canvas.viewControls.namedNets.guides.description': '[Tags mit gestrichelten Leitkurven]',
      'canvas.viewControls.namedNets.guides.label': '[Alle als Tags und Leitkurven]',
      'canvas.viewControls.namedNets.noodles.description': '[Alle Verbindungen als Kurven zeichnen]',
      'canvas.viewControls.namedNets.noodles.label': '[Alle als Kurven]',
      'canvas.viewControls.namedNets.tags.description': '[Nur Set/Get-Tags anzeigen]',
      'canvas.viewControls.namedNets.tags.label': '[Alle als Tags]',
      'canvas.viewControls.view.app': '[App-Ansicht]',
      'canvas.viewControls.view.tooltip': '[Bearbeitungsansicht wahlen]',
      'Standard': '[Nicht ubersetzen]',
    })
    const { root, setViewMenuOpen, setLensMenuOpen, dispose } = canvasViewControlsFixture()
    setViewMenuOpen(true)
    const viewMenu = root.querySelector('.view-menu')!
    const graphItem = viewMenu.querySelector<HTMLButtonElement>('[role="menuitemradio"]')!
    graphItem.focus()

    setLocale('de-DE')

    expect(root.querySelector('[data-testid="views-switcher"]')?.getAttribute('aria-label')).toContain('[Diagrammansicht]')
    expect(root.querySelector('[data-testid="views-switcher"]')?.getAttribute('data-tooltip-label')).toBeNull()
    expect(root.querySelector('.view-menu')).toBe(viewMenu)
    expect(document.activeElement).toBe(graphItem)
    expect(viewMenu.textContent).toContain('[Editoransichten]')
    expect(viewMenu.textContent).toContain('[App-Ansicht]')
    expect(viewMenu.textContent).toContain('[Benannte Netze]')
    expect(viewMenu.textContent).toContain('[Alle als Kurven][Alle Verbindungen als Kurven zeichnen]')
    expect(viewMenu.textContent).toContain('[Alle als Tags][Nur Set/Get-Tags anzeigen]')
    expect(viewMenu.textContent).toContain('[Alle als Tags und Leitkurven][Tags mit gestrichelten Leitkurven]')

    setViewMenuOpen(false)
    expect(root.querySelector('[data-testid="views-switcher"]')?.getAttribute('data-tooltip-label')).toBe('[Bearbeitungsansicht wahlen]')
    setLensMenuOpen(true)
    const lensMenu = root.querySelector('.lens-menu')!
    expect(lensMenu.textContent).toContain('[Ansichtenlinsen]')
    expect(lensMenu.textContent).toContain('StandardDefault graph presentation.')
    expect(root.querySelector('[data-testid="lens-switcher"]')?.getAttribute('data-tooltip-label')).toBeNull()
    setLensMenuOpen(false)
    expect(root.querySelector('[data-testid="lens-switcher"]')?.getAttribute('data-tooltip-label')).toBe('[Diagrammdarstellung wahlen]')
    dispose()
  })
})

describe('canvas corner controls', () => {
  it('steps the zoom with minus and plus or the Zoom in and Zoom out rows, leaving the menu open; types a percentage over the number; Reset closes it', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const [menu, setMenu] = createSignal<CanvasCornerMenu | undefined>('zoom')
    const [zoom, setZoom] = createSignal(0.374)
    const zoomTo = vi.fn()
    const zoomBy = vi.fn((factor: number) => setZoom((value) => value * factor))
    const dispose = render(() => (
      <CanvasCornerControls
        size="small"
        minimapVisible
        settings={{}}
        zoom={zoom()}
        menu={menu()}
        shortcuts={{ zoomIn: 'alt+=', zoomOut: 'alt+-' }}
        onToggleMinimap={() => {}}
        onToggleSetting={() => {}}
        onOpenMenu={setMenu}
        onCloseMenu={() => setMenu(undefined)}
        onFit={() => {}}
        onZoomBy={zoomBy}
        onZoomTo={zoomTo}
      />
    ), root)
    const row = () => root.querySelector('[data-testid="canvas-zoom-row"]')!
    const zoomOut = row().querySelector<HTMLButtonElement>('[aria-label="Zoom out"]')!
    expect(zoomOut.dataset['tooltipShortcut']).toBe('alt+-')
    click(zoomOut)
    click(row().querySelector('[aria-label="Zoom out"]')!)
    expect(zoomBy).toHaveBeenCalledTimes(2)
    expect(zoomBy).toHaveBeenLastCalledWith(1 / 1.2)
    expect(menu()).toBe('zoom')
    expect(row().querySelector('.dinkster-canvas-closed-row-value')?.textContent).toBe('26%')
    const zoomInRow = root.querySelector('[data-testid="canvas-zoom-in"]')!
    expect([...zoomInRow.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual(['Alt+='])
    click(zoomInRow)
    expect(zoomBy).toHaveBeenLastCalledWith(1.2)
    expect(menu()).toBe('zoom')
    expect(row().querySelector('.dinkster-canvas-closed-row-value')?.textContent).toBe('31%')
    expect(row().querySelector('.dinkster-canvas-closed-row-open')?.getAttribute('aria-label')).toBe('Zoom: 31%')
    zoomInRow.dispatchEvent(new KeyboardEvent('keydown', { key: '6', bubbles: true }))
    expect(root.querySelector<HTMLInputElement>('[data-testid="canvas-zoom-input"]')!.value).toBe('6')
    setMenu(undefined)
    setMenu('zoom')
    expect(root.querySelector('[data-testid="canvas-zoom-input"]')).toBeNull()

    click(row().querySelector('.dinkster-canvas-closed-row-open')!)
    const field = root.querySelector<HTMLInputElement>('[data-testid="canvas-zoom-input"]')!
    expect(field.value).toBe('31')
    field.value = '150'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(zoomTo).toHaveBeenCalledWith(1.5)
    expect(menu()).toBeUndefined()

    setMenu('zoom')
    expect(root.querySelector('[data-testid="canvas-zoom-input"]')).toBeNull()
    row().querySelector('.dinkster-canvas-closed-row-open')!.dispatchEvent(new KeyboardEvent('keydown', { key: '8', bubbles: true }))
    expect(root.querySelector<HTMLInputElement>('[data-testid="canvas-zoom-input"]')!.value).toBe('8')
    setMenu(undefined)
    setMenu('zoom')
    click(root.querySelector('[data-testid="canvas-zoom-reset"]')!)
    expect(zoomTo).toHaveBeenLastCalledWith(1)
    expect(menu()).toBeUndefined()
    dispose()
    root.remove()
  })
})

describe('Dinkster app menu', () => {
  it('updates registered command and setting labels from the active locale catalog', () => {
    registerCatalog('de-DE', {
      'command.workflow.open': '[Arbeitsablaufbibliothek offnen]',
      'settings.canvas.grid.visible': '[Punktraster anzeigen]',
      'settings.canvas.scrollBehavior.option.pan': '[Verschieben]',
    })
    const app = prepareWorkflowApp(new AppState())
    expect(app.commands.get('workflow.open')?.label).toBe('Open workflow library')
    expect(app.settings.list().find((setting) => setting.id === 'canvas.grid.visible')?.name).toBe('Show dot grid')

    setLocale('de-DE')

    expect(app.commands.get('workflow.open')?.label).toBe('[Arbeitsablaufbibliothek offnen]')
    expect(app.settings.list().find((setting) => setting.id === 'canvas.grid.visible')?.name).toBe('[Punktraster anzeigen]')
    expect(app.settings.list().find((setting) => setting.id === 'canvas.scrollBehavior')?.options?.[1]?.label).toBe('[Verschieben]')
    app.dispose()
  })

  it('shows current shortcut bindings as keys, including overrides, and omits unbound shortcuts', () => {
    const { root, keybindings, dispose } = menuFixture()
    keybindings.set('edit.undo', 'Meta+U')
    keybindings.set('view.fitSelection', null)
    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)

    openSubmenu(root, 'appMenu.file')
    expect([...root.querySelectorAll('[data-item-id="workflow.open"] kbd')].map((key) => key.textContent)).toEqual(['Ctrl+O'])
    openSubmenu(root, 'appMenu.edit')
    expect([...root.querySelectorAll('[data-item-id="edit.undo"] kbd')].map((key) => key.textContent)).toEqual(['Cmd+U'])
    openSubmenu(root, 'appMenu.view')
    expect(root.querySelector('[data-item-id="view.fitSelection"] kbd')).toBeNull()
    dispose()
  })

  it('dispatches Save from the File submenu through Arrow and Enter keyboard navigation', async () => {
    const { root, save, dispose } = menuFixture()
    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const menu = root.querySelector('[data-testid="context-menu"]')!
    expect([...menu.querySelectorAll('.menu-label')].map((label) => label.textContent)).toEqual(['File', 'Edit', 'View', 'Open settings'])
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    expect(save).toHaveBeenCalledOnce()
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(document.activeElement).toBe(root.querySelector('[data-testid="dinkster-menu-button"]'))
    dispose()
  })

  it('closes with Escape from keyboard navigation', async () => {
    const { root, dispose } = menuFixture()
    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    root.querySelector('[data-testid="context-menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(document.activeElement).toBe(root.querySelector('[data-testid="dinkster-menu-button"]'))
    dispose()
  })

  it('hides menu-button help while open and restores hover and focus help after closing', async () => {
    const { root, dispose } = menuFixture()
    const button = root.querySelector('[data-testid="dinkster-menu-button"]') as HTMLButtonElement
    const controller = new TooltipController(() => 0)
    controller.register({ id: 'dom', resolve: (target) => ({ lines: [(target as { label: string }).label] }) })
    const detach = attachDomTooltips(root, controller)
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    for (const opening of ['pointer', 'keyboard']) {
      button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      button.focus()
      await settle()
      expect(controller.visible?.lines).toEqual(['Dinkster'])
      if (opening === 'pointer') {
        button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
        click(button)
      } else button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      await settle()
      expect(root.querySelector('[data-testid="context-menu"]')).not.toBeNull()
      expect(controller.visible).toBeUndefined()

      button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }))
      button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body }))
      await settle()
      expect(controller.visible).toBeUndefined()
      button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }))
      root.querySelector('[data-testid="context-menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await settle()
      expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()
      expect(document.activeElement).toBe(button)
      expect(controller.visible).toBeUndefined()
      button.blur()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      button.focus()
      await settle()
      expect(controller.visible?.lines).toEqual(['Dinkster'])

      button.blur()
      button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      expect(controller.visible).toBeUndefined()
      button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body }))
      await settle()
      expect(controller.visible?.lines).toEqual(['Dinkster'])
    }
    detach()
    dispose()
  })

  it('closes on a second trigger click and on an outside pointer press', async () => {
    const { root, dispose } = menuFixture()
    const button = root.querySelector('[data-testid="dinkster-menu-button"]')!
    click(button)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    click(button)
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()

    click(button)
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()
    dispose()
  })

  it('omits unavailable Save without dispatching it', async () => {
    const { root, save, dispose } = menuFixture(true)
    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(root.querySelector('[data-item-id="workflow.save"]')).toBeNull()
    root.querySelector('[data-testid="context-menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    root.querySelector('[data-testid="context-menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(save).not.toHaveBeenCalled()
    dispose()
  })

  it('does not open an application menu containing only unavailable commands', () => {
    const commands = new CommandRegistry()
    const settings = new SettingsRegistry(undefined)
    const keybindings = new KeybindingRegistry(settings)
    const save = vi.fn()
    commands.register({ id: 'workflow.save', label: 'Save', run: save, enabled: () => false })
    keybindings.register({ command: 'workflow.save', combo: 'Ctrl+S' })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <DinksterAppMenu commands={commands} keybindings={keybindings} />
    ), root)
    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)
    expect(root.querySelector('[role="menu"]')).toBeNull()
    expect(root.querySelector('[data-testid="dinkster-menu-button"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(save).not.toHaveBeenCalled()
    dispose()
  })

  it('tracks undo and redo availability from the active document history', async () => {
    const app = prepareWorkflowApp(new AppState())
    const tab = await app.createWorkflow()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <DinksterAppMenu
        commands={app.commands}
        keybindings={app.keybindings}
        invalidationSignals={() => [tab.store.document]}
      />
    ), root)

    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)
    openSubmenu(root, 'appMenu.edit')
    // Undo and Redo stay in place, dimmed, until there is something to undo.
    expect(root.querySelector('[data-item-id="edit.undo"]')?.getAttribute('aria-disabled')).toBe('true')
    expect(root.querySelector('[data-item-id="edit.undo"] kbd')?.textContent).toBe('Ctrl+Z')
    expect(root.querySelector('[data-item-id="edit.redo"]')?.getAttribute('aria-disabled')).toBe('true')
    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)

    expect((await app.dispatchTo(tab, {
      command: 'node.add',
      params: { graphId: tab.store.doc.root, type: 'TestNode', position: { x: 0, y: 0 } },
    })).ok).toBe(true)
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()
    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)
    openSubmenu(root, 'appMenu.edit')
    expect(root.querySelector('[data-item-id="edit.undo"]')?.getAttribute('aria-disabled')).toBe('false')
    root.querySelector('[data-item-id="edit.undo"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))

    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)
    openSubmenu(root, 'appMenu.edit')
    expect(root.querySelector('[data-item-id="edit.redo"]')?.getAttribute('aria-disabled')).toBe('false')
    dispose()
  })

  it('omits canvas commands without a bridge and keeps fit available with an empty selection', async () => {
    const app = prepareWorkflowApp(new AppState())
    await app.createWorkflow()
    const fitSelection = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <DinksterAppMenu
        commands={app.commands}
        keybindings={app.keybindings}
        invalidationSignals={() => [app.canvasBridge]}
      />
    ), root)

    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)
    expect(root.querySelector('[data-item-id="edit.selectAll"]')).toBeNull()
    expect(root.querySelector('[data-item-id="view.fitSelection"]')).toBeNull()
    app.canvasBridge.set({
      selectedNodes: () => [],
      groupMembers: () => undefined,
      deleteSelection: () => {},
      selectAll: () => {},
      setSelectedMode: () => {},
      toggleSelectedCollapsed: () => {},
      zoomBy: () => {},
      fitSelection,
      armNodePlacement: () => false,
    })
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()

    click(root.querySelector('[data-testid="dinkster-menu-button"]')!)
    openSubmenu(root, 'appMenu.view')
    const fit = root.querySelector('[data-item-id="view.fitSelection"]')!
    expect(fit.getAttribute('aria-disabled')).toBe('false')
    fit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(fitSelection).toHaveBeenCalledOnce()
    dispose()
  })

})

describe('canvas context menu availability', () => {
  it('omits unavailable actions and empty submenus without leaving empty sections or menus', () => {
    const action = (id: string, disabled = false) => ({ id, label: id, disabled, action: { kind: 'host' as const, action: id } })
    const [groups, setGroups] = createSignal<readonly ResolvedMenuGroup[]>([
      { group: 'empty-first', items: [action('unavailable-first', true)] },
      { group: 'first', items: [action('first')] },
      { group: 'empty-middle', items: [{ id: 'empty-parent', label: 'Empty parent', children: [action('unavailable-child', true)] }] },
      { group: 'last', items: [{ id: 'parent', label: 'Parent', children: [action('unavailable-nested', true), action('available-nested')] }] },
      { group: 'empty-last', items: [action('unavailable-last', true)] },
    ])
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ContextMenu
      menu={{ x: 10, y: 20, worldX: 10, worldY: 20, get groups() { return groups() } }}
      onInvoke={() => undefined} onClose={() => undefined}
    />, root)
    expect([...root.querySelectorAll('[data-item-id]')].map((item) => item.getAttribute('data-item-id'))).toEqual(['first', 'parent'])
    expect(root.querySelectorAll('[role="separator"]')).toHaveLength(1)
    root.querySelector('[data-item-id="parent"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(root.querySelector('[data-item-id="unavailable-nested"]')).toBeNull()
    expect(root.querySelector('[data-item-id="available-nested"]')).not.toBeNull()
    setGroups([{ group: 'empty', items: [action('unavailable', true)] }])
    expect(root.querySelector('[role="menu"]')).toBeNull()
    dispose()
  })

  it.each([
    ['en', 'Clear unused slots', 'Clear unused slots on 2 nodes'],
    ['zh', '\u6e05\u9664\u672a\u4f7f\u7528\u7684\u63d2\u69fd', '\u6e05\u9664 2 \u4e2a\u8282\u70b9\u4e0a\u672a\u4f7f\u7528\u7684\u63d2\u69fd'],
  ])('renders clear-unused-slot labels for single and multiple eligible nodes in %s', (locale, single, multiple) => {
    setLocale(locale)
    const registry = createMenuRegistry()
    for (const contribution of coreMenuContributions()) registry.register(contribution)
    const doc = {
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n1: { id: 'n1', type: 'Stack', values: {}, dynamic: { items: { members: ['m0'], seq: 1 } } },
        n2: { id: 'n2', type: 'Stack', values: {}, dynamic: { items: { members: ['m4'], seq: 5 } } },
        n3: { id: 'n3', type: 'Plain', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: {} } } },
    } as unknown as WorkflowDocument
    for (const nodes of [['n1'], ['n1', 'n3'], ['n1', 'n2', 'n3']]) {
      const groups = resolveNodeMenuGroups(registry, canvasMenuContext({
        doc, namedNets: true, graphId: 'g0', target: { kind: 'node', nodeId: 'n1' },
        selection: { nodes, links: [], reroutes: [] }, worldX: 10, worldY: 20,
      }), false)
      const root = document.createElement('div')
      document.body.append(root)
      const dispose = render(() => <ContextMenu
        menu={{ x: 10, y: 20, worldX: 10, worldY: 20, groups }}
        onInvoke={() => undefined} onClose={() => undefined}
      />, root)
      try {
        const item = root.querySelector('[data-item-id="core.node.compactDynamic"]')!
        expect(item.textContent?.trim()).toBe(nodes.includes('n2') ? multiple : single)
        expect(item.getAttribute('aria-disabled')).toBe('false')
        expect(root.textContent).not.toContain('Remove unused dynamic inputs')
      } finally {
        dispose()
        root.remove()
      }
    }
  })

  it('omits create empty subgraph for a frozen tab', () => {
    const registry = createMenuRegistry()
    for (const contribution of coreMenuContributions()) registry.register(contribution)
    const doc = {
      graphs: { g0: { id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 0 } },
      view: { graphs: { g0: { nodes: {} } } },
    } as unknown as WorkflowDocument
    const groups = resolveNodeMenuGroups(registry, canvasMenuContext({
      doc,
      namedNets: true,
      graphId: 'g0',
      target: { kind: 'canvas' },
      selection: { nodes: [], links: [], reroutes: [] },
      worldX: 10,
      worldY: 20,
    }), false, false)
    const onInvoke = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <ContextMenu
        menu={{ x: 10, y: 20, worldX: 10, worldY: 20, groups }}
        onInvoke={onInvoke}
        onClose={() => undefined}
      />
    ), root)
    expect(root.querySelector('[data-item-id="core.canvas.createSubgraph"]')).toBeNull()
    expect(onInvoke).not.toHaveBeenCalled()
    expect(root.querySelector('[data-testid="context-menu"]')).not.toBeNull()
    dispose()
  })
})

describe('cascading context menus', () => {
  const groups: readonly ResolvedMenuGroup[] = [{
    group: '10-test',
    items: [{
      id: 'test.parent',
      label: 'Parent',
      children: [{
        id: 'test.child',
        label: 'Child',
        children: [{
          id: 'test.deep',
          label: 'Deep action',
          action: { kind: 'host', action: 'deep' },
        }],
      }, {
        id: 'test.sibling',
        label: 'Sibling action',
        action: { kind: 'host', action: 'sibling' },
      }],
    }, {
      id: 'test.root-sibling',
      label: 'Root sibling',
      action: { kind: 'host', action: 'root-sibling' },
    }],
  }]

  function fixture(menuGroups: readonly ResolvedMenuGroup[] = groups) {
    const onInvoke = vi.fn()
    const onClose = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <ContextMenu
        menu={{ x: 10, y: 20, worldX: 10, worldY: 20, groups: menuGroups }}
        onInvoke={onInvoke}
        onClose={onClose}
      />
    ), root)
    return { root, onInvoke, onClose, dispose }
  }

  it('opens child and deeper-child panels on hover and invokes only the terminal row', () => {
    const { root, onInvoke, dispose } = fixture()
    root.querySelector('[data-item-id="test.parent"]')!
      .dispatchEvent(new MouseEvent('mouseenter'))
    expect(root.querySelectorAll('[data-testid="context-submenu"]')).toHaveLength(1)
    expect(onInvoke).not.toHaveBeenCalled()

    root.querySelector('[data-item-id="test.child"]')!
      .dispatchEvent(new MouseEvent('mouseenter'))
    expect(root.querySelectorAll('[data-testid="context-submenu"]')).toHaveLength(2)
    expect(onInvoke).not.toHaveBeenCalled()

    root.querySelector('[data-item-id="test.deep"]')!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(onInvoke).toHaveBeenCalledOnce()
    expect(onInvoke.mock.calls[0]![0]).toMatchObject({ id: 'test.deep' })
    dispose()
  })

  it('keeps an open child panel mounted while hovering its terminal rows', () => {
    const { root, dispose } = fixture()
    root.querySelector('[data-item-id="test.parent"]')!
      .dispatchEvent(new MouseEvent('mouseenter'))
    const childPanel = root.querySelector('[data-testid="context-submenu"]')
    expect(childPanel).not.toBeNull()

    root.querySelector('[data-item-id="test.sibling"]')!
      .dispatchEvent(new MouseEvent('mouseenter'))
    expect(root.querySelector('[data-testid="context-submenu"]')).toBe(childPanel)
    dispose()
  })

  it('returns keyboard navigation to the parent while dismissed child paint is inert, and cancels removal on reopen', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    const { root, onInvoke, dispose } = fixture()
    try {
      const cascade = root.querySelector<HTMLElement>('.context-menu-cascade')!
      const key = (key: string) => cascade.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      key('ArrowRight')
      await Promise.resolve()
      const child = root.querySelector<HTMLElement>('[data-menu-depth="1"]')!
      key('ArrowLeft')
      expect(cascade.getAttribute('aria-activedescendant')).toBe('context-menu-item-0-0')
      expect(child.hasAttribute('inert')).toBe(true)
      expect(child.getAttribute('aria-hidden')).toBe('true')
      key('ArrowRight')
      vi.advanceTimersByTime(80)
      const reopened = root.querySelector<HTMLElement>('[data-menu-depth="1"]')!
      expect(reopened.hasAttribute('inert')).toBe(false)
      expect(cascade.getAttribute('aria-activedescendant')).toBe('context-menu-item-1-0')
      key('ArrowLeft')
      key('ArrowDown')
      key('Enter')
      expect(onInvoke.mock.calls[0]![0]).toMatchObject({ id: 'test.root-sibling' })
      vi.advanceTimersByTime(80)
      expect(root.querySelector('[data-menu-depth="1"]')).toBeNull()
    } finally {
      dispose()
    }
  })

  it('preserves an open panel node and scrollTop until its submenu path closes', async () => {
    const longGroups: readonly ResolvedMenuGroup[] = [{
      group: '10-long',
      items: [{
        id: 'long.parent',
        label: 'Long parent',
        children: [{
          id: 'long.child',
          label: 'Child submenu',
          children: [{ id: 'long.deep', label: 'Deep', action: { kind: 'host', action: 'deep' } }],
        }, ...Array.from({ length: 30 }, (_, index) => ({
          id: `long.leaf-${index}`,
          label: `Leaf ${index}`,
          action: { kind: 'host' as const, action: `leaf-${index}` },
        }))],
      }],
    }]
    const { root, dispose } = fixture(longGroups)
    const cascade = root.querySelector('.context-menu-cascade')!
    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    const childPanel = root.querySelector('[data-menu-depth="1"]') as HTMLDivElement
    childPanel.scrollTop = 72

    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await Promise.resolve()
    expect(root.querySelector('[data-menu-depth="1"]')).toBe(childPanel)
    expect(childPanel.scrollTop).toBe(72)

    root.querySelector('[data-item-id="long.child"]')!
      .dispatchEvent(new MouseEvent('mouseenter'))
    await Promise.resolve()
    expect(root.querySelector('[data-menu-depth="1"]')).toBe(childPanel)
    expect(childPanel.scrollTop).toBe(72)

    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await Promise.resolve()
    expect(root.querySelector('[data-menu-depth="1"]')).toBe(childPanel)
    expect(childPanel.scrollTop).toBe(72)

    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    expect(root.querySelector('[data-menu-depth="1"]')).toBeNull()
    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(root.querySelector('[data-menu-depth="1"]')).not.toBe(childPanel)
    expect((root.querySelector('[data-menu-depth="1"]') as HTMLDivElement).scrollTop).toBe(0)
    dispose()
  })

  it('uses one ARIA menu composite across nested keyboard traversal', async () => {
    const { root, onInvoke, dispose } = fixture()
    await Promise.resolve()
    const cascade = root.querySelector('.context-menu-cascade') as HTMLDivElement
    expect(document.activeElement).toBe(cascade)
    expect(root.querySelectorAll('[role="menu"]')).toHaveLength(1)
    expect(cascade.getAttribute('aria-activedescendant')).toBe('context-menu-item-0-0')

    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(root.querySelectorAll('[data-testid="context-submenu"]')).toHaveLength(1)
    const parent = root.querySelector('[data-item-id="test.parent"]')!
    const childPanel = root.querySelector('[data-menu-depth="1"]')!
    expect(parent.getAttribute('aria-haspopup')).toBe('menu')
    expect(parent.getAttribute('aria-expanded')).toBe('true')
    expect(parent.getAttribute('aria-controls')).toBe(childPanel.id)
    expect(childPanel.getAttribute('role')).toBe('group')
    expect(childPanel.getAttribute('aria-labelledby')).toBe(parent.id)
    expect(cascade.getAttribute('aria-activedescendant')).toBe('context-menu-item-1-0')
    expect(cascade.contains(document.getElementById(cascade.getAttribute('aria-activedescendant')!))).toBe(true)
    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(root.querySelectorAll('[data-testid="context-submenu"]')).toHaveLength(2)
    const child = root.querySelector('[data-item-id="test.child"]')!
    const deepPanel = root.querySelector('[data-menu-depth="2"]')!
    expect(child.getAttribute('aria-expanded')).toBe('true')
    expect(child.getAttribute('aria-controls')).toBe(deepPanel.id)
    expect(deepPanel.getAttribute('aria-labelledby')).toBe(child.id)
    expect(cascade.getAttribute('aria-activedescendant')).toBe('context-menu-item-2-0')
    expect(cascade.contains(document.getElementById(cascade.getAttribute('aria-activedescendant')!))).toBe(true)
    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    expect(root.querySelectorAll('[data-testid="context-submenu"]')).toHaveLength(1)
    expect(child.getAttribute('aria-expanded')).toBe('false')
    expect(child.getAttribute('aria-controls')).toBeNull()
    expect(document.activeElement).toBe(cascade)

    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(onInvoke).toHaveBeenCalledOnce()
    expect(onInvoke.mock.calls[0]![0]).toMatchObject({ id: 'test.deep' })
    dispose()
  })

  it('dismisses on Escape and focus departure', () => {
    const first = fixture()
    const cascade = first.root.querySelector('.context-menu-cascade')!
    cascade.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(first.onClose).toHaveBeenCalledWith('escape')
    first.dispose()

    const second = fixture()
    const outside = document.createElement('button')
    document.body.append(outside)
    second.root.querySelector('.context-menu-cascade')!.dispatchEvent(new FocusEvent('focusout', {
      bubbles: true,
      relatedTarget: outside,
    }))
    expect(second.onClose).toHaveBeenCalledWith('focusout')
    second.dispose()
  })
})

describe('workflow file commands', () => {
  it.each(['complete', 'closed'] as const)('waits for early download locations or cancels a %s session', async (outcome) => {
    const app = prepareWorkflowApp(new AppState())
    const backend = app.addBackend('http://native:8000', 'Original machine', false, 'dinkster')!
    if (backend.protocol !== 'dinkster') throw new Error('native backend required')
    prepareWorkflowApp(app)
    const schema: NodeSchema = {
      type: 'test.asset-download', displayName: 'Asset download', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'a', type: { kind: 'asset', element: { kind: 'concrete', name: 'DATA' } }, optional: false }],
    }
    backend.registry.set({ connection: backend.id, schemas: new Map([[schema.type, schema]]),
      hash: 'asset-download', diagnostics: [], resolve: (type) => type === schema.type ? schema : undefined })
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    const asset = { digest: 'blake3:' + 'c'.repeat(64), name: 'download.png', size: 23,
      mediaType: 'image/png', virtualPath: 'input/download.png' }
    vi.spyOn(backend.connection, 'checkAssetAvailability').mockResolvedValue([{ digest: asset.digest, status: 'available' }])
    let resolve!: (paths: readonly string[]) => void
    const pending = new Promise<readonly string[]>((done) => { resolve = done })
    const paths = vi.spyOn(backend.connection, 'fetchAssetLocations').mockReturnValue(pending)
    const base = app.activeTab()!.store.doc
    expect((await app.openDocument({ ...base, lineage: 'early-download', graphs: {
      [base.root]: { ...base.graphs[base.root], nodes: {
        ...base.graphs[base.root]!.nodes,
        download: { id: 'download', type: schema.type, values: { a: asset } },
      } },
    } }, 'Early download'))).toEqual([])
    const tab = app.activeTab()!
    app.setTabTarget(tab.id, backend.id)
    let blob: Blob | undefined
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((value) => {
      blob = value as Blob
      return 'blob:early-download'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const downloading = app.exportWorkflow(tab.id)
    await vi.waitFor(() => expect(paths).toHaveBeenCalled())
    expect(createUrl).not.toHaveBeenCalled()
    if (outcome === 'closed') app.closeTab(tab.id)
    else resolve(['/original/download.png'])
    expect(await downloading).toBe(outcome === 'complete')
    if (outcome === 'complete') {
      const saved = JSON.parse(await blob!.text())
      expect(saved.graphs[base.root].nodes.download.values.a).toEqual(asset)
      expect(saved.meta.ext['dinkster.assetLocations']).toEqual({ version: 1, observations: [{
        graph: base.root, node: 'download', input: 'a', index: 0, digest: asset.digest,
        machine: 'Original machine', paths: ['/original/download.png'],
      }] })
      expect(tab.store.revision).toBe(0)
    } else {
      expect(createUrl).not.toHaveBeenCalled()
      resolve(['/stale/download.png'])
    }
    app.dispose()
  })

  function executionSnapshotApp() {
    const app = prepareWorkflowApp(new AppState())
    const frozen = {
      ...app.activeTab()!,
      id: 'frozen:test',
      execution: { connection: app.backends.get()[0]!.id, prompt: asPromptId('frozen-test') },
    }
    app.tabs.update((tabs) => [...tabs, frozen])
    app.activeTabId.set(frozen.id)
    return app
  }

  it('sanitizes export filenames and falls back for an empty title', () => {
    expect(workflowExportFilename('  My: Flow?/Final.  ')).toBe('My- Flow--Final.json')
    expect(workflowExportFilename('fun-flow-01')).toBe('fun-flow-01.json')
    expect(workflowExportFilename('line\nwith\0controls')).toBe('line-with-controls.json')
    expect(workflowExportFilename('...')).toBe('workflow.json')
  })

  it('exports pretty stamped JSON, triggers a download, and revokes its object URL', async () => {
    const app = prepareWorkflowApp(new AppState())
    app.tabs.update((tabs) => tabs.map((tab) => tab.id === app.activeTabId.get()
      ? { ...tab, title: 'fun\nflow\0-01' }
      : tab))
    const tab = app.activeTab()!
    const expected = app.exportDocument(tab.id)
    let exportedBlob: Blob | undefined
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      if (!(blob instanceof Blob)) throw new Error('workflow export did not create a Blob')
      exportedBlob = blob
      return 'blob:workflow-export'
    })
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    let download = ''
    const clickAnchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      download = this.download
    })

    expect(app.commands.get('workflow.export')?.enabled?.()).toBe(true)
    expect(await app.exportWorkflow(tab.id)).toBe(true)
    expect(createUrl).toHaveBeenCalledOnce()
    expect(clickAnchor).toHaveBeenCalledOnce()
    expect(download).toBe('fun-flow--01.json')
    expect(app.toastNotifications.get().at(-1)?.message).toBe('Download started')
    expect(app.toastNotifications.get().at(-1)?.subject?.name).toBe('fun-flow--01.json')
    expect(exportedBlob?.type).toBe('application/x-dinkster-workflow+json')
    const text = await exportedBlob!.text()
    expect(text).toContain('\n  "format": "dinkster-workflow"')
    expect(JSON.parse(text)).toEqual(expected)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(revokeUrl).toHaveBeenCalledWith('blob:workflow-export')
  })

  it.each(['saved', 'closed', 'failed'] as const)('uses the Desktop save result: %s', async (outcome) => {
    const app = prepareWorkflowApp(new AppState())
    const tab = app.activeTab()!
    const expected = app.exportDocument(tab.id)
    const saveFile = vi.fn(async (_bytes: Uint8Array, _name: string) => {
      if (outcome === 'failed') throw new Error('disk full')
      return outcome === 'saved' ? { status: 'saved' as const, name: 'chosen.json' } : { status: 'closed' as const }
    })
    const previous = window.dinksterDesktop
    window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: true }), chooseDirectory: async () => undefined, saveFile }
    const createUrl = vi.spyOn(URL, 'createObjectURL')
    try {
      expect(await app.exportWorkflow(tab.id)).toBe(outcome === 'saved')
      const [bytes, name] = saveFile.mock.calls[0]!
      expect(name).toBe(workflowExportFilename(tab.title))
      expect(new TextDecoder().decode(bytes)).toBe(`${JSON.stringify(expected, null, 2)}\n`)
      expect(createUrl).not.toHaveBeenCalled()
      if (outcome === 'closed') expect(app.toastNotifications.get()).toEqual([])
      else expect(app.toastNotifications.get().at(-1)?.message).toContain(outcome === 'saved' ? 'Saved' : 'disk full')
      if (outcome === 'saved') expect(app.toastNotifications.get().at(-1)?.subject?.name).toBe('chosen.json')
      expect(app.toastNotifications.get().at(-1)?.persistent === true).toBe(outcome === 'failed')
      expect(app.problems.get().some((problem) => problem.code === 'workflow.exportFailed')).toBe(outcome === 'failed')
    } finally {
      if (previous) window.dinksterDesktop = previous
      else delete window.dinksterDesktop
      app.dispose()
    }
  })

  it('reports a snapshot failure without rejecting the download command', async () => {
    const app = prepareWorkflowApp(new AppState())
    vi.spyOn(app, 'registryForTab').mockImplementation(() => { throw new Error('snapshot unavailable') })

    expect(await app.exportWorkflow(app.activeTab()!.id)).toBe(false)
    expect(app.problems.get().some((problem) => problem.code === 'workflow.exportFailed')).toBe(true)
    expect(app.toastNotifications.get().at(-1)?.message).toContain('snapshot unavailable')
    expect(document.querySelector('a[download]')).toBeNull()
    app.dispose()
  })

  it('revokes a failed export URL and reports the failure visibly', async () => {
    vi.useFakeTimers()
    const app = prepareWorkflowApp(new AppState())
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:failed-export')
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { throw new Error('download blocked') })

    expect(await app.exportWorkflow(app.activeTab()!.id)).toBe(false)
    expect(app.problems.get().some((problem) => problem.code === 'workflow.exportFailed')).toBe(true)
    expect(app.toastNotifications.get().at(-1)?.message).toContain('download blocked')
    vi.runOnlyPendingTimers()
    expect(revokeUrl).toHaveBeenCalledWith('blob:failed-export')
    expect(document.querySelector('a[download]')).toBeNull()
  })

  it('imports unchanged exported JSON as a new tab without replacing the dirty original', async () => {
    const app = prepareWorkflowApp(new AppState())
    const original = app.activeTab()!
    expect((await app.dispatchTo(original, {
      command: 'node.add',
      params: { graphId: original.store.doc.root, type: 'ImportedTestNode', position: { x: 10, y: 20 } },
    })).ok).toBe(true)
    expect(original.store.canUndo).toBe(true)
    const source = app.exportDocument(original.id)!
    const before = app.tabs.get().length

    expect(await app.importWorkflowFile({
      name: 'local-flow.json',
      text: async () => JSON.stringify(source),
    })).toBe(true)
    expect(app.tabs.get()).toHaveLength(before + 1)
    expect(app.tabs.get()).toContain(original)
    expect(app.isTabDirty(original.id)).toBe(true)
    expect(original.store.canUndo).toBe(true)
    expect(Object.values(original.store.doc.graphs[original.store.doc.root]!.nodes).some((node) => node.type === 'ImportedTestNode')).toBe(true)
    expect(app.activeTab()?.title).toBe('local-flow')
    expect(app.activeTab()?.store.doc).toEqual({
      ...source,
      lineage: expect.stringMatching(`${source.lineage}-import-`),
    })
    expect(app.toastNotifications.get().at(-1)?.message).toBe('Imported')
    expect(app.toastNotifications.get().at(-1)?.subject?.name).toBe('local-flow.json')
    app.dispose()
  })

  it('preserves the document lineage when a local import does not collide', async () => {
    const app = prepareWorkflowApp(new AppState())
    const source = {
      ...app.exportDocument(app.activeTab()!.id)!,
      lineage: 'lineage-non-colliding-import',
    }
    expect(await app.importWorkflowFile({
      name: 'independent.json',
      text: async () => JSON.stringify(source),
    })).toBe(true)
    expect(app.activeTab()?.store.doc).toEqual(source)
    expect(app.activeTab()?.id).toBe('lineage-non-colliding-import')
  })

  it('reports malformed imported JSON visibly and opens no tab', async () => {
    const app = prepareWorkflowApp(new AppState())
    const before = app.tabs.get().length

    expect(await app.importWorkflowFile({
      name: 'broken.json',
      text: async () => '{not json',
    })).toBe(false)
    expect(app.tabs.get()).toHaveLength(before)
    expect(app.problems.get().some((problem) => problem.code === 'workflow.importFailed')).toBe(true)
    expect(app.toastNotifications.get().at(-1)?.message).toContain('Could not import broken.json')
  })

  it('reports parseable non-workflow JSON and opens no tab', async () => {
    const app = prepareWorkflowApp(new AppState())
    const before = app.tabs.get().length
    expect(await app.importWorkflowFile({ name: 'wrong.json', text: async () => '{"hello":"world"}' })).toBe(false)
    expect(app.tabs.get()).toHaveLength(before)
    expect(app.problems.get().length).toBeGreaterThan(0)
    expect(app.toastNotifications.get().at(-1)?.message).toContain('invalid workflow document')
  })

  it('routes full LiteGraph JSON through the existing legacy importer', async () => {
    const app = prepareWorkflowApp(new AppState())
    const schema: NodeSchema = {
      type: 'UnknownLegacyNode',
      displayName: 'Legacy test node',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [],
    }
    const backend = app.backends.get()[0]!
    backend.registry.set({
      connection: backend.id,
      hash: 'legacy-test',
      schemas: new Map([[schema.type, schema]]),
      diagnostics: [],
      resolve: (type) => type === schema.type ? schema : undefined,
    })
    const legacy = {
      last_node_id: 1,
      last_link_id: 0,
      nodes: [{ id: 1, type: 'UnknownLegacyNode', pos: [10, 20], size: [100, 80], widgets_values: [] }],
      links: [],
      groups: [],
      config: {},
      extra: {},
      version: 0.4,
    }
    expect(await app.importWorkflowFile({ name: 'legacy.json', text: async () => JSON.stringify(legacy) })).toBe(true)
    expect(app.activeTab()?.store.doc.format).toBe('dinkster-workflow')
    expect(Object.values(app.activeTab()!.store.doc.graphs[app.activeTab()!.store.doc.root]!.nodes)[0]?.type).toBe('UnknownLegacyNode')
  })

  it('cleans up and reports when the browser refuses to open the file picker', () => {
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => { throw new Error('picker blocked') })
    const app = prepareWorkflowApp(new AppState())
    const addWindowListener = vi.spyOn(window, 'addEventListener')
    const removeWindowListener = vi.spyOn(window, 'removeEventListener')
    app.commands.get('workflow.importFile')!.run()
    const focusListener = addWindowListener.mock.calls.find(([type]) => type === 'focus')?.[1]
    expect(focusListener).toBeTypeOf('function')
    expect(document.querySelector('input[type="file"]')).toBeNull()
    expect(removeWindowListener).toHaveBeenCalledWith('focus', focusListener)
    expect(app.problems.get().some((problem) => problem.code === 'workflow.importFailed')).toBe(true)
    expect(app.toastNotifications.get().at(-1)?.message).toContain('picker blocked')
  })

  it('consumes unavailable Ctrl+S and reports why the targeted snapshot cannot save', async () => {
    const app = executionSnapshotApp()
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true })
    dispatchAppCommandKey(app, event, true)
    await Promise.resolve()
    await Promise.resolve()
    expect(event.defaultPrevented).toBe(true)
    expect(app.toastNotifications.get().at(-1)?.message).toBe('Save is unavailable for an execution snapshot')
  })

  it('consumes unavailable Ctrl+S when it bubbles from an input', async () => {
    const app = executionSnapshotApp()
    const input = document.createElement('input')
    document.body.append(input)
    const listener = (event: KeyboardEvent): void => dispatchAppCommandKey(app, event, true)
    window.addEventListener('keydown', listener)
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
    input.dispatchEvent(event)
    window.removeEventListener('keydown', listener)
    await Promise.resolve()
    await Promise.resolve()
    expect(event.defaultPrevented).toBe(true)
    expect(app.toastNotifications.get().at(-1)?.message).toBe('Save is unavailable for an execution snapshot')
  })

  it('leaves unavailable Ctrl+S native inside a native text scope', async () => {
    const app = executionSnapshotApp()
    const scope = document.createElement('section')
    scope.setAttribute('data-native-text-scope', '')
    const summary = document.createElement('summary')
    scope.append(summary)
    document.body.append(scope)
    const listener = (event: KeyboardEvent): void => dispatchAppCommandKey(app, event, true)
    window.addEventListener('keydown', listener)
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
    summary.dispatchEvent(event)
    window.removeEventListener('keydown', listener)
    await Promise.resolve()
    await Promise.resolve()
    expect(event.defaultPrevented).toBe(false)
    expect(app.toastNotifications.get()).toEqual([])
  })

  it('consumes unavailable Ctrl+S while an aria-modal surface is open', async () => {
    const app = executionSnapshotApp()
    const modal = document.createElement('div')
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-modal', 'true')
    document.body.append(modal)
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true })
    dispatchAppCommandKey(app, event, true)
    await Promise.resolve()
    await Promise.resolve()
    expect(event.defaultPrevented).toBe(true)
    expect(app.toastNotifications.get().at(-1)?.message).toBe('Save is unavailable for an execution snapshot')
  })

  it('dispatches extract and flatten through their registered keyboard shortcuts', () => {
    const app = prepareWorkflowApp(new AppState())
    const extractSubgraph = vi.fn(() => true)
    const flattenSubgraph = vi.fn(() => true)
    app.canvasBridge.set({
      extractSubgraph,
      flattenSubgraph,
      canExtractSubgraph: () => true,
      canFlattenSubgraph: () => true,
    } as never)
    const extract = new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, shiftKey: true, cancelable: true })
    const flatten = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, shiftKey: true, cancelable: true })
    dispatchAppCommandKey(app, extract, true)
    dispatchAppCommandKey(app, flatten, true)
    expect(extract.defaultPrevented).toBe(true)
    expect(flatten.defaultPrevented).toBe(true)
    expect(extractSubgraph).toHaveBeenCalledOnce()
    expect(flattenSubgraph).toHaveBeenCalledOnce()
  })
})

describe('shared shell panel chrome', () => {
  it('uses edge-aware keyboard directions for the right rail', () => {
    const resize = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <ShellResizeHandle
        region="right"
        label="Resize inspector panels"
        value={300}
        min={240}
        max={560}
        testId="right-resize"
        onPointerDown={() => {}}
        onResize={resize}
      />
    ), root)
    const separator = root.querySelector<HTMLElement>('[data-testid="right-resize"]')!

    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) {
      separator.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    }
    expect(resize.mock.calls.map(([value]) => value)).toEqual([316, 284, 240, 560])
    dispose()
  })

  const floatingPanel = (overrides: {
    onOpenWindow?: () => void
    panel?: Partial<PanelDescriptor>
  } = {}) => {
    const root = document.createElement('div')
    document.body.append(root)
    const dock = vi.fn()
    const panel: PanelDescriptor = {
      id: 'queue', title: 'Queue', placement: 'bottom' as const,
      allowedPlacements: ['bottom', 'floating', 'window'] as const, order: 1,
      component: (surface: { placement: string }) => <div data-testid="floating-body">{surface.placement}</div>,
      ...overrides.panel,
    }
    const dispose = render(() => (
      <FloatingPanelHost panel={panel} index={0} onDock={dock} onOpenWindow={overrides.onOpenWindow} />
    ), root)
    const host = root.querySelector<HTMLElement>('[data-testid="floating-panel"]')!
    const header = host.querySelector<HTMLElement>('.floating-panel-header')!
    return { root, host, header, dock, dispose }
  }
  const floatingMenuItems = (root: Element): readonly Element[] =>
    [...root.querySelectorAll('[data-testid="context-menu"] [data-testid="context-menu-item"]')]

  it('renders a live panel indicator in the floating header', () => {
    const [count, setCount] = createSignal(1)
    const { host, dispose } = floatingPanel({ panel: {
      indicator: () => count() === 0
        ? undefined
        : { count: count(), severity: 'warning', label: '1 problem' },
    } })
    const badge = () => host.querySelector('[data-testid="panel-indicator"]')
    expect(badge()?.getAttribute('data-severity')).toBe('warning')
    expect(badge()?.querySelector('.visually-hidden')?.textContent).toBe('1 problem')
    setCount(0)
    expect(badge()).toBeNull()
    dispose()
  })

  it('hosts a movable floating panel whose placement moves live in the header context menu', () => {
    registerCatalog('de-DE', {
      'shell.chrome.dock': '[Andocken]',
      'shell.chrome.moveToNewWindow': '[In eigenes Fenster]',
    })
    const openWindow = vi.fn()
    const { root, host, header, dock, dispose } = floatingPanel({ onOpenWindow: openWindow })
    const body = root.querySelector('[data-testid="floating-body"]')
    const initial = { left: Number.parseInt(host.style.left), top: Number.parseInt(host.style.top) }
    header.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 60, clientY: 80, bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 120, clientY: 140 }))
    window.dispatchEvent(new PointerEvent('pointerup'))

    expect(root.querySelector('[data-testid="floating-body"]')?.textContent).toBe('floating')
    expect(host.style.left).toBe(`${initial.left + 60}px`)
    expect(host.style.top).toBe(`${initial.top + 60}px`)

    // No pop-out chrome button; the header offers only the Dock action.
    expect(host.querySelector('[aria-label="Move Queue to a new window"]')).toBeNull()
    const dockButton = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Dock')!
    expect(dockButton.classList.contains('shell-panel-header-action')).toBe(true)

    // Right-clicking the header opens the placement menu with both moves.
    header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 30 }))
    const items = floatingMenuItems(root)
    expect(items.map((item) => item.getAttribute('data-item-id'))).toEqual(['panel.dock', 'panel.openWindow'])
    expect(items.map((item) => item.textContent?.trim())).toEqual(['Dock', 'Move to new window'])
    setLocale('de-DE')
    expect(root.querySelector('[data-testid="floating-body"]')).toBe(body)
    expect(host.style.left).toBe(`${initial.left + 60}px`)
    expect(host.style.top).toBe(`${initial.top + 60}px`)
    expect(dockButton.textContent).toBe('[Andocken]')
    const translatedItems = floatingMenuItems(root)
    expect(translatedItems).not.toEqual(items)
    expect(translatedItems.map((item) => item.textContent?.trim())).toEqual(['[Andocken]', '[In eigenes Fenster]'])
    translatedItems[1]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect(openWindow).toHaveBeenCalledOnce()
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()

    header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 30 }))
    floatingMenuItems(root)[0]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect(dock).toHaveBeenCalledOnce()

    dockButton.click()
    expect(dock).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('the floating header menu omits the window move when the host offers none', () => {
    const { root, header, dock, dispose } = floatingPanel()
    header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 30 }))
    const items = floatingMenuItems(root)
    expect(items.map((item) => item.getAttribute('data-item-id'))).toEqual(['panel.dock'])
    items[0]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect(dock).toHaveBeenCalledOnce()
    dispose()
  })

  it('right-clicks inside the floating panel content never open the placement menu', () => {
    const { root, host, dispose } = floatingPanel({ onOpenWindow: vi.fn() })
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 30 })
    host.querySelector('.floating-panel-content')!.dispatchEvent(event)
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()
    expect(event.defaultPrevented).toBe(false)
    dispose()
  })

  it('opening the header menu stops an active header drag', () => {
    const { root, host, header, dispose } = floatingPanel()
    header.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 60, clientY: 80, bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 70, clientY: 90 }))
    const moved = { left: host.style.left, top: host.style.top }
    header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 70, clientY: 90 }))
    expect(root.querySelector('[data-testid="context-menu"]')).not.toBeNull()
    // Further pointer movement no longer drags the panel under the menu.
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 200, clientY: 220 }))
    expect(host.style.left).toBe(moved.left)
    expect(host.style.top).toBe(moved.top)
    dispose()
  })

  it('a keyboard contextmenu on the floating header opens the menu and Escape refocuses Dock', () => {
    const openWindow = vi.fn()
    const { root, host, dispose } = floatingPanel({ onOpenWindow: openWindow })
    const dockButton = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Dock')!
    // The context-menu key on the focused Dock button bubbles to the header
    // with no pointer coordinates; the menu anchors to the header instead.
    dockButton.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }))
    const items = floatingMenuItems(root)
    expect(items.map((item) => item.getAttribute('data-item-id'))).toEqual(['panel.dock', 'panel.openWindow'])
    // While the menu is open the panel raises above sibling floating panels
    // so the menu is never painted over.
    expect(host.classList.contains('floating-panel-menu-open')).toBe(true)

    root.querySelector('[data-testid="context-menu"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()
    expect(host.classList.contains('floating-panel-menu-open')).toBe(false)
    expect(document.activeElement).toBe(dockButton)
    expect(openWindow).not.toHaveBeenCalled()
    dispose()
  })
})

describe('DockZoneHost', () => {
  const zonePanel = (id: string, overrides: Partial<PanelDescriptor> = {}): PanelDescriptor => ({
    id,
    title: `Panel ${id}`,
    placement: 'rail',
    allowedPlacements: ['rail'],
    order: 1,
    component: () => <div data-testid={`zone-body-${id}`}>Body {id}</div>,
    ...overrides,
  })

  function renderZone(
    overrides: Partial<Parameters<typeof DockZoneHost>[0]> & { panels?: PanelDescriptor[] } = {},
  ) {
    const { panels = [zonePanel('one'), zonePanel('two')], ...rest } = overrides
    const [activeId, setActiveId] = createSignal<string | undefined>('one')
    const onRequestClose = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <DockZoneHost
        zone="right"
        ariaLabel="Inspector panels"
        sections={[{ section: 0, panels, activeId: activeId() }]}
        split={0.5}
        onSplitChange={() => {}}
        onActivate={setActiveId}
        onRequestClose={onRequestClose}
        {...rest}
      />
    ), root)
    return { root, panels, activeId, setActiveId, onRequestClose, dispose }
  }

  it('renders one ARIA tab per panel with exactly one visible, always-mounted body', () => {
    const { root, setActiveId, dispose } = renderZone()
    const tabs = [...root.querySelectorAll('[role="tab"]')]
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Panel one', 'Panel two'])
    expect(root.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe('Inspector panels')

    const bodyOf = (id: string) => root.querySelector(`[data-testid="zone-body-${id}"]`)!.closest('[role="tabpanel"]')!
    expect(bodyOf('one').hasAttribute('hidden')).toBe(false)
    expect(bodyOf('two').hasAttribute('hidden')).toBe(true)

    // Switching tabs hides rather than unmounts, so panel state survives.
    setActiveId('two')
    expect(bodyOf('one').hasAttribute('hidden')).toBe(true)
    expect(bodyOf('two').hasAttribute('hidden')).toBe(false)
    expect(root.querySelector('[data-testid="zone-body-one"]')).not.toBeNull()
    dispose()
  })

  it('left dock titles follow selection and retain panel state and placement actions', () => {
    const panels = [
      zonePanel('one', {
        allowedPlacements: ['dock', 'floating'],
        component: () => <input aria-label="Panel draft" />,
      }),
      zonePanel('two', { allowedPlacements: ['dock', 'floating'] }),
    ]
    const { root, setActiveId, onRequestClose, dispose } = renderZone({ zone: 'left', titleOnly: true, panels, onFloat: () => {} })
    const title = () => root.querySelector<HTMLElement>('[data-panel-title]')!
    expect(title().textContent).toBe('Panel one')
    const draft = root.querySelector<HTMLInputElement>('[aria-label="Panel draft"]')!
    draft.value = 'Keep this draft'
    setActiveId('two')
    expect(title().textContent).toBe('Panel two')
    setActiveId('one')
    expect(root.querySelector<HTMLInputElement>('[aria-label="Panel draft"]')?.value).toBe('Keep this draft')
    title().focus()
    rightClick(title(), { clientX: 0, clientY: 0 })
    expect(menuItems(root).map((item) => item.textContent?.trim())).toEqual(['Float'])
    root.querySelector('[data-testid="context-menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()
    expect(document.activeElement).toBe(title())
    click(root.querySelector('[data-testid="dock-zone-close"]')!)
    expect(onRequestClose).toHaveBeenCalledOnce()
    dispose()
  })

  it('a page inside a left dock panel shows its path in the header and goes back by name, arrow or Escape', () => {
    const [page, setPage] = createSignal<string>()
    const panels = [zonePanel('one', {
      title: 'Storage',
      allowedPlacements: ['dock'],
      component: (surface) => {
        const open = (name: string | undefined, nested = false): void => {
          setPage(name)
          surface.showPage(name === undefined ? undefined : { title: name, nested, back: () => open(nested ? 'Add a mount' : undefined) })
        }
        return <div>
          <button onClick={() => open('Add a mount')}>Open</button>
          <button onClick={() => open('Choose a folder', true)}>Deeper</button>
          <input aria-label="Name" />
          <span data-testid="page">{page() ?? 'first'}</span>
        </div>
      },
    })]
    const { root, dispose } = renderZone({ zone: 'left', titleOnly: true, panels })
    const header = () => root.querySelector<HTMLElement>('.panel-heading')!
    const button = (label: string) => [...root.querySelectorAll<HTMLButtonElement>('.panel-heading button, [role="tabpanel"] button')]
      .find((row) => row.textContent === label || row.getAttribute('aria-label') === label)
    expect(header().textContent).toBe('Storage')
    expect(button('Storage')).toBeUndefined()

    click(button('Open')!)
    expect(header().textContent).toBe('StorageAdd a mount')
    expect(root.querySelector('[data-panel-title]')?.textContent).toBe('Add a mount')
    click(button('Storage')!)
    expect(root.querySelector('[data-testid="page"]')?.textContent).toBe('first')
    expect(header().textContent).toBe('Storage')

    click(button('Open')!)
    root.querySelector<HTMLInputElement>('[aria-label="Name"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(root.querySelector('[data-testid="page"]')?.textContent).toBe('first')

    // A page deeper than one level shows the arrow and its own name; the arrow goes up one level.
    click(button('Deeper')!)
    expect(button('Storage')).toBeUndefined()
    expect(root.querySelector('[data-panel-title]')?.textContent).toBe('Choose a folder')
    click(button('Back')!)
    expect(root.querySelector('[data-testid="page"]')?.textContent).toBe('Add a mount')
    expect(header().textContent).toBe('StorageAdd a mount')
    dispose()
  })

  it('activating a tab reports the id; the host stays controlled', () => {
    const { root, activeId, dispose } = renderZone()
    click([...root.querySelectorAll('[role="tab"]')][1]!)
    expect(activeId()).toBe('two')
    dispose()
  })

  it('renders a descriptor indicator on its tab, active or not, and clears it at zero', () => {
    const [count, setCount] = createSignal(2)
    const panels = [
      zonePanel('one'),
      zonePanel('two', {
        indicator: () => count() === 0 ? undefined : {
          count: count(),
          severity: 'error' as const,
          label: `${count()} problems, worst severity error`,
        },
      }),
    ]
    const { root, dispose } = renderZone({ panels })
    // Panel two is INACTIVE (one is active): the badge shows anyway.
    const badgeOf = (id: string) => root.querySelector(`[role="tab"][data-tab-id="${id}"] [data-testid="panel-indicator"]`)
    expect(badgeOf('one')).toBeNull()
    const badge = badgeOf('two')!
    expect(badge).not.toBeNull()
    expect(badge.getAttribute('data-severity')).toBe('error')
    expect(badge.querySelector('[aria-hidden="true"]')!.textContent).toBe('2')
    expect(badge.querySelector('.visually-hidden')!.textContent).toBe('2 problems, worst severity error')

    setCount(120)
    expect(badgeOf('two')!.querySelector('[aria-hidden="true"]')!.textContent).toBe('99+')

    // No problems left: the badge disappears entirely.
    setCount(0)
    expect(badgeOf('two')).toBeNull()
    dispose()
  })

  it('host-owned actions follow the ACTIVE panel and gate on allowedPlacements', () => {
    const run = vi.fn()
    const onFloat = vi.fn()
    const onOpenWindow = vi.fn()
    const panels = [
      zonePanel('one', {
        allowedPlacements: ['rail', 'floating', 'window'],
        headerAction: { label: 'Clear', testId: 'zone-clear', run },
      }),
      zonePanel('two'),
    ]
    const { root, setActiveId, dispose } = renderZone({ panels, onFloat, onOpenWindow })
    expect(root.querySelector('[data-testid="zone-clear"]')).not.toBeNull()
    click(root.querySelector('[data-testid="zone-clear"]')!)
    expect(run).toHaveBeenCalledTimes(1)
    // Placement moves are never always-visible chrome buttons; Float and
    // Move to new window live in the tab's context menu.
    expect(root.querySelector('[data-testid="panel-float-one"]')).toBeNull()
    expect(root.querySelector('[data-testid="panel-popout-one"]')).toBeNull()
    expect(onOpenWindow).not.toHaveBeenCalled()

    // Panel two allows only rail: its active chrome offers no header action.
    setActiveId('two')
    expect(root.querySelector('[data-testid="zone-clear"]')).toBeNull()
    dispose()
  })

  const rightClick = (element: Element, init: MouseEventInit = {}): void => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 30, ...init }))
  }
  const menuItems = (root: Element): readonly Element[] =>
    [...root.querySelectorAll('[data-testid="context-menu"] [data-testid="context-menu-item"]')]
  const invokeItem = (item: Element): void => {
    item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  }

  it('right-clicking a tab offers its placement moves in the styled context menu', () => {
    registerCatalog('de-DE', {
      'shell.chrome.float': '[Schweben]',
      'shell.chrome.moveToNewWindow': '[In eigenes Fenster]',
    })
    const onFloat = vi.fn()
    const onOpenWindow = vi.fn()
    const panels = [
      zonePanel('one', { allowedPlacements: ['rail', 'floating', 'window'] }),
      zonePanel('two'),
    ]
    const { root, dispose } = renderZone({ panels, onFloat, onOpenWindow })
    rightClick(root.querySelector('[role="tab"][data-tab-id="one"]')!)
    const items = menuItems(root)
    expect(items.map((item) => item.getAttribute('data-item-id'))).toEqual(['panel.float', 'panel.openWindow'])
    expect(items.map((item) => item.textContent?.trim())).toEqual(['Float', 'Move to new window'])
    setLocale('de-DE')
    const translatedItems = menuItems(root)
    expect(translatedItems).not.toEqual(items)
    expect(translatedItems.map((item) => item.textContent?.trim())).toEqual(['[Schweben]', '[In eigenes Fenster]'])
    invokeItem(translatedItems[0]!)
    expect(onFloat).toHaveBeenCalledWith('one')
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()

    rightClick(root.querySelector('[role="tab"][data-tab-id="one"]')!)
    invokeItem(menuItems(root)[1]!)
    expect(onOpenWindow).toHaveBeenCalledWith('one')
    dispose()
  })

  it('the context menu targets the right-clicked tab even when inactive', () => {
    const onFloat = vi.fn()
    const panels = [
      zonePanel('one', { allowedPlacements: ['rail', 'floating'] }),
      zonePanel('two', { allowedPlacements: ['rail', 'floating'] }),
    ]
    const { root, activeId, dispose } = renderZone({ panels, onFloat })
    expect(activeId()).toBe('one')
    rightClick(root.querySelector('[role="tab"][data-tab-id="two"]')!)
    invokeItem(menuItems(root)[0]!)
    expect(onFloat).toHaveBeenCalledWith('two')
    dispose()
  })

  it('a tab with no legal placement moves opens no menu and keeps the native event', () => {
    const onFloat = vi.fn()
    const panels = [zonePanel('one', { allowedPlacements: ['rail', 'floating'] }), zonePanel('two')]
    const { root, dispose } = renderZone({ panels, onFloat })
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 30 })
    root.querySelector('[role="tab"][data-tab-id="two"]')!.dispatchEvent(event)
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()
    expect(event.defaultPrevented).toBe(false)
    dispose()
  })

  it('right-clicks inside a panel body never open the placement menu', () => {
    const onFloat = vi.fn()
    const panels = [zonePanel('one', { allowedPlacements: ['rail', 'floating'] }), zonePanel('two')]
    const { root, dispose } = renderZone({ panels, onFloat })
    rightClick(root.querySelector('[data-testid="zone-body-one"]')!)
    expect(root.querySelector('[data-testid="context-menu"]')).toBeNull()
    dispose()
  })

  it('a keyboard contextmenu event without pointer coordinates opens the menu at the tab', () => {
    const onFloat = vi.fn()
    const panels = [zonePanel('one', { allowedPlacements: ['rail', 'floating'] }), zonePanel('two')]
    const { root, dispose } = renderZone({ panels, onFloat })
    rightClick(root.querySelector('[role="tab"][data-tab-id="one"]')!, { clientX: 0, clientY: 0 })
    const items = menuItems(root)
    expect(items.map((item) => item.getAttribute('data-item-id'))).toEqual(['panel.float'])
    invokeItem(items[0]!)
    expect(onFloat).toHaveBeenCalledWith('one')
    dispose()
  })

  function renderSectionedZone(zone: 'right' | 'bottom' = 'right') {
    const upper = [zonePanel('one'), zonePanel('two')]
    const lower = [zonePanel('three', { allowedPlacements: ['rail', 'floating'] })]
    const [activeUpper, setActiveUpper] = createSignal<string | undefined>('one')
    const onSplitChange = vi.fn()
    const onFloat = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <DockZoneHost
        zone={zone}
        ariaLabel="Inspector panels"
        sections={[
          { section: 0, panels: upper, activeId: activeUpper() },
          { section: 1, panels: lower, activeId: 'three' },
        ]}
        split={0.5}
        onSplitChange={onSplitChange}
        onActivate={setActiveUpper}
        onRequestClose={vi.fn()}
        onFloat={onFloat}
      />
    ), root)
    return { root, onSplitChange, onFloat, dispose }
  }

  it('renders two sections as independent tablists with half-specific labels', () => {
    const { root, dispose } = renderSectionedZone()
    const tablists = [...root.querySelectorAll('[role="tablist"]')]
    expect(tablists.map((list) => list.getAttribute('aria-label'))).toEqual([
      'Inspector panels upper section',
      'Inspector panels lower section',
    ])
    expect(root.querySelector('[data-testid="dock-zone-section-right-0"]')).not.toBeNull()
    expect(root.querySelector('[data-testid="dock-zone-section-right-1"]')).not.toBeNull()
    // Each section shows its own active body at the same time.
    const bodyOf = (id: string) => root.querySelector(`[data-testid="zone-body-${id}"]`)!.closest('[role="tabpanel"]')!
    expect(bodyOf('one').hasAttribute('hidden')).toBe(false)
    expect(bodyOf('three').hasAttribute('hidden')).toBe(false)
    dispose()
  })

  it('a later section keeps its DOM while an earlier section hides and returns', () => {
    const upper = { section: 0, panels: [zonePanel('one')], activeId: 'one' }
    const lower = { section: 1, panels: [zonePanel('three')], activeId: 'three' }
    const [sections, setSections] = createSignal([upper, lower])
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <DockZoneHost
        zone="right"
        ariaLabel="Inspector panels"
        sections={sections()}
        split={0.5}
        onSplitChange={vi.fn()}
        onActivate={vi.fn()}
        onRequestClose={vi.fn()}
      />
    ), root)
    const lowerBody = root.querySelector('[data-testid="zone-body-three"]')
    expect(lowerBody).not.toBeNull()

    // Section 0 loses its last visible panel: only section 1 renders, at
    // full size with no divider, and it inherits the zone close button
    // WITHOUT its DOM being recreated.
    setSections([lower])
    expect(root.querySelector('[data-testid="dock-zone-section-right-0"]')).toBeNull()
    expect(root.querySelector('[data-testid="dock-section-divider-right"]')).toBeNull()
    const soleSection = root.querySelector<HTMLElement>('[data-testid="dock-zone-section-right-1"]')!
    expect(soleSection.style.flex).toBe('')
    expect(root.querySelector('[data-testid="dock-zone-close"]')!.closest('[data-testid="dock-zone-section-right-1"]')).not.toBeNull()
    expect(root.querySelector('[data-testid="zone-body-three"]')).toBe(lowerBody)

    // The hidden section returns: both render again and the later section
    // still keeps its original DOM.
    setSections([upper, lower])
    expect(root.querySelector('[data-testid="dock-zone-section-right-0"]')).not.toBeNull()
    expect(root.querySelector('[data-testid="dock-section-divider-right"]')).not.toBeNull()
    expect(root.querySelector('[data-testid="zone-body-three"]')).toBe(lowerBody)
    dispose()
  })

  it('a panel that leaves the zone and returns stays reactive and undisposed while rendered', () => {
    const [value, setValue] = createSignal('first')
    const cleanups: string[] = []
    const returning = zonePanel('two', {
      component: () => {
        onCleanup(() => cleanups.push('two'))
        return <div data-testid="zone-body-two">{value()}</div>
      },
    })
    const one = zonePanel('one')
    const three = zonePanel('three')
    const [panels, setPanels] = createSignal([one, returning])
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <DockZoneHost
        zone="right"
        ariaLabel="Inspector panels"
        sections={[{ section: 0, panels: panels(), activeId: 'two' }]}
        split={0.5}
        onSplitChange={vi.fn()}
        onActivate={vi.fn()}
        onRequestClose={vi.fn()}
      />
    ), root)
    const body = () => root.querySelector('[data-testid="zone-body-two"]')

    // The panel floats away (leaves the zone view): its docked body is
    // evicted and disposed exactly once.
    setPanels([one])
    expect(body()).toBeNull()
    expect(cleanups).toEqual(['two'])

    // It returns (redock): a fresh body renders and stays reactive.
    setPanels([one, returning])
    expect(body()?.textContent).toBe('first')
    setValue('second')
    expect(body()?.textContent).toBe('second')

    // An unrelated membership change must not dispose or freeze the
    // returned body.
    setPanels([one, returning, three])
    expect(cleanups).toEqual(['two'])
    setValue('third')
    expect(body()?.textContent).toBe('third')

    // Unmounting the host disposes every cached body.
    dispose()
    expect(cleanups).toEqual(['two', 'two'])
  })

  it('the divider is a keyboard-operable separator reporting the first section share', () => {
    const { root, onSplitChange, dispose } = renderSectionedZone()
    const divider = root.querySelector<HTMLElement>('[data-testid="dock-section-divider-right"]')!
    expect(divider.getAttribute('role')).toBe('separator')
    expect(divider.getAttribute('tabindex')).toBe('0')
    expect(divider.getAttribute('aria-orientation')).toBe('horizontal')
    expect(divider.getAttribute('aria-valuemin')).toBe('10')
    expect(divider.getAttribute('aria-valuemax')).toBe('90')
    expect(divider.getAttribute('aria-valuenow')).toBe('50')

    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    expect(onSplitChange).toHaveBeenLastCalledWith(expect.closeTo(0.55, 5) as number)
    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    expect(onSplitChange).toHaveBeenLastCalledWith(expect.closeTo(0.45, 5) as number)
    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    expect(onSplitChange).toHaveBeenLastCalledWith(0.1)
    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    expect(onSplitChange).toHaveBeenLastCalledWith(0.9)
    // The zone axis is vertical here: horizontal arrows do nothing.
    onSplitChange.mockClear()
    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    expect(onSplitChange).not.toHaveBeenCalled()
    dispose()
  })

  it('the bottom divider resizes with horizontal arrows', () => {
    const { root, onSplitChange, dispose } = renderSectionedZone('bottom')
    const divider = root.querySelector<HTMLElement>('[data-testid="dock-section-divider-bottom"]')!
    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    expect(onSplitChange).toHaveBeenLastCalledWith(expect.closeTo(0.55, 5) as number)
    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    expect(onSplitChange).toHaveBeenLastCalledWith(expect.closeTo(0.45, 5) as number)
    dispose()
  })

  // Clipping is measured from the tablist's real layout, which the DOM test
  // environment does not compute; stub the strip's and tab titles' boxes and drive
  // the panels-change re-measure path the component uses for content changes.
  function renderClippableZone(
    overrides: Partial<Parameters<typeof DockZoneHost>[0]> = {},
    initialPanels: PanelDescriptor[] = [zonePanel('one'), zonePanel('two')],
  ) {
    const [panels, setPanels] = createSignal(initialPanels)
    const [activeId, setActiveId] = createSignal<string | undefined>('one')
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <DockZoneHost
        zone="right"
        ariaLabel="Inspector panels"
        split={0.5}
        onSplitChange={() => {}}
        onActivate={setActiveId}
        onRequestClose={vi.fn()}
        {...overrides}
        sections={[{ section: 0, panels: panels(), activeId: activeId() }]}
      />
    ), root)
    const tablist = root.querySelector('[role="tablist"]')!
    ;(tablist as HTMLElement).style.padding = '4px'
    const tabs = root.querySelectorAll<HTMLElement>('[role="tab"]')
    let left = 4
    tabs.forEach((tab, index) => {
      const width = 72 + index * 12
      vi.spyOn(tab.querySelector('.tab-title')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, 0, width, 32))
      left += width + 4
    })
    let clientWidth = 100
    Object.defineProperty(tablist, 'clientWidth', { configurable: true, get: () => clientWidth })
    vi.spyOn(tablist, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, clientWidth, 32))
    const remeasure = async (clipped: boolean): Promise<void> => {
      clientWidth = clipped ? 100 : 500
      setPanels((current) => [...current])
      await new Promise<void>((done) => queueMicrotask(() => queueMicrotask(done)))
    }
    const overflowButton = () => root.querySelector<HTMLElement>('[data-testid="dock-zone-overflow-button"]')
    const overflowMenu = () => root.querySelector<HTMLElement>('[data-testid="dock-zone-overflow-menu"]')
    return { root, activeId, remeasure, overflowButton, overflowMenu, dispose }
  }

  it('the all-tabs menu closes when clipping clears and stays closed on reclip', async () => {
    const { remeasure, overflowButton, overflowMenu, dispose } = renderClippableZone()
    await remeasure(true)
    click(overflowButton()!)
    expect(overflowMenu()).not.toBeNull()

    // Widening the zone removes the clip; the menu and button unmount.
    await remeasure(false)
    expect(overflowButton()).toBeNull()
    expect(overflowMenu()).toBeNull()

    // Narrowing again restores the button, but the menu needs a fresh
    // activation; the stale open state must not resurface it.
    await remeasure(true)
    expect(overflowButton()).not.toBeNull()
    expect(overflowMenu()).toBeNull()
    dispose()
  })

  it('keeps clipped tabs in the strip and activates a menu selection', async () => {
    const { root, activeId, remeasure, overflowButton, overflowMenu, dispose } = renderClippableZone()
    await remeasure(true)
    const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs.map((tab) => tab.disabled || tab.hidden)).toEqual([false, false])

    click(overflowButton()!)
    const items = [...overflowMenu()!.querySelectorAll('[role="menuitemradio"]')]
    expect(items.map((item) => item.textContent)).toEqual(['Panel one', 'Panel two'])
    click(items[1]!)
    await new Promise<void>((done) => queueMicrotask(() => queueMicrotask(done)))

    expect(activeId()).toBe('two')
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true'])
    expect(root.querySelector('[data-testid="zone-body-two"]')!.closest('[role="tabpanel"]')!.hasAttribute('hidden')).toBe(false)
    dispose()
  })

  it('surfaces a clipped tab\'s indicator on the all-tabs trigger and its menu entry', async () => {
    registerCatalog('de-DE', {
      'shell.chrome.allTabs': '[Alle Reiter]',
      'shell.chrome.allZoneTabs': '[Reiter in {zone}]',
      'shell.chrome.allZoneTabsWithIndicator': '[Reiter in {zone}; Hinweis {indicator}]',
      'shell.chrome.zoneTabs': '[Menu fur {zone}]',
    })
    const indicator = { count: 3, severity: 'error' as const, label: '3 problems, worst severity error' }
    const { root, remeasure, overflowButton, overflowMenu, dispose } = renderClippableZone({}, [
      zonePanel('one'),
      zonePanel('two', { indicator: () => indicator }),
    ])
    await remeasure(true)
    // Tab two is clipped; its attention moves to the trigger, count and
    // severity intact, and the accessible name carries the same label.
    const badge = overflowButton()!.querySelector('[data-testid="panel-indicator"]')!
    expect(badge.getAttribute('data-severity')).toBe('error')
    expect(badge.textContent).toContain('3')
    expect(overflowButton()!.getAttribute('aria-label')).toBe('All Inspector panels tabs, 3 problems, worst severity error')
    expect(overflowButton()!.getAttribute('data-tooltip-label')).toBe('All tabs')

    click(overflowButton()!)
    const button = overflowButton()!
    const menu = overflowMenu()!
    const entries = [...overflowMenu()!.querySelectorAll('[role="menuitemradio"]')]
    expect(entries[0]!.querySelector('[data-testid="panel-indicator"]')).toBeNull()
    expect(entries[1]!.querySelector('[data-testid="panel-indicator"]')?.getAttribute('data-severity')).toBe('error')
    setLocale('de-DE')
    expect(overflowButton()).toBe(button)
    expect(overflowMenu()).toBe(menu)
    expect(button.getAttribute('aria-label')).toBe('[Reiter in Inspector panels; Hinweis 3 problems, worst severity error]')
    expect(menu.getAttribute('aria-label')).toBe('[Menu fur Inspector panels]')
    click(button)
    expect(button.getAttribute('data-tooltip-label')).toBe('[Alle Reiter]')

    // Widening restores the tab; the trigger (and its badge) unmounts.
    await remeasure(false)
    expect(overflowButton()).toBeNull()
    dispose()
  })

  it('keeps the all-tabs trigger unbadged while every clipped tab is quiet', async () => {
    const { remeasure, overflowButton, dispose } = renderClippableZone({}, [
      zonePanel('one', { indicator: () => ({ count: 2, severity: 'warning' as const, label: '2 problems, worst severity warning' }) }),
      zonePanel('two'),
    ])
    // Panel one stays visible (and active), so its indicator lives on its
    // own tab; the trigger only aggregates tabs the user cannot see.
    await remeasure(true)
    expect(overflowButton()!.querySelector('[data-testid="panel-indicator"]')).toBeNull()
    expect(overflowButton()!.getAttribute('aria-label')).toBe('All Inspector panels tabs')
    dispose()
  })
})

describe('tooltip hover sessions', () => {
  it('swaps strip previews immediately and remembers only a visible, undismissed session during return grace', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    const strip = document.createElement('div')
    strip.dataset['tooltipSession'] = 'tabs'
    strip.setAttribute('data-tooltip-session-return', '')
    const first = document.createElement('button')
    first.dataset['tooltipLabel'] = 'Workflow'
    const second = document.createElement('button')
    second.dataset['tooltipLabel'] = 'Board'
    const outside = document.createElement('button')
    outside.dataset['tooltipLabel'] = 'Other help'
    strip.append(first, second)
    root.append(strip, outside)
    document.body.append(root)
    const controller = new TooltipController(() => 500)
    controller.register({ id: 'dom', resolve: (target) => ({ lines: [(target as { label: string }).label] }) })
    const detach = attachDomTooltips(root, controller)
    const move = (from: HTMLElement, to: HTMLElement) => {
      from.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: to }))
      to.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: from }))
    }
    try {
      move(document.body, first)
      vi.advanceTimersByTime(250)
      move(first, second)
      vi.advanceTimersByTime(249)
      expect(controller.visible).toBeUndefined()
      vi.advanceTimersByTime(1)
      expect(controller.visible?.lines).toEqual(['Board'])
      move(second, first)
      expect(controller.visible?.lines).toEqual(['Workflow'])
      move(first, document.body)
      expect(controller.visible).toBeUndefined()
      vi.advanceTimersByTime(DOM_TOOLTIP_SESSION_GRACE_MS - 1)
      move(document.body, second)
      expect(controller.visible?.lines).toEqual(['Board'])
      move(second, document.body)
      vi.advanceTimersByTime(DOM_TOOLTIP_SESSION_GRACE_MS)
      move(document.body, first)
      expect(controller.visible).toBeUndefined()
      vi.advanceTimersByTime(499)
      expect(controller.visible).toBeUndefined()
      vi.advanceTimersByTime(1)
      expect(controller.visible?.lines).toEqual(['Workflow'])

      // Empty strip space must not prevent immediate hiding at its outer edge.
      move(first, strip)
      move(strip, document.body)
      expect(controller.visible).toBeUndefined()
      move(document.body, first)
      expect(controller.visible?.lines).toEqual(['Workflow'])
      move(first, outside)
      expect(controller.visible).toBeUndefined()
      move(outside, second)
      expect(controller.visible).toBeUndefined()
      move(second, document.body)
      move(document.body, first)
      expect(controller.visible).toBeUndefined()
      vi.advanceTimersByTime(500)
      expect(controller.visible?.lines).toEqual(['Workflow'])

      for (const dismiss of [
        () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
        () => first.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
      ]) {
        move(first, document.body)
        dismiss()
        move(document.body, second)
        expect(controller.visible).toBeUndefined()
        vi.advanceTimersByTime(500)
        expect(controller.visible?.lines).toEqual(['Board'])
        move(second, first)
      }
    } finally { detach() }
  })

  it('keeps keyboard help when the pointer leaves an unrelated canvas without a session', () => {
    const root = document.createElement('div')
    const target = document.createElement('button')
    target.dataset['tooltipLabel'] = 'Search Dinkster'
    const canvas = document.createElement('canvas')
    root.append(target, canvas)
    document.body.append(root)
    const controller = new TooltipController(() => 500)
    controller.register({ id: 'dom', resolve: (target) => ({ lines: [(target as { label: string }).label] }) })
    const detach = attachDomTooltips(root, controller)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    target.focus()
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab' }))
    expect(controller.visible?.lines).toEqual(['Search Dinkster'])

    canvas.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: null }))
    expect(document.activeElement).toBe(target)
    expect(controller.visible?.lines).toEqual(['Search Dinkster'])
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(controller.visible).toBeUndefined()
    detach()
  })

  it('keeps the original delay deadline while moving between adjacent pending targets', () => {
    vi.useFakeTimers()
    const controller = new TooltipController(() => 500)
    controller.register({ id: 'dom', resolve: (target) => ({ lines: [(target as { label: string }).label] }) })
    controller.show({ label: 'Library' }, { x: 0, y: 0 })
    vi.advanceTimersByTime(300)
    controller.showInSession({ label: 'Backends' }, { x: 1, y: 1 })
    vi.advanceTimersByTime(199)
    expect(controller.visible).toBeUndefined()
    vi.advanceTimersByTime(1)
    expect(controller.visible?.lines).toEqual(['Backends'])
  })

  it('shows icon-only activity help immediately even when selected, without changing other hover delays', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <>
      <ActivityBarButton label="Library" accessibleName="Library" tooltip="Browse saved workflows" pressed={true} onActivate={() => {}} />
      <ActivityBarButton label="Pack" accessibleName="Pack" tooltip="Pack" pressed={false} onActivate={() => {}} />
      <button data-tooltip-label="Delayed help">Other control</button>
    </>, root)
    const [library, pack, other] = [...root.querySelectorAll('button')]
    const controller = new TooltipController(() => 900)
    controller.register({ id: 'dom', resolve: (target) => ({ lines: [(target as { label: string }).label] }) })
    const detach = attachDomTooltips(root, controller)

    expect(library!.getAttribute('aria-label')).toBe('Library')
    expect(library!.textContent).toBe('')
    expect(pack!.querySelector('svg')).not.toBeNull()
    library!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    expect(controller.visible?.lines).toEqual(['Library\nBrowse saved workflows'])
    library!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    expect(controller.visible).toBeUndefined()
    library!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))
    library!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    expect(controller.visible?.lines).toEqual(['Library\nBrowse saved workflows'])
    library!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    pack!.focus()
    expect(controller.visible?.lines).toEqual(['Pack'])
    pack!.blur()
    other!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    expect(controller.visible).toBeUndefined()
    vi.advanceTimersByTime(899)
    expect(controller.visible).toBeUndefined()
    vi.advanceTimersByTime(1)
    expect(controller.visible?.lines).toEqual(['Delayed help'])
    detach()
    dispose()
  })

  it('switches immediately without hiding after the first adjacent tooltip appears', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    root.dataset['tooltipSession'] = 'left-rail'
    const first = document.createElement('button')
    first.dataset['tooltipLabel'] = 'Library'
    const second = document.createElement('button')
    second.dataset['tooltipLabel'] = 'Backends'
    root.append(first, second)
    document.body.append(root)
    const controller = new TooltipController(() => 500)
    controller.register({
      id: 'dom',
      resolve: (target) => ({ lines: [(target as { label: string }).label] }),
    })
    const states: (string | undefined)[] = []
    controller.subscribe(() => states.push(controller.visible?.lines[0]))
    const detach = attachDomTooltips(root, controller)

    first.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    vi.advanceTimersByTime(500)
    expect(controller.visible?.lines).toEqual(['Library'])
    first.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: second }))
    second.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: first }))

    expect(controller.visible?.lines).toEqual(['Backends'])
    expect(states).toEqual(['Library', 'Backends'])
    root.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }))
    expect(controller.visible).toBeUndefined()
    detach()
  })

  it('hides a visible tooltip after grace over empty session space', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    root.dataset['tooltipSession'] = 'left-rail'
    const target = document.createElement('button')
    target.dataset['tooltipLabel'] = 'Library'
    root.append(target)
    document.body.append(root)
    const controller = new TooltipController(() => 0)
    controller.register({ id: 'dom', resolve: () => ({ lines: ['Library'] }) })
    const detach = attachDomTooltips(root, controller)

    target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    vi.runOnlyPendingTimers()
    expect(controller.visible?.lines).toEqual(['Library'])
    target.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: root }))
    vi.advanceTimersByTime(DOM_TOOLTIP_SESSION_GRACE_MS - 1)
    expect(controller.visible?.lines).toEqual(['Library'])
    vi.advanceTimersByTime(1)
    expect(controller.visible).toBeUndefined()
    detach()
  })

  it('cancels a pending tooltip immediately over empty session space', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    root.dataset['tooltipSession'] = 'left-rail'
    const target = document.createElement('button')
    target.dataset['tooltipLabel'] = 'Library'
    root.append(target)
    document.body.append(root)
    const controller = new TooltipController(() => 500)
    controller.register({ id: 'dom', resolve: () => ({ lines: ['Library'] }) })
    const detach = attachDomTooltips(root, controller)

    target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    vi.advanceTimersByTime(200)
    target.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: root }))
    vi.advanceTimersByTime(500)

    expect(controller.visible).toBeUndefined()
    detach()
  })

  it('cancels empty-session grace when another target is entered', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    root.dataset['tooltipSession'] = 'left-rail'
    const first = document.createElement('button')
    first.dataset['tooltipLabel'] = 'Library'
    const second = document.createElement('button')
    second.dataset['tooltipLabel'] = 'Backends'
    root.append(first, second)
    document.body.append(root)
    const controller = new TooltipController(() => 0)
    controller.register({
      id: 'dom',
      resolve: (target) => ({ lines: [(target as { label: string }).label] }),
    })
    const states: (string | undefined)[] = []
    controller.subscribe(() => states.push(controller.visible?.lines[0]))
    const detach = attachDomTooltips(root, controller)

    first.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    vi.runOnlyPendingTimers()
    first.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: root }))
    vi.advanceTimersByTime(DOM_TOOLTIP_SESSION_GRACE_MS - 1)
    second.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: root }))
    vi.advanceTimersByTime(DOM_TOOLTIP_SESSION_GRACE_MS)

    expect(controller.visible?.lines).toEqual(['Backends'])
    expect(states).toEqual(['Library', 'Backends'])
    detach()
  })

  it('hides immediately when a target exits the session boundary', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    root.dataset['tooltipSession'] = 'left-rail'
    const target = document.createElement('button')
    target.dataset['tooltipLabel'] = 'Library'
    root.append(target)
    document.body.append(root)
    const controller = new TooltipController(() => 0)
    controller.register({ id: 'dom', resolve: () => ({ lines: ['Library'] }) })
    const detach = attachDomTooltips(root, controller)

    target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    vi.runOnlyPendingTimers()
    target.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }))

    expect(controller.visible).toBeUndefined()
    vi.advanceTimersByTime(DOM_TOOLTIP_SESSION_GRACE_MS)
    expect(controller.visible).toBeUndefined()
    detach()
  })

})

describe('stateful tooltip labels', () => {
  const labelController = () => {
    const controller = new TooltipController(() => 0)
    controller.register({ id: 'dom', resolve: (target) => ({ lines: [(target as { label: string }).label] }) })
    return controller
  }

  it('shows nested chrome help once and restores outer ownership after detaching', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    const identity = document.createElement('div')
    const target = document.createElement('button')
    target.dataset['tooltipLabel'] = 'Unpublished project sources'
    identity.append(target)
    root.append(identity)
    document.body.append(root)
    const outer = labelController()
    const inner = labelController()
    const detachOuter = attachDomTooltips(root, outer)
    const detachInner = attachDomTooltips(identity, inner)
    try {
      target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      vi.runOnlyPendingTimers()
      expect(inner.visible?.lines).toEqual(['Unpublished project sources'])
      expect(outer.visible).toBeUndefined()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      target.focus()
      expect(inner.visible?.lines).toEqual(['Unpublished project sources'])
      expect(outer.visible).toBeUndefined()
      detachInner()
      expect(inner.visible).toBeUndefined()
      target.blur()
      target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      vi.runOnlyPendingTimers()
      expect(outer.visible?.lines).toEqual(['Unpublished project sources'])
    } finally { detachInner(); detachOuter(); vi.useRealTimers() }
  })

  it('shows hover-only help on rest, dismisses it on press, and never restores it from focus', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    const plot = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    plot.setAttribute('tabindex', '0')
    plot.dataset['tooltipLabel'] = 'Double-click to add a point'
    plot.dataset['tooltipTrigger'] = 'hover'
    root.append(plot)
    document.body.append(root)
    const controller = labelController()
    const detach = attachDomTooltips(root, controller)
    try {
      plot.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      vi.runOnlyPendingTimers()
      expect(controller.visible?.lines).toEqual(['Double-click to add a point'])
      plot.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      plot.focus()
      plot.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      expect(controller.visible).toBeUndefined()
      plot.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }))
      plot.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body }))
      vi.runOnlyPendingTimers()
      expect(controller.visible?.lines).toEqual(['Double-click to add a point'])
      plot.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }))
      expect(controller.visible).toBeUndefined()
    } finally { detach(); vi.useRealTimers() }
  })

  it('re-reads the label when the shown control rewrites it after activation', async () => {
    const root = document.createElement('div')
    const toggle = document.createElement('button')
    toggle.dataset['tooltipLabel'] = 'Hide minimap'
    root.append(toggle)
    document.body.append(root)
    const controller = labelController()
    const detach = attachDomTooltips(root, controller)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    toggle.focus()
    expect(controller.visible?.lines).toEqual(['Hide minimap'])
    toggle.dataset['tooltipLabel'] = 'Show minimap'
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(controller.visible?.lines).toEqual(['Show minimap'])
    detach()
  })

  it('hides the tooltip when the shown control drops its label', async () => {
    const root = document.createElement('div')
    const toggle = document.createElement('button')
    toggle.dataset['tooltipLabel'] = 'Assets'
    root.append(toggle)
    document.body.append(root)
    const controller = labelController()
    const detach = attachDomTooltips(root, controller)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    toggle.focus()
    expect(controller.visible?.lines).toEqual(['Assets'])
    delete toggle.dataset['tooltipLabel']
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(controller.visible).toBeUndefined()
    detach()
  })

  it('hides the tooltip when the shown control is removed from the DOM', async () => {
    const root = document.createElement('div')
    const toggle = document.createElement('button')
    toggle.dataset['tooltipLabel'] = 'Assets'
    root.append(toggle)
    document.body.append(root)
    const controller = labelController()
    const detach = attachDomTooltips(root, controller)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    toggle.focus()
    expect(controller.visible?.lines).toEqual(['Assets'])
    toggle.remove() // no attribute mutation: only the tree watch sees this
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(controller.visible).toBeUndefined()
    detach()
  })

  it('ignores label changes once the control is neither hovered nor focused', async () => {
    const root = document.createElement('div')
    const toggle = document.createElement('button')
    toggle.dataset['tooltipLabel'] = 'Hide minimap'
    root.append(toggle)
    document.body.append(root)
    const controller = labelController()
    const detach = attachDomTooltips(root, controller)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    toggle.focus()
    expect(controller.visible?.lines).toEqual(['Hide minimap'])
    toggle.blur()
    toggle.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    expect(controller.visible).toBeUndefined()
    toggle.dataset['tooltipLabel'] = 'Show minimap'
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(controller.visible).toBeUndefined()
    detach()
  })
})
