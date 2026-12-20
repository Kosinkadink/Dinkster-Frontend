
import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CollectionEntry, CollectionPage, CollectionPageRequest, CollectionSource } from '@dinkster/core'
import { asConnectionId, registerCatalog, setLocale } from '@dinkster/core'
import { DinksterConnection, RequestFailure } from '@dinkster/client'
import { CollectionPanel } from '../src/CollectionPanel.js'
import { mountAssetSource } from '../src/asset-browser/mountAssetSource.js'
import { assetCollectionSource } from '../src/asset-browser/collection-adapter.js'
import chinese from '../src/locales/zh.json'

const folder = (path: string): CollectionEntry => ({ id: `folder:${path}`, title: path.split('/').at(-1)!, folder: { path } })
const file = (id: string): CollectionEntry => ({ id, title: `${id}.png`, ref: { id } })

const settle = async (): Promise<void> => {
  await vi.waitFor(() => expect(document.querySelector('[data-testid="collection-search"]')?.getAttribute('aria-busy')).toBe('false'))
}

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  setLocale('en')
})

describe('CollectionPanel folder navigation', () => {
  it('ignores obsolete partial answers after replacing a source with the same id', async () => {
    let request!: CollectionPageRequest
    let finish!: (page: CollectionPage) => void
    const [source, setSource] = createSignal<CollectionSource>({ id: 'blueprints', label: 'Blueprints',
      page: (next) => { request = next; return new Promise((resolve) => { finish = resolve }) },
    })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <CollectionPanel sources={[source()]} />, root)
    try {
      await vi.waitFor(() => expect(request).toBeDefined())
      request.onPage?.({ items: [file('known')] })
      await vi.waitFor(() => expect(root.querySelector('[data-entry="known"]')).not.toBeNull())
      expect(root.querySelector('[data-testid="collection-total"]')).toBeNull()
      setSource({ id: 'blueprints', label: 'Blueprints', page: async () => ({ items: [file('current')] }) })
      await vi.waitFor(() => expect(root.querySelector('[data-entry="current"]')).not.toBeNull())
      expect(request.signal?.aborted).toBe(true)
      request.onPage?.({ items: [file('obsolete')] })
      finish({ items: [file('obsolete-final')] })
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect([...root.querySelectorAll('[data-entry]')].map((row) => row.getAttribute('data-entry'))).toEqual(['current'])
    } finally { dispose() }
  })

  it('shows finished-list controls only with entries, retaining search for no matches', async () => {
    const [tick, refresh] = createSignal(0)
    const [allowed, setAllowed] = createSignal(true)
    let records: CollectionEntry[] = []
    const source: CollectionSource = {
      id: 'runs', label: 'Runs',
      page: async ({ query }) => ({ owner: 'machine-a', items: records.filter((entry) => entry.title.includes(query)) }),
    }
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <CollectionPanel sources={[source]} listOnly populatedTitle="Finished"
      refreshTick={tick} sourceActions={[{ sourceId: 'runs', id: 'clear', label: 'Clear finished', visible: (owner) => owner === 'machine-a' && allowed() }]}
      renderState={(state) => state.kind === 'empty' ? <p>No runs yet</p> : undefined} />, root)
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('No runs yet'))
      expect(root.querySelector('h3')).toBeNull()
      expect(root.querySelector('[data-testid="collection-search"]')).toBeNull()
      expect(root.querySelector('[data-testid="collection-source-action"]')).toBeNull()
      records = [file('gradient')]
      refresh(1)
      await vi.waitFor(() => expect(root.querySelector('[data-entry="gradient"]')).not.toBeNull())
      expect(root.querySelector('h3')?.textContent).toBe('Finished')
      expect(root.querySelector('[data-testid="collection-source-action"]')?.textContent).toBe('Clear finished')
      setAllowed(false)
      expect(root.querySelector('[data-testid="collection-source-action"]')).toBeNull()
      setAllowed(true)
      expect(root.querySelector('[data-testid="collection-source-action"]')?.textContent).toBe('Clear finished')
      const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
      search.value = 'missing'
      search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(root.querySelector('[data-collection-state="no-match"]')).not.toBeNull())
      expect(root.querySelector('[data-testid="collection-search"]')).toBe(search)
      expect(root.querySelector('h3')?.textContent).toBe('Finished')
      expect(root.textContent).not.toContain('No runs yet')
      search.value = ''
      search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(root.querySelector('[data-entry="gradient"]')).not.toBeNull())
      records = []
      refresh(2)
      await vi.waitFor(() => expect(root.textContent).toContain('No runs yet'))
      expect(root.querySelector('h3')).toBeNull()
      expect(root.querySelector('[data-testid="collection-search"]')).toBeNull()
      expect(root.querySelector('[data-testid="collection-source-action"]')).toBeNull()
    } finally { dispose() }
  })

  it('filters from its canvas row without picking old results during a pending search', async () => {
    const root = document.createElement('div'); document.body.append(root)
    const picked = vi.fn()
    const [query, setQuery] = createSignal('')
    const [input, setInput] = createSignal<HTMLInputElement>()
    let finish!: () => void
    const source: CollectionSource = {
      id: 'output', label: 'Output', page: async (request) => {
        if (request.query !== '') await new Promise<void>((resolve) => { finish = resolve })
        return { items: [file(request.query === '' ? 'old' : 'match')], total: 1 }
      },
    }
    const dispose = render(() => <>
      <input ref={setInput} value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
      <CollectionPanel sources={[{ id: 'other', label: 'Other', page: async () => ({ items: [file('wrong-scope')] }) }, source]}
        initialSourceId="output" search={{ query, input }} pick={{ pickable: () => true, onPick: picked }} />
    </>, root)
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('old.png'))
      expect(root.textContent).not.toContain('wrong-scope')
      expect(root.querySelector('[data-testid="collection-search"]')).toBeNull()
      const field = input()!
      expect(field.getAttribute('role')).toBe('combobox')
      field.value = 'match'; field.dispatchEvent(new InputEvent('input', { bubbles: true }))
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      expect(root.querySelector('[data-testid="collection-entry"]')).toBeNull()
      expect(picked).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      finish()
      await vi.waitFor(() => expect(root.textContent).toContain('match.png'))
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      expect(picked).toHaveBeenCalledOnce()
      expect(picked.mock.calls[0]![0].id).toBe('match')
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(field.value).toBe('')
    } finally { dispose() }
  })

  it('shows loading for a new source after an empty result and retains rows during refresh', async () => {
    vi.useFakeTimers()
    const [refresh, setRefresh] = createSignal(0)
    let finish!: (page: CollectionPage) => void
    const sources: CollectionSource[] = [
      { id: 'empty', label: 'Empty', page: async () => ({ items: [] }) },
      { id: 'files', label: 'Files', page: () => new Promise((resolve) => { finish = resolve }) },
    ]
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <CollectionPanel sources={sources} refreshTick={refresh} />, root)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(root.querySelector('[data-collection-state="empty"]')).not.toBeNull()
      root.querySelector<HTMLButtonElement>('[data-source="files"]')!.click()
      await vi.advanceTimersByTimeAsync(200)
      expect(root.querySelector('[data-collection-state="loading"]')).not.toBeNull()
      finish({ items: [file('portrait')] })
      await vi.advanceTimersByTimeAsync(300)
      expect(root.querySelector('[data-entry="portrait"]')).not.toBeNull()
      setRefresh(1)
      await vi.advanceTimersByTimeAsync(200)
      expect(root.querySelector('[data-entry="portrait"]')).not.toBeNull()
      expect(root.querySelector('[data-collection-state="loading"]')).toBeNull()
      finish({ items: [file('landscape')] })
      await vi.advanceTimersByTimeAsync(0)
      expect(root.querySelector('[data-entry="landscape"]')).not.toBeNull()
      expect(root.querySelector('[data-entry="portrait"]')).toBeNull()
      root.querySelector<HTMLButtonElement>('[data-source="empty"]')!.click()
      expect(root.querySelector('[data-entry="landscape"]')).toBeNull()
      expect(root.querySelector('[data-collection-state="empty"]')).not.toBeNull()
      root.querySelector<HTMLButtonElement>('[data-source="files"]')!.click()
      const row = root.querySelector('[data-entry="landscape"]')
      expect(row).not.toBeNull()
      expect(root.querySelector('.collection-content')?.getAttribute('data-arrival')).toBe('none')
      await vi.advanceTimersByTimeAsync(500)
      expect(root.querySelector('[data-collection-state="loading"]')).toBeNull()
      finish({ items: [file('landscape')] })
      await vi.advanceTimersByTimeAsync(0)
      expect(root.querySelector('[data-entry="landscape"]')).toBe(row)
    } finally {
      dispose()
      vi.useRealTimers()
    }
  })

  it('shows one host toolbar action bound to the selected source', async () => {
    const sources: CollectionSource[] = ['first', 'second'].map((id) => ({
      id, label: id, page: async () => ({ items: [file(id)], total: 1 }),
    }))
    const activated: string[] = []
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <CollectionPanel sources={sources}
      toolbarActions={(id) => <button data-testid="host-action" onClick={() => activated.push(id)}>{id}</button>} />, root)
    try {
      await vi.waitFor(() => expect(root.querySelectorAll('.collection-title')).toHaveLength(1))
      expect(root.querySelectorAll('[data-testid="host-action"]')).toHaveLength(1)
      root.querySelector<HTMLButtonElement>('[data-testid="host-action"]')!.click()
      root.querySelector<HTMLButtonElement>('[data-source="second"]')!.click()
      await vi.waitFor(() => expect(root.querySelector('[data-testid="host-action"]')?.textContent).toBe('second'))
      expect(root.querySelectorAll('[data-testid="host-action"]')).toHaveLength(1)
      root.querySelector<HTMLButtonElement>('[data-testid="host-action"]')!.click()
      expect(activated).toEqual(['first', 'second'])
    } finally { dispose() }
  })

  it('keeps selected mount scope and order through scroll pages and explicit shallow search', async () => {
    const requests: URL[] = []
    const connection = new DinksterConnection({
      id: asConnectionId('native'), baseUrl: 'http://native', clientId: 'test',
      fetchFn: async (url) => {
        const request = new URL(url); requests.push(request)
        const name = request.searchParams.has('cursor') ? 'older.bin' : 'newer.bin'
        return new Response(JSON.stringify({
          entries: [{ name, virtualPath: `mounts/output/folder/${name}`, digest: 'blake3:a', size: 7, mediaType: 'application/octet-stream' }],
          ...(request.searchParams.has('cursor') ? {} : { cursor: 'next' }), total: 2,
        }))
      },
    })
    const all = assetCollectionSource(mountAssetSource(connection, ['input', 'output']))
    const one = assetCollectionSource(mountAssetSource(connection, 'output'))
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <CollectionPanel sources={[{ ...all, page: (request) => all.page({ ...request, sort: 'newest', recursive: true }) },
      { ...one, page: (request) => one.page({ ...request, sort: 'name', recursive: false }) }]} pagination="scroll" />, root)
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('newer.bin'))
      expect(requests[0]!.pathname).toBe('/api/mounts/entries')
      expect(requests[0]!.searchParams.getAll('mount')).toEqual(['input', 'output'])
      expect(requests[0]!.searchParams.get('sort')).toBe('newest')
      expect(requests[0]!.searchParams.get('recursive')).toBe('true')
      const viewport = root.querySelector<HTMLElement>('[data-testid="collection-items"]')!
      Object.defineProperties(viewport, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } })
      viewport.scrollTop = 800; viewport.dispatchEvent(new Event('scroll'))
      await vi.waitFor(() => expect([...root.querySelectorAll('.collection-title')].map((row) => row.textContent)).toEqual(['newer.bin', 'older.bin']))
      expect(requests.at(-1)!.searchParams.getAll('mount')).toEqual(['input', 'output'])
      root.querySelector<HTMLButtonElement>('[data-source="mount:output"]')!.click()
      await settle()
      expect(viewport.scrollTop).toBe(0)
      const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
      search.value = 'newer'; search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(requests.at(-1)!.searchParams.get('q')).toBe('newer'))
      expect(requests.at(-1)!.pathname).toBe('/api/mounts/output/entries')
      expect(requests.at(-1)!.searchParams.getAll('mount')).toEqual([])
      expect(requests.at(-1)!.searchParams.get('recursive')).toBe('false')
      expect(requests.at(-1)!.searchParams.get('sort')).toBe('name')
      expect(requests.at(-1)!.searchParams.has('cursor')).toBe(false)
    } finally { dispose() }
  })

  it.each(['collection-items', 'collection-panel'])('continues a scroll page once from %s and discards it when the search changes', async (scrollSurface) => {
    let finish!: () => void
    const requests: CollectionPageRequest[] = []
    const source: CollectionSource = {
      id: 'mounts', label: 'All mounts',
      page: async (request) => {
        requests.push(request)
        if (request.query === 'new') return { items: [file('new-match')], total: 1 }
        if (request.cursor) {
          await new Promise<void>((resolve) => { finish = resolve })
          if (request.cursor === 'next') return { items: [file('continued')], cursor: 'last', total: 62 }
          return { items: [file('obsolete-continuation')], total: 61 }
        }
        return { items: Array.from({ length: request.limit }, (_, index) => file(`original-${index}`)), cursor: 'next', total: 62 }
      },
    }
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <CollectionPanel sources={[source]} pageSize={60} pagination="scroll" />, root)
    try {
      await vi.waitFor(() => expect(root.querySelectorAll('[data-entry]')).toHaveLength(60))
      expect(root.querySelector('[data-testid="collection-more"]')).toBeNull()
      const viewport = root.querySelector<HTMLElement>(`[data-testid="${scrollSurface}"]`)!
      Object.defineProperties(viewport, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } })
      viewport.scrollTop = 800
      viewport.dispatchEvent(new Event('scroll'))
      viewport.dispatchEvent(new Event('scroll'))
      await vi.waitFor(() => expect(requests.filter((request) => request.cursor === 'next')).toHaveLength(1))
      finish()
      await vi.waitFor(() => expect(root.textContent).toContain('continued.png'))
      expect(root.querySelectorAll('[data-entry]')).toHaveLength(61)
      viewport.dispatchEvent(new Event('scroll'))
      await vi.waitFor(() => expect(requests.at(-1)?.cursor).toBe('last'))
      const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
      search.value = 'new'
      search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      finish()
      await vi.waitFor(() => expect(root.textContent).toContain('new-match.png'))
      expect(root.textContent).not.toContain('obsolete-continuation')
      expect(root.querySelectorAll('[data-entry]')).toHaveLength(1)
      expect(requests.at(-1)?.cursor).toBeUndefined()
    } finally { dispose() }
  })

  it('lets confirming choosers inspect a row before committing it by double-click or Enter', async () => {
    const entries = [{ id: 'a', title: 'Garden', description: 'A garden study' }, { id: 'b', title: 'Ocean', description: 'An ocean study' }]
    const source: CollectionSource = { id: 'blueprints', label: 'Blueprints', page: async () => ({ items: entries }) }
    const [chosen, setChosen] = createSignal('')
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <>
      <CollectionPanel sources={[source]} pick={{ confirm: true, pickable: () => true, onPick: (entry) => setChosen((previous) => `${previous}${entry.title};`) }}
        detailRail={(entry) => <aside>{entry()?.description}</aside>} />
      <output>{chosen()}</output>
    </>, root)
    await vi.waitFor(() => expect(root.querySelector('[data-entry="a"]')).not.toBeNull())
    const garden = root.querySelector<HTMLElement>('[data-entry="a"]')!
    garden.click()
    expect(root.querySelector('aside')?.textContent).toBe('A garden study')
    expect(root.querySelector('output')?.textContent).toBe('')
    garden.click()
    garden.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(root.querySelector('output')?.textContent).toBe('Garden;')
    const ocean = root.querySelector<HTMLElement>('[data-entry="b"]')!
    ocean.click()
    ocean.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(root.querySelector('aside')?.textContent).toBe('An ocean study')
    expect(root.querySelector('output')?.textContent).toBe('Garden;Ocean;')
    unmount()
  })

  it('shows kind labels only for mixed results and a count only while more matches remain', async () => {
    const source: CollectionSource = {
      id: 'choices', label: 'Choices',
      page: async (request) => request.query === '' && request.cursor === undefined
        ? { items: [{ ...file('saved'), kind: 'workflow', badges: ['review'] }, { ...file('pack'), kind: 'blueprint' }], total: 3, cursor: 'last' }
        : { items: [{ ...file('last'), kind: 'workflow', badges: ['review'] }], ...(request.query === '' ? { total: 3 } : {}) },
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <CollectionPanel sources={[source]} />, root)
    await vi.waitFor(() => expect(root.querySelector('[data-entry="saved"]')).not.toBeNull())
    expect(root.querySelector('[data-entry="saved"] [data-badge="workflow"]')).not.toBeNull()
    expect(root.querySelector('[data-entry="pack"] [data-badge="blueprint"]')).not.toBeNull()
    expect(root.querySelector('[data-testid="collection-total"]')?.textContent).toBe('Showing 2 of 3')
    root.querySelector<HTMLButtonElement>('[data-testid="collection-more"]')!.click()
    await vi.waitFor(() => expect(root.querySelector('[data-entry="last"]')).not.toBeNull())
    expect(root.querySelector('[data-testid="collection-total"]')).toBeNull()
    const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
    search.value = 'workflow'
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await settle()
    expect(root.querySelector('[data-entry="saved"]')).toBeNull()
    expect(root.querySelector('[data-badge="workflow"]')).toBeNull()
    expect(root.querySelector('[data-badge="review"]')).not.toBeNull()
    expect(root.querySelector('[data-testid="collection-total"]')).toBeNull()
    unmount()
  })

  it('keeps recovery inside one error banner and retains rows only for a failed reload of that list', async () => {
    let failed = true
    let complete = false
    let status = 503
    let reads = 0
    const [label, setLabel] = createSignal('Runs')
    const [tick, refresh] = createSignal(0)
    const [recursive, setRecursive] = createSignal(true)
    const [sort, setSort] = createSignal<CollectionPageRequest['sort']>('newest')
    const source: CollectionSource = {
      id: 'runs', get label() { return label() },
      page: async () => {
        reads++
        if (failed) throw new RequestFailure('GET', '/api/runs', status, 'private engine failure')
        if (complete) return { items: [file('complete')], total: 1 }
        return { items: [file('first')], total: 3, cursor: 'more' }
      },
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <CollectionPanel sources={[source]} refreshTick={tick} recursive={recursive()} sort={sort()}
      sourceActions={[{ sourceId: 'runs', id: 'clear', label: 'Clear finished' }]}
      renderState={() => <p>Custom empty state</p>} />, root)
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull())
    const banner = root.querySelector('[role="alert"]')!
    expect(banner.textContent).toContain('Could not load runs')
    expect(root.textContent).not.toContain('private engine failure')
    expect(banner.querySelector('[data-testid="collection-retry"]')).not.toBeNull()
    expect(banner.querySelector('[aria-label="Dismiss error"]')).toBeNull()
    const initialReads = reads
    setLabel('Archived runs')
    expect(banner.textContent).toContain('Could not load archived runs')
    setLocale('zh')
    expect(banner.textContent).toContain(chinese['collection.state.failed'].replace('{source}', 'archived runs'))
    expect(reads).toBe(initialReads)
    setLocale('en')
    expect(root.querySelector('[data-testid="collection-source"]')).toBeNull()
    for (const id of ['collection-search', 'collection-mode', 'collection-source-action', 'collection-total']) {
      expect(root.querySelector(`[data-testid="${id}"]`)).toBeNull()
    }
    failed = false
    root.querySelector<HTMLButtonElement>('[data-testid="collection-retry"]')!.click()
    await vi.waitFor(() => expect(root.querySelector('[data-entry="first"]')).not.toBeNull())
    expect(root.querySelector('[data-testid="collection-total"]')?.textContent).toBe('Showing 1 of 3')
    failed = true
    refresh(1)
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull())
    expect(root.querySelector('[data-entry="first"]')).not.toBeNull()
    const retainedReads = reads
    setLocale('zh')
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(chinese['collection.state.failed'].replace('{source}', 'archived runs'))
    expect(root.querySelector('[data-entry="first"]')).not.toBeNull()
    expect(reads).toBe(retainedReads)
    setLocale('en')
    expect(root.querySelector('[data-testid="collection-search"]')).not.toBeNull()
    expect(root.querySelector('[data-testid="collection-source-action"]')).not.toBeNull()
    expect(root.querySelector('[role="alert"] [aria-label="Dismiss error"]')).toBeNull()
    for (const changeScope of [() => setRecursive(false), () => setSort('name')]) {
      changeScope()
      await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull())
      expect(root.querySelector('[data-entry="first"]')).toBeNull()
      failed = false
      root.querySelector<HTMLButtonElement>('[data-testid="collection-retry"]')!.click()
      await vi.waitFor(() => expect(root.querySelector('[data-entry="first"]')).not.toBeNull())
      failed = true
    }
    const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
    search.value = 'different list'
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull())
    expect(root.querySelector('[data-entry="first"]')).toBeNull()
    failed = false
    complete = true
    root.querySelector<HTMLButtonElement>('[data-testid="collection-retry"]')!.click()
    await vi.waitFor(() => expect(root.querySelector('[data-entry="complete"]')).not.toBeNull())
    expect(root.querySelector('[data-testid="collection-total"]')).toBeNull()
    failed = true
    status = 403
    refresh(2)
    await vi.waitFor(() => expect(root.querySelector('.dinkster-panel-message-copy')?.firstChild?.textContent).toBe('You do not have access.'))
    expect(root.querySelector('[data-testid="collection-retry"]')).toBeNull()
    expect(root.querySelector('[data-entry="complete"]')).not.toBeNull()
    expect(root.textContent).not.toContain('private engine failure')
    unmount()
  })

  it('updates mounted host chrome without refetching or translating collection data', async () => {
    registerCatalog('de-DE', {
      'collection.action.hideRuns': '[Laufe ausblenden]',
      'collection.action.loadMore': '[Mehr laden]',
      'collection.action.removeFilter': '[Filter {filter} entfernen]',
      'collection.description.error': '[{source} konnte nicht geladen werden]',
      'collection.filter.active': '[Aktive Filter]',
      'collection.filter.all': '[Alle {filter}]',
      'collection.filter.title': '[Filter DE]',
      'collection.folder.ariaLabel': '[Ordner]',
      'collection.folder.root': '[wurzel]',
      'collection.group.collapse': '[{count} gruppierte Laufe einklappen]',
      'collection.group.runsIn': '[Laufe in {title}]',
      'collection.mode.grid': '[Rasteransicht]',
      'collection.result.ariaLabel': '[Ergebnisse fur {source}]',
      'collection.result.count': '[{count, plural, one {# Eintrag} other {# Eintrage}} in {source}]',
      'collection.result.total': '[{count} von {total}]',
      'collection.search.label': '[Sammlung durchsuchen]',
      'collection.search.placeholder': '[Sammlung durchsuchen...]',
      'collection.source.ariaLabel': '[Quelle DE]',
    })
    const page = vi.fn(async (request: CollectionPageRequest) => {
      if (request.query === 'failure') throw new RequestFailure('GET', '/api/assets', 503, 'RAW backend refusal')
      return {
        items: [{
          id: 'RAW-group',
          title: 'RAW grouped entry',
          badges: ['RAW badge'],
          details: [{ label: 'RAW fact', text: 'RAW value' }],
          actions: [{ id: 'delete', label: 'RAW delete action' }],
          children: [{ id: 'RAW-child', title: 'RAW child entry' }],
        }],
        cursor: 'RAW-cursor',
        total: 4,
      }
    })
    const source: CollectionSource = {
      id: 'RAW-source-id',
      label: 'RAW Source',
      folders: true,
      filters: [{ id: 'kind', label: 'RAW Kind', options: () => [{ value: 'RAW-image', label: 'RAW Image' }] }],
      page,
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <CollectionPanel
      sources={[source, { id: 'other', label: 'Other collection', page: async () => ({ items: [] }) }]}
      variant="select"
      searchPriority="primary"
      initialFilters={{ kind: 'RAW-image' }}
    />, root)
    await vi.waitFor(() => expect(root.querySelector('[data-entry="RAW-group"]')).not.toBeNull())

    const filters = root.querySelector<HTMLDetailsElement>('[data-surface="collection-filters"]')!
    filters.open = true
    filters.dispatchEvent(new Event('toggle'))
    const group = root.querySelector<HTMLElement>('[data-entry="RAW-group"]')!
    group.click()
    const disclosure = root.querySelector<HTMLButtonElement>('[data-testid="collection-expand"]')!
    disclosure.click()
    const action = root.querySelector<HTMLButtonElement>('[data-action="delete"]')!
    action.click()
    const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
    const requestsBeforeLocale = page.mock.calls.length

    setLocale('de-DE')

    expect(search.getAttribute('aria-label')).toBe('[Sammlung durchsuchen]')
    expect(search.placeholder).toBe('[Sammlung durchsuchen...]')
    expect(search.value).toBe('')
    expect(root.querySelector('[data-testid="collection-active-filters"]')?.getAttribute('aria-label')).toBe('[Aktive Filter]')
    expect(root.querySelector('.collection-active-filter')?.getAttribute('aria-label')).toBe('[Filter RAW Kind entfernen]')
    expect(filters.open).toBe(true)
    expect(filters.querySelector('summary')?.textContent).toBe('[Filter DE]')
    expect(root.querySelector('[data-testid="collection-source-select"]')?.getAttribute('aria-label')).toBe('[Quelle DE]')
    expect(root.querySelector('[data-testid="collection-source-select"]')?.textContent).toContain('RAW Source')
    expect(root.querySelector('[data-testid="collection-mode"]')?.getAttribute('aria-label')).toBe('[Rasteransicht]')
    expect(root.querySelector('[data-testid="collection-folders"]')?.getAttribute('aria-label')).toBe('[Ordner]')
    expect(root.querySelector('[data-testid="collection-folders"] a')?.textContent).toBe('[wurzel]')
    expect(root.querySelector('[data-testid="collection-items"]')?.getAttribute('aria-label')).toBe('[Ergebnisse fur RAW Source]')
    expect(root.querySelector('.collection-search-description')?.textContent).toBe('[4 Eintrage in RAW Source]')
    expect(root.querySelector('[data-testid="collection-total"]')?.textContent).toBe('[1 von 4]')
    expect(root.querySelector('[data-testid="collection-more"]')?.textContent).toBe('[Mehr laden]')
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(disclosure.getAttribute('aria-label')).toBe('[1 gruppierte Laufe einklappen]')
    expect(disclosure.textContent).toBe('[Laufe ausblenden]')
    expect(action.textContent).toBe('RAW delete action')
    expect(group.getAttribute('aria-selected')).toBe('true')
    expect(root.textContent).toContain('RAW grouped entry')
    expect(root.textContent).toContain('RAW child entry')
    expect(root.textContent).not.toContain('RAW factRAW value')
    expect(page).toHaveBeenCalledTimes(requestsBeforeLocale)

    const filterSelect = root.querySelector<HTMLButtonElement>('[data-testid="collection-filter-kind"]')!
    filterSelect.click()
    expect(document.querySelector('[role="option"][data-option-id=""]')?.textContent).toBe('[Alle raw kind]')
    filterSelect.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    search.value = 'failure'
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await vi.waitFor(() => expect(root.querySelector('[data-collection-state="error"]')?.textContent).toContain('Could not load raw source'))
    expect(root.textContent).not.toContain('RAW backend refusal')
    unmount()
  })

  it('presents primary search with removable active filters and deterministic states', async () => {
    const requests: CollectionPageRequest[] = []
    const source: CollectionSource = {
      id: 'assets',
      label: 'All assets',
      filters: [{ id: 'kind', label: 'Kind', options: () => [{ value: 'media/image', label: 'Images' }] }],
      page: vi.fn(async (request) => {
        requests.push(request)
        if (request.query === 'failure') throw new RequestFailure('GET', '/api/assets', 503, 'catalog unavailable')
        return { items: [] }
      }),
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <CollectionPanel
      sources={[source]}
      searchPriority="primary"
      searchLabel="Search assets"
      searchPlaceholder="Search assets"
      initialFilters={{ kind: 'media/image' }}
    />, root)

    await vi.waitFor(() => expect(root.querySelector('[data-collection-state="no-match"]')).not.toBeNull())
    const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
    expect(search.getAttribute('role')).toBe('combobox')
    expect(search.getAttribute('aria-label')).toBe('Search assets')
    expect(search.getAttribute('aria-controls')).toMatch(/^collection-results-/)
    expect(root.querySelector('.collection-toolbar input, .collection-toolbar button')).toBe(search)
    expect(root.querySelector<HTMLDetailsElement>('[data-surface="collection-filters"]')?.open).toBe(false)
    const filter = root.querySelector<HTMLButtonElement>('.collection-active-filter')!
    expect(filter.textContent).toContain('Kind: Images')
    filter.click()
    await vi.waitFor(() => expect(requests.at(-1)?.filters).toEqual({ kind: '' }))
    await vi.waitFor(() => expect(root.querySelector('[data-collection-state="empty"]')).not.toBeNull())
    expect(root.querySelector('.collection-active-filter')).toBeNull()

    search.value = 'missing'
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await vi.waitFor(() => expect(requests.at(-1)?.query).toBe('missing'))
    await vi.waitFor(() => expect(root.querySelector('[data-collection-state="no-match"]')).not.toBeNull())
    search.value = 'failure'
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await vi.waitFor(() => expect(root.querySelector('[data-collection-state="error"]')?.textContent).toContain('Could not load all assets'))
    unmount()
  })

  it('uses product comboboxes for source and open-vocabulary filters without navigating on list movement', async () => {
    const requests: CollectionPageRequest[] = []
    const makeSource = (id: string): CollectionSource => ({
      id,
      label: id,
      filters: [{ id: 'kind', label: 'Kind', options: () => [{ value: 'image', label: 'Image' }] }],
      page: vi.fn(async (request) => { requests.push(request); return { items: [] } }),
    })
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <CollectionPanel
      sources={[makeSource('input'), makeSource('output')]}
      variant="select"
      initialFilters={{ kind: 'custom' }}
    />, root)
    await settle()

    const source = root.querySelector<HTMLButtonElement>('[data-testid="collection-source-select"]')!
    expect(source.getAttribute('role')).toBe('combobox')
    const toolbarControls = [...root.querySelectorAll('.collection-toolbar input, .collection-toolbar button')]
    expect(toolbarControls.indexOf(source)).toBeLessThan(toolbarControls.indexOf(root.querySelector('[data-testid="collection-search"]')!))
    source.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(requests.at(-1)?.filters).toEqual({ kind: 'custom' })
    source.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect(requests.at(-1)?.filters).toEqual({ kind: 'custom' }))

    const filter = root.querySelector<HTMLButtonElement>('[data-testid="collection-filter-kind"]')!
    expect(filter.textContent).toContain('custom')
    filter.click()
    expect(document.querySelector('[role="option"][data-option-id="custom"]')?.getAttribute('aria-selected')).toBe('true')
    filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(requests.at(-1)?.filters).toEqual({ kind: 'custom' })
    unmount()
  })

  it('enters folders, jumps breadcrumbs, returns to root, scopes search, and resets cursors', async () => {
    const requests: CollectionPageRequest[] = []
    const source: CollectionSource = {
      id: 'mount:input', label: 'input', folders: true,
      page: vi.fn(async (req) => {
        requests.push(req)
        if (req.cursor === 'root-next') return { items: [file('root-page-two')], total: 2 }
        if (req.query !== '') return { items: [file('search-result')], cursor: 'search-next' }
        if (req.folder === 'photos/trips') return { items: [file('trip')] }
        if (req.folder === 'photos') return { items: [folder('photos/trips'), file('photo')], cursor: 'photos-next' }
        return { items: [folder('photos'), file('root-file')], cursor: 'root-next', total: 2 }
      }),
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <CollectionPanel sources={[source]} />, root)
    await settle()
    expect(root.querySelector('[data-testid="collection-total"]')?.textContent).toBe('Showing 1 of 2')
    const rootFile = root.querySelector<HTMLElement>('[data-entry="root-file"]')!
    expect(rootFile.getAttribute('data-tooltip-label')).toBe('root-file.png')
    expect(rootFile.querySelector('.collection-title')?.getAttribute('title')).toBeNull()
    expect(root.querySelector('[data-testid="collection-mode"]')?.getAttribute('data-tooltip-label')).toBe('Grid view')

    root.querySelector<HTMLButtonElement>('[data-testid="collection-more"]')!.click()
    await vi.waitFor(() => expect(requests.at(-1)?.cursor).toBe('root-next'))
    await vi.waitFor(() => expect(root.querySelector('[data-entry="root-page-two"]')).not.toBeNull())
    expect(root.querySelector('[data-testid="collection-total"]')).toBeNull()
    await vi.waitFor(() => expect(root.querySelectorAll('[data-entry="folder:photos"]')).toHaveLength(1))
    root.querySelector<HTMLElement>('[data-entry="folder:photos"]')!.click()
    await vi.waitFor(() => expect(requests.at(-1)?.folder).toBe('photos'))
    expect(requests.at(-1)?.cursor).toBeUndefined()

    await vi.waitFor(() => expect(root.querySelector('[data-entry="folder:photos/trips"]')).not.toBeNull())
    root.querySelector<HTMLElement>('[data-entry="folder:photos/trips"]')!.click()
    await vi.waitFor(() => expect(requests.at(-1)?.folder).toBe('photos/trips'))
    expect(root.querySelector('[aria-current="page"]')?.textContent).toBe('trips')
    const crumb = [...root.querySelectorAll<HTMLAnchorElement>('[data-testid="collection-folders"] a')].find((link) => link.textContent === 'photos')!
    crumb.click()
    await vi.waitFor(() => expect(requests.at(-1)?.folder).toBe('photos'))
    expect(root.querySelector('[aria-label="Back one folder"]')).toBeNull()
    const rootCrumb = [...root.querySelectorAll<HTMLAnchorElement>('[data-testid="collection-folders"] a')].find((link) => link.textContent === 'root')!
    rootCrumb.click()
    await vi.waitFor(() => expect(requests.at(-1)?.folder).toBeUndefined())
    expect(root.querySelector('[aria-current="page"]')?.textContent).toBe('root')

    await vi.waitFor(() => expect(root.querySelector('[data-entry="folder:photos"]')).not.toBeNull())
    root.querySelector<HTMLElement>('[data-entry="folder:photos"]')!.click()
    await vi.waitFor(() => expect(requests.at(-1)?.folder).toBe('photos'))
    const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
    search.value = 'moon'
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await vi.waitFor(() => expect(requests.at(-1)?.query).toBe('moon'))
    const clear = root.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!
    expect(clear.getAttribute('aria-label')).toBe('Clear search')
    clear.focus()
    clear.click()
    await vi.waitFor(() => expect(requests.at(-1)?.query).toBe(''))
    expect(search.value).toBe('')
    await vi.waitFor(() => expect(document.activeElement).toBe(search))

    search.value = 'moon'
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await vi.waitFor(() => expect(requests.at(-1)?.query).toBe('moon'))
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await vi.waitFor(() => expect(requests.at(-1)?.query).toBe(''))
    expect(search.value).toBe('')
    expect(requests.at(-1)?.folder).toBe('photos')
    expect(requests.at(-1)?.cursor).toBeUndefined()

    unmount()
  })

  it('keeps nested initial selection armed until its folder page arrives', async () => {
    const source: CollectionSource = {
      id: 'mount:input', label: 'input', folders: true,
      page: async (req) => req.folder === 'photos'
        ? { items: [file('current')] }
        : { items: [folder('photos')] },
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <CollectionPanel sources={[source]} initialSelection={(entry) => entry.id === 'current'} />, root)
    await settle()
    root.querySelector<HTMLElement>('[data-entry="folder:photos"]')!.click()
    await vi.waitFor(() => expect(root.querySelector('[data-entry="current"]')?.getAttribute('aria-selected')).toBe('true'))
    unmount()
  })

  it('does not restore a nested initial selection after the user keyboard-selects another file', async () => {
    const source: CollectionSource = {
      id: 'mount:input', label: 'input', folders: true,
      page: async (req) => req.folder === 'photos'
        ? { items: [file('current')] }
        : { items: [folder('photos'), file('other')] },
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <CollectionPanel sources={[source]} initialSelection={(entry) => entry.id === 'current'} />, root)
    await settle()
    const folderRow = root.querySelector<HTMLElement>('[data-entry="folder:photos"]')!
    folderRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(root.querySelector('[data-entry="other"]')?.getAttribute('aria-selected')).toBe('true')
    folderRow.click()
    await vi.waitFor(() => expect(root.querySelector('[data-entry="current"]')).not.toBeNull())
    expect(root.querySelector('[data-entry="current"]')?.getAttribute('aria-selected')).toBe('false')
    unmount()
  })
})

describe('CollectionPanel dialogs opened from a row', () => {
  it('keeps presses and Escape inside a row dialog from selecting the row or closing the panel', async () => {
    const source: CollectionSource = { id: 'runs', label: 'Runs', page: async () => ({ items: [file('run')] }) }
    const activate = vi.fn()
    const escape = vi.fn()
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <CollectionPanel sources={[source]} listOnly onActivate={activate} onEscape={escape}
      entryContent={() => <dialog open><button type="button">Details</button></dialog>} />, root)
    try {
      await vi.waitFor(() => expect(root.querySelector('[data-entry="run"]')).not.toBeNull())
      const inside = root.querySelector<HTMLButtonElement>('dialog button')!
      inside.click()
      inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(activate).not.toHaveBeenCalled()
      expect(escape).not.toHaveBeenCalled()
      root.querySelector<HTMLElement>('[data-entry="run"]')!.click()
      expect(activate).toHaveBeenCalledTimes(1)
    } finally {
      dispose()
    }
  })
})
