import { createSignal, createUniqueId, For, Show } from 'solid-js'
import {
  createPageLoad,
  ProductButton,
  ProductRetryButton,
  ProductList,
  ProductListRow,
  ProductPageAnswer,
  ProductPageLoad,
  ProductPageRefreshProblem,
  ProductProjectHeader,
  ProductProjectFacts,
  ProductProjectListHeader,
  ProductProjectRows,
  ProductProjectSection,
  ProductProjectsView,
  ProductReservedControl,
  ProductSection,
  ProductSettingsSection,
  ProductPanelMessage,
  ProductInlineProblem,
  ProductLoading,
  ProductFacts,
  ProductPanel,
  ProductTile,
  ProductTileGrid,
} from '../src/index.js'
import RotateCw from 'lucide-solid/icons/rotate-cw'

function RetryGallery() {
  const page = createPageLoad<string>()
  const [attempts, setAttempts] = createSignal(0)
  const [succeed, setSucceed] = createSignal(false)
  const read = async () => {
    setAttempts((count) => count + 1)
    await new Promise<void>((resolve) => setTimeout(resolve, 1000))
    if (!succeed()) throw new Error('The account could not be read.')
    return 'Account ready'
  }
  return <ProductSection title="Retry a failed read">
    <p class="dinkster-description">The message and action keep their place until the attempt finishes.</p>
    <div class="dinkster-actions">
      <ProductButton onClick={() => { setSucceed(false); void page.load(read) }}>Fail read</ProductButton>
      <ProductButton onClick={() => setSucceed(true)}>Next attempt succeeds</ProductButton>
    </div>
    <ProductPageLoad page={page} read={read} loadingLabel="Loading account">
      {(answer) => <p>{answer}</p>}
    </ProductPageLoad>
    <div class="dinkster-actions">
      <ProductRetryButton iconOnly onClick={() => page.load(read)} pending={page.pending()} />
      <ProductButton icon={RotateCw}>Refresh</ProductButton>
      <ProductButton icon={RotateCw}>Check again</ProductButton>
    </div>
    <p role="status">Attempts: {attempts()}</p>
  </ProductSection>
}

export function PageLoadingGallery(props: { activity: string }) {
  const page = createPageLoad<[string, string]>()
  const [checking, setChecking] = createSignal(false)
  const [checks, setChecks] = createSignal(0)
  const check = async () => {
    setChecking(true)
    setChecks((count) => count + 1)
    await new Promise<void>((resolve) => setTimeout(resolve, 1000))
    setChecking(false)
  }
  let request: () => Promise<[string, string]>
  const read = (delay: number, fail = false, email = 'alex@example.test') => {
    let failNext = fail
    request = () => {
      const failed = failNext
      failNext = false
      return Promise.all([
        new Promise<string>((resolve) =>
          setTimeout(() => resolve('Alex Morgan'), 20),
        ),
        new Promise<string>((resolve, reject) =>
          setTimeout(
            () =>
              failed
                ? reject(new Error('The account could not be read.'))
                : resolve(email),
            delay,
          ),
        ),
      ])
    }
    return page.load(request)
  }
  return (
    <>
      <RetryGallery />
      <ProductSection title="Page loading">
        <p class="dinkster-description">
          The account and its settings arrive together. A quick read has no
          loading sign. Re-reading keeps the last answer visible.
        </p>
        <div class="dinkster-actions">
          <ProductButton onClick={() => void read(80)}>
            Load quickly
          </ProductButton>
          <ProductButton onClick={() => void read(250)}>
            Load briefly
          </ProductButton>
          <ProductButton onClick={() => void read(1000)}>
            Load slowly
          </ProductButton>
          <ProductButton onClick={() => void read(250, true)}>
            Fail to load
          </ProductButton>
          <ProductButton
            onClick={() => void read(1000, false, 'alex@updated.example.test')}
          >
            Refresh account
          </ProductButton>
        </div>
        <div class="dinkster-page-load-example">
          <ProductPageLoad
            page={page}
            read={() => request()}
            loadingLabel="Loading account"
          >
            {(account) => (
              <div class="dinkster-stack">
                <strong>{account[0]}</strong>
                <span>{account[1]}</span>
              </div>
            )}
          </ProductPageLoad>
        </div>
      </ProductSection>
      <p class="dinkster-metadata" role="status">
        {props.activity}
      </p>
      <ProductSection title="Account summary">
        <ProductPageAnswer page={page}>
          {(account) => (
            <p class="dinkster-description">
              {account[0]} uses {account[1]}.
            </p>
          )}
        </ProductPageAnswer>
      </ProductSection>
      <ReservedAnswerGallery />
      <RememberedListGallery />
      <ProductSection title="Independent project sections">
        <ProductProjectSection title="Workflows">
          <Show when={page.value()} fallback={<ProductPanelMessage message={page.error() ? 'Could not read workflows' : 'Reading workflows'} />}>
            <ProductTileGrid size="wide">
              <ProductTile label="Evening study" caption="Evening study" empty={<>Workflow</>} onClick={() => {}} />
              <ProductTile label="Lighting study" caption="Lighting study" empty={<>Workflow</>} onClick={() => {}} />
              <ProductTile label="Material study" caption="Material study" empty={<>Workflow</>} onClick={() => {}} />
            </ProductTileGrid>
          </Show>
        </ProductProjectSection>
        <Show when={page.value()}><ProductProjectSection title="Latest outputs">
          <ProductTileGrid size="narrow">
            <ProductTile label="Evening result.png" disabled empty={<><span>Evening result.png</span>
              <span>{page.error() ? undefined : 'Reading...'}</span></>} onClick={() => {}} />
          </ProductTileGrid>
          <ProductInlineProblem message={page.error() ? 'Could not check output files' : undefined}
            onRetry={() => { void read(80) }} />
        </ProductProjectSection></Show>
      </ProductSection>
      <ProductSection title="One loading look">
        <ProductPanel>
          <ProductFacts label="Installation" items={[
            { label: 'Packs', value: 'None needed' },
            { label: 'Size', value: <ProductLoading presentation="value" label="Measuring" /> },
          ]} />
        </ProductPanel>
        <ProductProjectSection title="Workflows">
          <ProductLoading label="Reading workflows..." />
        </ProductProjectSection>
        <div class="dinkster-actions">
          <ProductButton icon={RotateCw} pending={checking()} onClick={() => { void check() }}>Check again</ProductButton>
        </div>
        <p class="dinkster-metadata" role="status">Checks: {checks()}</p>
      </ProductSection>
    </>
  )
}

function RememberedListGallery() {
  const owner = {}
  const [visit, setVisit] = createSignal(0)
  const [rows, setRows] = createSignal(1)
  const List = () => {
    const page = createPageLoad<readonly string[]>()
    let fail = false
    const read = async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      if (fail) {
        fail = false
        throw new Error('Could not read entries')
      }
      return Array.from({ length: rows() }, (_, index) => `Entry ${index + 1}`)
    }
    void page.load(read)
    return (
      <ProductSettingsSection
        title={
          <>
            Entries
            <ProductPageRefreshProblem
              page={page}
              read={read}
              message="Could not refresh"
            />
          </>
        }
      >
        <ProductButton
          onClick={() => {
            fail = true
            void page.load(read)
          }}
        >
          Fail remembered refresh
        </ProductButton>
        <ProductPageLoad
          page={page}
          read={read}
          feedback={page.value() === undefined}
          reserve="list"
          reserveKey={{ owner, key: 'entries' }}
          initialReservation={
            <ProductList label="Initial entries" variant="plain">
              <For each={Array.from({ length: 5 }, (_, index) => index)}>
                {(index) => <ProductListRow title={`Entry ${index + 1}`} />}
              </For>
            </ProductList>
          }
          presentation="inline"
          arrival="none"
          loadingLabel="Reading remembered entries"
        >
          {(entries) => (
            <ProductList label="Remembered entries" variant="plain">
              <For each={entries}>
                {(entry) => <ProductListRow title={entry} />}
              </For>
            </ProductList>
          )}
        </ProductPageLoad>
      </ProductSettingsSection>
    )
  }
  return (
    <ProductSection title="Remembered list height">
      <div class="dinkster-actions">
        <ProductButton
          onClick={() => {
            setRows(1)
            setVisit(visit() + 1)
          }}
        >
          Visit one entry
        </ProductButton>
        <ProductButton
          onClick={() => {
            setRows(5)
            setVisit(visit() + 1)
          }}
        >
          Visit five entries
        </ProductButton>
        <ProductButton
          onClick={() => {
            setRows(8)
            setVisit(visit() + 1)
          }}
        >
          Visit eight entries
        </ProductButton>
      </div>
      <Show when={{ visit: visit() }} keyed>
        {(current) => {
          void current
          return <List />
        }}
      </Show>
      <p class="dinkster-metadata">Known content after the list</p>
    </ProductSection>
  )
}

export function ReservedAnswerGallery() {
  const page = createPageLoad<readonly string[]>()
  const [controlVisible, setControlVisible] = createSignal(false)
  let reject = false
  const read = async () => {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    if (reject) throw new Error('The entries could not be read.')
    return [
      'Image tools',
      'Video tools',
      'Local utilities',
      'Model tools',
      'Training tools',
      'Other tools',
    ]
  }
  return (
    <ProductSection title="Reserved answers">
      <p class="dinkster-description">
        Lists keep their reserved places while answers arrive. Other sections
        fit their content and use quiet read feedback. Refresh failures follow
        the retained answer.
      </p>
      <div class="dinkster-actions">
        <ProductButton
          onClick={() => {
            reject = false
            void page.load(read)
          }}
        >
          Read entries
        </ProductButton>
        <ProductButton
          onClick={() => {
            reject = true
            void page.load(read)
          }}
        >
          Fail to read entries
        </ProductButton>
      </div>
      <ProductPageLoad
        page={page}
        read={read}
        reserve="list"
        arrival="none"
        loadingLabel="Reading entries"
      >
        {(entries) => (
          <ProductList label="Entries" variant="plain">
            <For each={entries}>
              {(entry) => <ProductListRow title={entry} />}
            </For>
          </ProductList>
        )}
      </ProductPageLoad>
      <ProductReservedControl
        layout="block"
        visible={false}
        fallback={
          <ProductPageLoad
            page={page}
            read={read}
            presentation="inline"
            arrival="none"
            loadingLabel="Reading action"
          >
            <ProductButton>Open entries</ProductButton>
          </ProductPageLoad>
        }
      >
        <div class="dinkster-stack">
          <p class="dinkster-description">Entries are available.</p>
          <div class="dinkster-actions">
            <ProductButton>Open entries</ProductButton>
            <ProductButton>Check entries</ProductButton>
          </div>
        </div>
      </ProductReservedControl>
      <ProductPageLoad
        page={page}
        read={read}
        reserve="heading"
        arrival="none"
        loadingLabel="Reading heading"
      >
        <strong>Entries</strong>
      </ProductPageLoad>
      <ProductPageLoad
        page={page}
        read={read}
        reserve="summary"
        arrival="none"
        loadingLabel="Reading summary"
      >
        {(entries) => <p class="dinkster-metadata">{entries.length} entries</p>}
      </ProductPageLoad>
      <ProductPageLoad
        page={page}
        read={read}
        presentation="inline"
        arrival="none"
        loadingLabel="Reading section"
      >
        {(entries) => (
          <ProductList label="Section entries" variant="plain">
            <For each={entries}>
              {(entry) => <ProductListRow title={entry} />}
            </For>
          </ProductList>
        )}
      </ProductPageLoad>
      <p class="dinkster-metadata">This known text stays in place.</p>
      <ProductProjectsView>
        <ProductProjectFacts
          label="Reserved project facts"
          columns={[
            [
              { label: 'Folder', value: '/studio/models' },
              {
                label: 'Models',
                value: 'On the Linux disk',
                get visible() {
                  return controlVisible()
                },
                note: (
                  <ProductButton density="panel">Copy models</ProductButton>
                ),
              },
            ],
            [
              {
                label: 'Version',
                value: '1.2',
                reserveAction: true,
                action: (
                  <For each={controlVisible() ? [true] : []}>
                    {() => (
                      <ProductButton density="panel">
                        Update to 2.0
                      </ProductButton>
                    )}
                  </For>
                ),
              },
            ],
          ]}
        />
      </ProductProjectsView>
      <div class="dinkster-actions">
        <ProductButton onClick={() => setControlVisible(!controlVisible())}>
          Show or hide action
        </ProductButton>
        <ProductReservedControl
          visible={controlVisible()}
          fallback="Waiting for action"
        >
          <ProductButton>Conditional action</ProductButton>
        </ProductReservedControl>
        <ProductButton>Known action</ProductButton>
      </div>
    </ProductSection>
  )
}

export function ProjectLoadingGallery() {
  const page = createPageLoad<[string, string]>()
  const projectHeading = createUniqueId()
  const [selected, setSelected] = createSignal('film-grain-tests')
  const [created, setCreated] = createSignal(false)
  const read = () =>
    new Promise<[string, string]>((resolve) => {
      setTimeout(() => resolve(['Alex Morgan', 'alex@example.test']), 1000)
    })
  return (
    <>
      <ProductSection title="Project loading">
        <ProductButton onClick={() => void page.load(read)}>
          Read projects
        </ProductButton>
        <ProductProjectListHeader
          id={projectHeading}
          title="Projects"
          newLabel="New"
          onNew={() => setCreated(true)}
        />
        <p class="dinkster-metadata">
          {created()
            ? 'New project opened'
            : 'New is available before the read'}
        </p>
        <div class="dinkster-project-load-example">
          <ProductProjectFacts
            label="Loaded project facts"
            columns={[
              [
                {
                  label: 'Owner',
                  value: (
                    <ProductPageAnswer
                      page={page}
                      arrival="none"
                      fallback={
                        <span class="dinkster-metadata" role="status">
                          Reading
                        </span>
                      }
                    >
                      {(account) => account[0]}
                    </ProductPageAnswer>
                  ),
                },
              ],
              [
                {
                  label: 'Email',
                  value: (
                    <ProductPageAnswer
                      page={page}
                      arrival="none"
                      fallback={
                        <span class="dinkster-metadata" role="status">
                          Reading
                        </span>
                      }
                    >
                      {(account) => account[1]}
                    </ProductPageAnswer>
                  ),
                },
              ],
            ]}
          />
        </div>
        <ProductPageLoad
          page={page}
          read={read}
          loadingLabel="Loading projects"
          arrival="rise"
        >
          <ProductProjectRows
            labelledBy={projectHeading}
            projects={[
              {
                id: 'film-grain-tests',
                name: 'Film grain tests',
                detail: 'Opened today',
              },
              {
                id: 'settings',
                name: 'Settings audit',
                detail: 'Opened today',
              },
            ]}
            selected={selected()}
            onSelect={setSelected}
            loadingLabel="Loading projects"
          />
        </ProductPageLoad>
      </ProductSection>
      <ProjectDetailLoadingGallery />
    </>
  )
}

function ProjectDetailLoadingGallery() {
  const page = createPageLoad<string>()
  const read = () =>
    new Promise<string>((resolve) => {
      setTimeout(() => resolve('Three workflows are ready to open.'), 1000)
    })
  return (
    <ProductSection title="Project detail loading">
      <ProductButton onClick={() => void page.load(read)}>
        Read project detail
      </ProductButton>
      <div class="dinkster-project-detail-load-example dinkster-project-load-example">
        <ProductProjectsView>
          <ProductPageLoad
            page={page}
            read={read}
            loadingLabel="Loading workflows"
            known={
              <>
                <ProductProjectHeader
                  title="Film grain tests"
                  subtitle="Created November 20"
                  actions={<ProductButton>Open</ProductButton>}
                />
                <ProductProjectFacts
                  label="Project facts"
                  columns={[
                    [
                      { label: 'Files', value: 'Local folder' },
                      { label: 'Runs on', value: 'This computer' },
                    ],
                    [
                      { label: 'Packs', value: 'Core and image tools' },
                      { label: 'Size', value: 'Not measured' },
                    ],
                  ]}
                />
                <ProductProjectSection title="Workflows" />
              </>
            }
          >
            {(answer) => <p class="dinkster-description">{answer}</p>}
          </ProductPageLoad>
        </ProductProjectsView>
      </div>
    </ProductSection>
  )
}
