import { formatByteSize } from '@dinkster/core'
import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createSignal,
  onCleanup,
  onMount,
  type JSX,
} from 'solid-js'
import { render } from '../test/render.js'
import { testProductStrings } from '../test/product-strings.js'
import {
  canvasPaintTokens,
  canvasTypePaintForTheme,
  modelKindColorMap,
} from '@dinkster/canvas'
import { semanticTokensForTheme } from '@dinkster/core'
import components from '@dinkster/branding/components' with { type: 'json' }
import rules from '@dinkster/branding/rules' with { type: 'json' }
import {
  Bell,
  CircleAlert,
  Check,
  Download,
  Ellipsis,
  Grid2X2,
  LayoutList,
  PanelLeft,
  PanelBottom,
  PanelRight,
  MousePointer,
  Search,
  Plus,
  Play,
  Repeat,
  Settings,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
  User,
  Users,
  Wrench,
} from 'lucide-solid'
import {
  ProductAbout,
  ProductWindowChrome,
  ProductWindowToolbar,
  ProductWindowAction,
  ProductShortcut,
  ProductShortcutText,
  ProductAccountMenu,
  ProductSignInControl,
  ProductBrandMark,
  ProductCodeBlock,
  ProductCommandBlock,
  ProductContextMenu,
  ProductCopyButton,
  ProductCopyValue,
  ProductCountStrip,
  ProductDisclosure,
  ProductFacts,
  ProductQrCode,
  ProductResourceUsage,
  ProductButton,
  ProductAssetField,
  ProductByteSizeInput,
  createActionFailure,
  ProductCheckbox,
  ProductColorInput,
  ProductConfirmation,
  ProductConfirmationDialog,
  ProductDialog,
  ProductModalSurface,
  focusOnArrival,
  ProductErrorBanner,
  ProductField,
  ProductForm,
  ProductIcon,
  ProductRunIcon,
  ProductRunActivity,
  ProductCancelButton,
  ProductIconButton,
  ProductLink,
  ProductList,
  ProductListRow,
  ProductLoading,
  ProductMenu,
  ProductNotice,
  ProductRefusal,
  ProductPointerChoice,
  ProductPanelMessage,
  ProductProgress,
  ProductProjectFacts,
  ProductProjectMenu,
  ProductPage,
  ProductPanel,
  ProductPanelNavigation,
  ProductPath,
  ProductPathInput,
  ProductRadio,
  ProductSection,
  ProductSegmented,
  ProductScrollbar,
  ProductSelect,
  ProductSlider,
  ProductNumberInput,
  ProductShell,
  ProductSpinner,
  ProductStringsProvider,
  ProductSwitch,
  ProductTable,
  ProductTableNote,
  ProductTextArea,
  ProductTextListEditor,
  ProductTextInput,
  ProductSearchInput,
  ProductToast,
  reportProductEvent,
  type ProductRole,
  type ProductAttention,
} from '../src/index.js'
import '../dist/dinkster.css'
import {
  CanvasGallery,
  canvasNavigationGroups,
  canvasPage,
  canvasPageHref,
  selectCanvasPage,
} from './canvas.js'
import { ContextMenuGallery } from './context-menus.js'
import { MessageNamesGallery } from './message-names.js'
import { PageLoadingGallery, ProjectLoadingGallery } from './page-loading.js'
import { CanvasChromeGallery } from './canvas-chrome.js'
import { RunControlsGallery } from './run-controls.js'
import { SiteGallery } from './site.js'
import { EditorBarGallery } from './editor-bar.js'
import { ProjectsGallery } from './projects.js'
import { TemplatesGallery } from './templates.js'
import { ModelDownloadsGallery } from './model-downloads.js'
import { EngineStatesGallery } from './engine-states.js'
import { PageTabsGallery } from './page-tabs.js'
import { SearchGallery } from './search.js'
import { SuggestionsGallery } from './suggestions.js'
import { ResultPicturesGallery } from './result-pictures.js'
import { NodeSearchGallery } from './node-search.js'
import { SettingsGallery } from './settings.js'
import { ModelsGallery } from './models.js'
import { StorageGallery } from './storage.js'
import { SecretsGallery } from './secrets.js'
import { LogGallery } from './log.js'
import { FolderBrowserGallery } from './folder-browser.js'
import { SettingsSectionGallery } from './settings-section.js'
import { FieldAlignmentGallery, SelectGallery } from './select.js'
import { TooltipsGallery } from './tooltips.js'
import { ToastGallery } from './toasts.js'
import { ResizeGallery } from './resize.js'
import { ScrollbarsGallery } from './scrollbars.js'
import { DockTabsGallery } from './dock-tabs.js'
import { DesignRulesGallery } from './design-rules.js'
import {
  attachDomTooltips,
  ProductTooltip,
  setCanvasMediaBlobLoader,
  TooltipController,
  type DomTooltipTarget,
} from '../src/index.js'

setCanvasMediaBlobLoader((url, signal) =>
  fetch(url, { signal }).then((res) => {
    if (!res.ok) throw new Error(String(res.status))
    return res.blob()
  }),
)
import Boxes from 'lucide-solid/icons/boxes'
import Copy from 'lucide-solid/icons/copy'
import Crosshair from 'lucide-solid/icons/crosshair'
import Folder from 'lucide-solid/icons/folder'
import Globe from 'lucide-solid/icons/globe'
import MemoryStick from 'lucide-solid/icons/memory-stick'
import RefreshCw from 'lucide-solid/icons/refresh-cw'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import ImageIcon from 'lucide-solid/icons/image'
import Workflow from 'lucide-solid/icons/workflow'

const navigation = [
  { label: 'Buttons and fields', href: '#controls', icon: MousePointer },
  { label: 'Forms', href: '#forms', icon: User },
  { label: 'Choose folder', href: '#choose-folder', icon: LayoutList },
  { label: 'Lists and tables', href: '#lists', icon: LayoutList },
  { label: 'Side or bottom panel tabs', href: '#dock-tabs', icon: LayoutList },
  { label: 'Menus and messages', href: '#messages', icon: Bell },
  { label: 'Confirmations', href: '#confirmations', icon: CircleAlert },
  { label: 'Account data', href: '#account-data', icon: User },
  { label: 'Settings', href: '#settings', icon: Settings },
  {
    label: 'Canvas',
    href: '#canvas',
    icon: LayoutList,
    groups: canvasNavigationGroups,
  },
  { label: 'Desktop information', href: '#desktop-about', icon: User },
]

function Section(props: {
  title: string
  components: string
  children: JSX.Element
}) {
  return (
    <ProductSection title={props.title}>
      <span class="dinkster-metadata dinkster-mono">{props.components}</span>
      {props.children}
    </ProductSection>
  )
}

/** Choices that cannot be chosen keep their place, dimmed, with the reason as their description. */
function SegmentedStates() {
  const [scope, setScope] = createSignal('all')
  const [range, setRange] = createSignal('day')
  const [view, setView] = createSignal('list')
  const [breakpoint, setBreakpoint] = createSignal('desktop')
  return (
    <>
      <Section title="Layout choice" components="ProductButton">
        <div
          class="dinkster-actions"
          role="group"
          aria-label="Layout breakpoint"
        >
          <ProductButton
            density="panel"
            data-toggle=""
            aria-pressed={breakpoint() === 'desktop'}
            onClick={() => setBreakpoint('desktop')}
          >
            Desktop
          </ProductButton>
          <ProductButton
            density="panel"
            data-toggle=""
            aria-pressed={breakpoint() === 'mobile'}
            onClick={() => setBreakpoint('mobile')}
          >
            Mobile
          </ProductButton>
        </div>
      </Section>
      <Section title="Unavailable choices" components="ProductSegmented">
        <div>
          <ProductSegmented
            label="Runs scope"
            value={scope()}
            onChange={setScope}
            options={[
              {
                value: 'workflow',
                label: 'This workflow',
                disabled: 'A page is in front, not a workflow.',
              },
              { value: 'all', label: 'All workflows' },
            ]}
          />
        </div>
        <div>
          <ProductSegmented
            label="History range"
            value={range()}
            onChange={setRange}
            options={[
              { value: 'day', label: 'Day' },
              {
                value: 'week',
                label: 'Week',
                disabled: 'Not enough history yet.',
              },
              { value: 'month', label: 'Month' },
            ]}
          />
        </div>
        <div>
          <ProductSegmented
            label="Chosen but unavailable"
            value="workflow"
            onChange={() => {}}
            options={[
              {
                value: 'workflow',
                label: 'This workflow',
                disabled: 'A page is in front, not a workflow.',
              },
              { value: 'all', label: 'All workflows' },
            ]}
          />
        </div>
      </Section>
      <Section title="File views" components="ProductSegmented">
        <ProductSegmented
          label="File view"
          value={view()}
          onChange={setView}
          options={[
            { value: 'list', label: 'List', icon: LayoutList },
            { value: 'grid', label: 'Grid', icon: Grid2X2 },
          ]}
        />
      </Section>
    </>
  )
}

function Gallery() {
  const [detail, setDetail] = createSignal(false)
  const [route, setRoute] = createSignal(window.location.hash || '#controls')
  const [replacement, setReplacement] = createSignal('1.9')
  const [growing, setGrowing] = createSignal(false)
  const [grown, setGrown] = createSignal(false)
  const [brushColor, setBrushColor] = createSignal(
    canvasPaintTokens.editor.painter.initialColor,
  )
  const [toast, setToast] = createSignal<{ readonly message: string }>()
  const [error, setError] = createSignal(true)
  const [refusal, setRefusal] = createSignal<{ x: number; y: number }>()
  const [pointerChoice, setPointerChoice] = createSignal<{
    x: number
    y: number
  }>()
  const [dialog, setDialog] = createSignal(false)
  const [confirmationCase, setConfirmationCase] = createSignal<
    'one' | 'several' | 'safe' | 'folder' | 'tracking' | 'working' | 'failed'
  >('one')
  const [wideDialog, setWideDialog] = createSignal(false)
  const [modalSurface, setModalSurface] = createSignal<
    'ordinary' | 'bare' | 'blocked' | 'late'
  >()
  const [modalControlReady, setModalControlReady] = createSignal(false)
  const [pending, setPending] = createSignal(false)
  const [fail, setFail] = createSignal(false)
  const [invalid, setInvalid] = createSignal(false)
  const [refuseName, setRefuseName] = createSignal(false)
  const [nameTaken, setNameTaken] = createSignal(false)
  const [activity, setActivity] = createSignal('No action yet')
  const [sizeLimit, setSizeLimit] = createSignal(10000000000)
  const [memoryBudget, setMemoryBudget] = createSignal<number | string>()
  const [searchQuery, setSearchQuery] = createSignal('Portrait')
  const [loading, setLoading] = createSignal(false)
  const [quietType, setQuietType] = createSignal('Any type')
  const [formMount, setFormMount] = createSignal('input')
  const [formFolder, setFormFolder] = createSignal('reference/')
  const [formRemember, setFormRemember] = createSignal(false)
  const [sliderValue, setSliderValue] = createSignal(0.35)
  const [numberValue, setNumberValue] = createSignal('12')
  const [savedNumber, setSavedNumber] = createSignal('4')
  const [finishNumberSave, setFinishNumberSave] = createSignal<() => void>()
  const [serverOpen, setServerOpen] = createSignal(false)
  const [progressOpen, setProgressOpen] = createSignal(false)
  const [storageOpen, setStorageOpen] = createSignal(false)
  const [versionSelected, setVersionSelected] = createSignal(false)
  let versionButton: HTMLButtonElement | undefined
  let pathMenuContainer: HTMLDivElement | undefined
  let navigationTimer: number | undefined
  onCleanup(() => window.clearTimeout(navigationTimer))
  const navigate = (href: string) => {
    if (href.startsWith('?page=')) {
      selectCanvasPage(href)
      if (route() === '#canvas') return
      href = '#canvas'
    }
    window.clearTimeout(navigationTimer)
    window.location.hash = href
    setRoute(href)
    setLoading(true)
    navigationTimer = window.setTimeout(() => setLoading(false), 600)
  }
  const complete = (message: string) => {
    setActivity(message)
    setToast({ message })
  }
  onMount(() => {
    reportProductEvent({ type: 'page-viewed', route: 'gallery' })
    const update = () => setRoute(window.location.hash || '#controls')
    window.addEventListener('hashchange', update)
    onCleanup(() => window.removeEventListener('hashchange', update))
  })
  return (
    <ProductShell
      title="Component gallery"
      navigation={route() === '#signed-out' ? [] : navigation}
      currentHref={
        route() === '#canvas' ? canvasPageHref(canvasPage()) : route()
      }
      onNavigate={navigate}
      contentDensity={
        [
          '#canvas',
          '#canvas-chrome',
          '#run-controls',
          '#engine-states',
          '#settings',
          '#storage',
          '#models',
          '#settings-section',
          '#setup-components',
          '#field-alignment',
          '#dock-tabs',
        ].includes(route())
          ? undefined
          : 'site'
      }
      account={
        <Show when={route() !== '#signed-out'}>
          <ProductAccountMenu
            name="Alex Morgan"
            email="alex@example.test"
            onSignOut={() => complete('Signed out')}
          />
        </Show>
      }
    >
      <ProductPage
        title={
          route() === '#settings-section'
            ? 'Settings groups'
            : route() === '#form-actions'
              ? 'Actions after editing'
              : route() === '#choose-folder'
                ? 'Choose folder'
                : route() === '#dropdowns'
                  ? 'Dropdowns'
                  : route().endsWith('field-alignment')
                    ? 'Field alignment'
                    : route() === '#tooltips'
                      ? 'Tooltips'
                      : route() === '#resize'
                        ? 'Resize surfaces'
                        : route() === '#scrollbars'
                          ? 'Scrollbars'
                          : route() === '#dock-tabs'
                            ? 'Side or bottom panel tabs'
                            : route() === '#search-field'
                              ? 'Search field'
                              : route() === '#suggestions'
                                ? 'Text suggestions'
                                : route() === '#message-names'
                                  ? 'Names in messages'
                                  : route() === '#refusals'
                                    ? 'Pointer refusals'
                                    : route() === '#toasts'
                                      ? 'Toast stack'
                                      : route() === '#signed-out'
                                        ? 'Signed-out shell'
                                        : route() === '#storage'
                                          ? 'Storage'
                                          : (navigation.find(
                                              (item) => item.href === route(),
                                            )?.label ??
                                            (route() === '#models'
                                              ? 'Models'
                                              : route() === '#project-loading'
                                                ? 'Project loading'
                                                : route() === '#menu-filter'
                                                  ? 'Menu filter'
                                                  : route() ===
                                                      '#menu-alignment'
                                                    ? 'Menu alignment'
                                                    : route() ===
                                                        '#segmented-states'
                                                      ? 'Segmented choices'
                                                      : route() ===
                                                          '#page-loading'
                                                        ? 'Page loading'
                                                        : route() ===
                                                            '#setup-components'
                                                          ? 'Setup feedback'
                                                          : route() ===
                                                              '#resource-usage'
                                                            ? 'Resource usage'
                                                            : route() ===
                                                                '#run-controls'
                                                              ? 'Run controls'
                                                              : 'Buttons and fields'))
        }
        description={
          route() === '#canvas'
            ? 'Fixed examples drawn by the canvas renderer the editor uses, without a backend.'
            : 'The live shared components. Use a pointer or keyboard to inspect hover, focus and pressed states.'
        }
        table={
          route() === '#lists' ||
          route() === '#canvas' ||
          route() === '#search' ||
          route() === '#node-search' ||
          route() === '#settings'
        }
      >
        <Show
          when={!loading()}
          fallback={<ProductLoading label="Loading selected page" />}
        >
          <Switch
            fallback={
              <ProductPanelMessage
                tone="empty"
                message="Choose a gallery page"
              />
            }
          >
            <Match when={route() === '#color-input'}>
              <Section
                title="Color chooser"
                components="ProductColorInput, CanvasColorPicker, CanvasColorSquare"
              >
                <ProductField label="Brush color">
                  {(attributes) => (
                    <ProductColorInput
                      {...attributes}
                      value={brushColor()}
                      onChange={setBrushColor}
                    />
                  )}
                </ProductField>
                <ProductField label="Unavailable brush color">
                  {(attributes) => (
                    <ProductColorInput
                      {...attributes}
                      value={canvasPaintTokens.editor.painter.initialColor}
                      disabled
                      onChange={() => {}}
                    />
                  )}
                </ProductField>
                <ProductField
                  label="Unchanged brush color"
                  description="The owner does not accept changes."
                >
                  {(attributes) => (
                    <ProductColorInput
                      {...attributes}
                      value={canvasPaintTokens.editor.painter.initialColor}
                      onChange={() => {}}
                    />
                  )}
                </ProductField>
                <output aria-label="Chosen brush color">{brushColor()}</output>
              </Section>
            </Match>
            <Match when={route() === '#settings-section'}>
              <SettingsSectionGallery />
            </Match>
            <Match when={route() === '#choose-folder'}>
              <FolderBrowserGallery />
            </Match>
            <Match when={route() === '#page-loading'}>
              <PageLoadingGallery activity={activity()} />
            </Match>
            <Match when={route() === '#segmented-states'}>
              <SegmentedStates />
            </Match>
            <Match when={route() === '#project-loading'}>
              <ProjectLoadingGallery />
            </Match>
            <Match when={route() === '#menu-filter'}>
              <Section
                title="Filtered menu"
                components="ProductMenu, ProductTextInput"
              >
                <ProductMenu
                  label="Choose a format"
                  filter={{
                    label: 'Filter formats',
                    placeholder: 'Find a format',
                  }}
                  items={[
                    {
                      label: 'Image',
                      selected: true,
                      onSelect: () => setActivity('Image selected'),
                    },
                    {
                      label: 'Image file',
                      description: 'An image stored in a file.',
                      selected: false,
                      onSelect: () => setActivity('Image file selected'),
                    },
                    {
                      label: 'Image sequence',
                      description: 'Not available for this example.',
                      disabled: true,
                      onSelect: () =>
                        setActivity('Unavailable format selected'),
                    },
                    'separator',
                    {
                      label: 'Audio',
                      description: 'A sound recording.',
                      onSelect: () => setActivity('Audio selected'),
                    },
                    {
                      label: 'Video',
                      onSelect: () => setActivity('Video selected'),
                    },
                  ]}
                />
                <ProductMenu
                  label="Folder actions"
                  items={[
                    {
                      label: 'Open in Assets',
                      onSelect: () => setActivity('Assets opened'),
                    },
                    {
                      label: 'Delete folder and files',
                      intent: 'remove',
                      icon: Trash2,
                      disabledReason:
                        'Used by "Harbour at dawn". Stop using it there first.',
                      onSelect: () => {},
                    },
                  ]}
                />
              </Section>
            </Match>
            <Match when={route() === '#menu-alignment'}>
              <Section title="Trigger edges" components="ProductMenu">
                <div class="dinkster-actions" ref={pathMenuContainer}>
                  <ProductMenu
                    label="End actions"
                    align="end"
                    fill="quiet"
                    items={[
                      {
                        label: 'Recommended build',
                        description: 'Matches the detected graphics card.',
                        selected: true,
                        onSelect: () => complete('Recommended build selected'),
                      },
                      {
                        label: 'Alternative build',
                        description: 'Use an earlier runtime for this driver.',
                        selected: false,
                        onSelect: () => complete('Alternative build selected'),
                      },
                    ]}
                  />
                  <ProductMenu
                    label="Start actions"
                    items={[
                      {
                        label: 'View package',
                        onSelect: () => complete('Package viewed'),
                      },
                      {
                        label: 'Unavailable action',
                        disabled: true,
                        onSelect: () => {},
                      },
                    ]}
                  />
                  <ProductMenu
                    label="Copy path"
                    density="panel"
                    icon={Copy}
                    fitTo={() => pathMenuContainer}
                    items={[
                      {
                        label: 'imports',
                        description:
                          'videos/project-with-a-long-name/scene.mp4',
                        descriptionMono: true,
                        onSelect: () => complete('Video location chosen'),
                      },
                      {
                        label: 'output',
                        description: 'archive/scene.mp4',
                        descriptionMono: true,
                        onSelect: () => complete('Archive location chosen'),
                      },
                    ]}
                  />
                </div>
              </Section>
            </Match>
            <Match when={route() === '#setup-components'}>
              <Section
                title="Independent facts blocks"
                components="ProductProjectFacts, ProductProgress"
              >
                <div class="dinkster-projects-viewport">
                  <ProductProjectFacts
                    label="Installation facts"
                    columns={[
                      [
                        {
                          label: 'Folder',
                          value: (
                            <ProductPath value="/home/alex/Dinkster/nightly" />
                          ),
                        },
                        {
                          label: 'Engine host',
                          value: 'WSL2 - private Linux disk',
                        },
                        { label: 'Build', value: 'CPU only' },
                        {
                          label: 'Models',
                          value: 'On the Linux disk',
                          noteAlign: 'value',
                          note: (
                            <div class="dinkster-stack">
                              <span>Copying models</span>
                              <ProductProgress
                                label="Copying models"
                                value={0.3}
                              />
                              <span>18 MB / 60 MB</span>
                            </div>
                          ),
                        },
                      ],
                      [
                        { label: 'Version', value: '1.0' },
                        {
                          label: 'Size',
                          value: '3 MB',
                          note: 'Installed software only. Models, outputs and workflows are not counted.',
                        },
                      ],
                    ]}
                  />
                </div>
              </Section>
              <Section title="Panel navigation" components="ProductPanelNavigation">
                <ProductPanel fill="quiet">
                  <strong>Files</strong>
                  <ProductPanelNavigation forward={detail()} detail={() =>
                    <ProductButton onClick={() => setDetail(false)}>Back to files</ProductButton>}>
                    <ProductButton onClick={() => setDetail(true)}>Open Trash</ProductButton>
                  </ProductPanelNavigation>
                </ProductPanel>
              </Section>
              <Section
                title="Quiet pack rows"
                components="ProductPanel, ProductTable, ProductButton"
              >
                <ProductPanel fill="quiet">
                  <ProductTable
                    variant="quiet"
                    label="Installed packs"
                    columns={[
                      {
                        label: 'Pack',
                        cell: (row: {
                          name: string
                          graphics: string
                          count: string
                        }) => row.name,
                      },
                      { label: 'Graphics card', cell: (row) => row.graphics },
                      {
                        label: 'Internet',
                        cell: (row) => (
                          <ProductButton
                            density="panel"
                            icon={Globe}
                            onClick={() => complete('Addresses opened')}
                          >
                            {row.count}
                          </ProductButton>
                        ),
                      },
                    ]}
                    rows={[
                      {
                        name: 'requesting-pack',
                        graphics: 'Uses it',
                        count: '3 addresses',
                      },
                      {
                        name: 'local-tools',
                        graphics: 'Not used',
                        count: '0 addresses',
                      },
                    ]}
                  />
                </ProductPanel>
              </Section>
              <Section
                title="Changes with a note"
                components="ProductTable, ProductTableNote, ProductSelect"
              >
                <ProductTable
                  variant="quiet"
                  label="What changes"
                  columns={[
                    {
                      label: 'Software',
                      cell: (row: {
                        name: string
                        now: string
                        after: string
                        gone?: string
                        choices?: readonly string[]
                      }) => (
                        <>
                          {row.name}
                          <Show when={row.gone}>
                            {(gone) => (
                              <ProductTableNote tone="warning">
                                {gone()} is no longer available
                              </ProductTableNote>
                            )}
                          </Show>
                        </>
                      ),
                    },
                    { label: 'Now', cell: (row) => row.now },
                    {
                      label: 'After restore',
                      cell: (row) => (
                        <Show when={row.choices} fallback={row.after}>
                          {(choices) => (
                            <ProductSelect
                              aria-label={`${row.name} after restore`}
                              value={replacement()}
                              onChange={setReplacement}
                              options={choices().map((value) => ({
                                value,
                                label: value,
                              }))}
                            />
                          )}
                        </Show>
                      ),
                    },
                  ]}
                  rows={[
                    {
                      name: 'Dinkster',
                      now: '2.0',
                      after: '1.9',
                      gone: '1.8',
                      choices: ['1.9', '1.10'],
                    },
                    { name: 'Flux pack', now: '0.4.2', after: '0.3.1' },
                  ]}
                />
              </Section>
              <Section
                title="Dialog that grows downward"
                components="ProductDialog, ProductPanelMessage, ProductLoading, ProductTable"
              >
                <ProductButton
                  onClick={() => {
                    setGrowing(true)
                    setGrown(false)
                    setTimeout(() => setGrown(true), 1500)
                  }}
                >
                  Open growing dialog
                </ProductButton>
                <Show when={growing()}>
                  <ProductDialog
                    title="Restore to Oct 31, 2026, 5:00 PM"
                    growth="down"
                    onDismiss={() => setGrowing(false)}
                    action={
                      <ProductButton
                        fill="solid"
                        disabled={!grown()}
                        onClick={() => setGrowing(false)}
                      >
                        Restore
                      </ProductButton>
                    }
                  >
                    <p class="dinkster-description">
                      The title and this line stay where they are drawn; the
                      answer extends the dialog downward.
                    </p>
                    <ProductPanelMessage
                      tone="error"
                      message="A short message spans the dialog"
                    />
                    <Show
                      when={grown()}
                      fallback={
                        <ProductLoading label="Checking what can be restored" />
                      }
                    >
                      <ProductTable
                        variant="quiet"
                        label="What changes"
                        columns={[
                          {
                            label: 'Software',
                            cell: (row: {
                              name: string
                              now: string
                              after: string
                            }) => row.name,
                          },
                          { label: 'Now', cell: (row) => row.now },
                          { label: 'After restore', cell: (row) => row.after },
                        ]}
                        rows={[
                          { name: 'Dinkster', now: '0.3.7', after: '0.3.1' },
                          { name: 'Editor', now: '0.9.2', after: '0.8.4' },
                          { name: 'PyTorch', now: '2.9.1', after: '2.8.0' },
                          { name: 'Flux pack', now: '0.5.0', after: '0.4.2' },
                        ]}
                      />
                    </Show>
                  </ProductDialog>
                </Show>
              </Section>
              <Section
                title="Plain address rows"
                components="ProductList, ProductListRow, ProductField, ProductTextInput, ProductButton"
              >
                <ProductList variant="plain" label="Allowed internet addresses">
                  <ProductListRow
                    title={
                      <span class="dinkster-mono">
                        https://models.example.com
                      </span>
                    }
                    description="Asked by the pack"
                    action={
                      <ProductButton
                        density="panel"
                        icon={Trash2}
                        intent="remove"
                        onClick={() => complete('Address removed')}
                      >
                        Remove
                      </ProductButton>
                    }
                  />
                  <ProductListRow
                    title={
                      <span class="dinkster-mono">
                        https://mirror.example.com
                      </span>
                    }
                    description="Added by you"
                    action={
                      <ProductButton
                        density="panel"
                        icon={Trash2}
                        intent="remove"
                        onClick={() => complete('Address removed')}
                      >
                        Remove
                      </ProductButton>
                    }
                  />
                </ProductList>
                <ProductField label="Allow another address">
                  {(attributes) => (
                    <div class="dinkster-actions" data-layout="input">
                      <ProductTextInput
                        {...attributes}
                        placeholder="https://"
                      />
                      <ProductButton
                        onClick={() => complete('Address allowed')}
                      >
                        Allow
                      </ProductButton>
                    </div>
                  )}
                </ProductField>
              </Section>
              <Section
                title="Filled setup blocks"
                components="ProductPanel, ProductFacts, ProductDisclosure"
              >
                <ProductPanel fill="quiet">
                  <ProductFacts
                    label="Installation location"
                    items={[
                      {
                        label: 'Install to',
                        value: '/home/alex/Dinkster/nightly',
                      },
                    ]}
                  />
                </ProductPanel>
                <ProductPanel fill="quiet">
                  <ProductFacts
                    label="Selected build"
                    items={[
                      { label: 'Build', value: 'NVIDIA graphics' },
                      { label: 'Download', value: 'About 7 GB - 212 GB free' },
                    ]}
                  />
                  <ProductDisclosure title="Details">
                    <ProductFacts
                      label="Build versions"
                      items={[
                        { label: 'Python', value: '3.13.8' },
                        { label: 'PyTorch', value: '2.14.1+cu132' },
                        { label: 'CUDA', value: '13.2' },
                        { label: 'Dinkster', value: '0.0.19' },
                      ]}
                    />
                  </ProductDisclosure>
                </ProductPanel>
              </Section>
              <Section
                title="Editable filled block"
                components="ProductPanel, ProductField, ProductSelect, ProductTextInput, ProductCheckbox"
              >
                <ProductPanel fill="quiet">
                  <ProductField label="Mount" layout="inline">
                    {(attributes) => (
                      <ProductSelect
                        {...attributes}
                        value={formMount()}
                        onChange={setFormMount}
                        options={['input', 'reference'].map((value) => ({
                          value,
                          label: value,
                        }))}
                      />
                    )}
                  </ProductField>
                  <ProductField
                    label="Folder"
                    layout="responsive"
                    description={
                      <ProductButton
                        density="panel"
                        icon={Folder}
                        onClick={() => setFormFolder('input/chosen')}
                      >
                        Choose another folder
                      </ProductButton>
                    }
                    controls={
                      <div class="dinkster-actions">
                        <ProductSwitch
                          label="Run from this folder"
                          checked={formRemember()}
                          onChange={setFormRemember}
                        />
                        <span>Run from this folder</span>
                      </div>
                    }
                    {...(formFolder().startsWith('/') ||
                    formFolder().split('/').includes('..')
                      ? { error: 'Enter a folder inside this Mount.' }
                      : {})}
                  >
                    {(attributes) => (
                      <ProductPathInput
                        {...attributes}
                        value={formFolder()}
                        onInput={(event) =>
                          setFormFolder(event.currentTarget.value)
                        }
                      />
                    )}
                  </ProductField>
                  <ProductField layout="self-labeled">
                    {(attributes) => (
                      <ProductCheckbox
                        {...attributes}
                        label="Remember for this project"
                        checked={formRemember()}
                        onChange={(event) =>
                          setFormRemember(event.currentTarget.checked)
                        }
                      />
                    )}
                  </ProductField>
                </ProductPanel>
              </Section>
              <Section
                title="Plain filled block"
                components="ProductPanel, ProductField, ProductPath"
              >
                <ProductPanel fill="quiet">
                  <ProductField label="Engine host" layout="responsive">
                    {() => <span>WSL2</span>}
                  </ProductField>
                  <ProductField
                    label="Install to"
                    layout="responsive"
                    description="Models and packs stay on the Linux disk."
                  >
                    {(attributes) => (
                      <div id={attributes.id}>
                        <ProductPath value="/home/alex/Dinkster/nightly" />
                      </div>
                    )}
                  </ProductField>
                </ProductPanel>
              </Section>
              <Section
                title="Divided source rows"
                components="ProductField, ProductPathInput"
              >
                <div class="dinkster-stack" data-divided>
                  <ProductField label="Folder" layout="responsive">
                    {(attributes) => (
                      <ProductPathInput {...attributes} value="/work/source" />
                    )}
                  </ProductField>
                  <ProductField label="Git address" layout="responsive">
                    {(attributes) => (
                      <ProductPathInput
                        {...attributes}
                        value="https://example.com/source.git"
                      />
                    )}
                  </ProductField>
                </div>
              </Section>
              <Section title="Progress" components="ProductProgress">
                <For
                  each={[
                    { label: 'Not started', value: 0 },
                    { label: 'Downloading', value: 0.37 },
                    { label: 'Complete', value: 1 },
                    { label: 'Preparing' },
                  ]}
                >
                  {(progress) => (
                    <div class="dinkster-stack">
                      <span>{progress.label}</span>
                      <ProductProgress
                        label={progress.label}
                        value={progress.value}
                      />
                    </div>
                  )}
                </For>
              </Section>
              <Section title="Standing notices" components="ProductNotice">
                <ProductNotice>
                  Choose a folder for the installation.
                </ProductNotice>
                <ProductNotice tone="warning">
                  Another Dinkster installation is running. Stop it, then check
                  again.
                </ProductNotice>
                <ProductPanel fill="quiet">
                  <ProductNotice tone="warning">
                    Not available: bubblewrap is missing.
                  </ProductNotice>
                </ProductPanel>
                <ProductNotice tone="error">
                  Setup failed. Check the connection, then try again.
                </ProductNotice>
                <ProductNotice tone="status">
                  Checking the installation...
                </ProductNotice>
                <ProductNotice
                  tone="status"
                  action={
                    <ProductButton
                      density="panel"
                      icon={RotateCcw}
                      pending={activity() === 'Checking the installation...'}
                      onClick={() =>
                        setActivity('Checking the installation...')
                      }
                    >
                      Check again
                    </ProductButton>
                  }
                >
                  Checking the installation...
                </ProductNotice>
                <ProductPanel fill="quiet">
                  <ProductNotice
                    tone="warning"
                    detail="Stop it, then check again."
                  >
                    Another Dinkster installation is running.
                  </ProductNotice>
                </ProductPanel>
              </Section>
              <Section title="Choice descriptions" components="ProductMenu">
                <ProductMenu
                  label="Change build"
                  fill="quiet"
                  items={[
                    {
                      label: 'Recommended build',
                      description: 'Matches the detected graphics card.',
                      selected: true,
                      onSelect: () => setActivity('Recommended build selected'),
                    },
                    {
                      label: 'Alternative build',
                      description:
                        'Use this build when your driver requires an earlier runtime.',
                      selected: false,
                      onSelect: () => setActivity('Alternative build selected'),
                    },
                    {
                      label: 'View build information',
                      onSelect: () => setActivity('Build information selected'),
                    },
                  ]}
                />
              </Section>
            </Match>
            <Match when={route() === '#resource-usage'}>
              <Section title="Card memory" components="ProductResourceUsage">
                <For each={[false, true]}>
                  {(compact) => (
                    <section class="dinkster-resource-card">
                      <header class="dinkster-resource-card-heading">
                        <strong>{compact ? 'RTX 3090' : 'RTX 4090'}</strong>
                        <span class="dinkster-resource-total">
                          <strong>12.0</strong> <span>of 24.0 GB</span>
                        </span>
                      </header>
                      <ProductResourceUsage
                        label={compact ? 'Compact card memory' : 'Card memory'}
                        total={24}
                        segments={[
                          { label: 'Models', value: 9, tone: 'models' },
                          { label: 'Held, unused', value: 1, tone: 'held' },
                          { label: 'Other memory', value: 2, tone: 'other' },
                        ]}
                        samples={[
                          { timestamp: 10_000, used: 2 },
                          { timestamp: 35_000, used: 8 },
                          { timestamp: 70_000, used: 14 },
                          { timestamp: 120_000, used: 12 },
                        ]}
                        now={120_000}
                        limit={22}
                        format={(value) => formatByteSize(value * 1024 ** 3)}
                        historyLabel="Last 2 minutes"
                        limitLabel="Limit"
                        compact={compact}
                      />
                      <dl class="dinkster-resource-live">
                        <div>
                          <dt>Busy</dt>
                          <dd>73%</dd>
                        </div>
                        <div>
                          <dt>Temperature</dt>
                          <dd>61 C</dd>
                        </div>
                        <div>
                          <dt>Power</dt>
                          <dd>310 W</dd>
                        </div>
                      </dl>
                    </section>
                  )}
                </For>
              </Section>
              <Section title="Loaded model actions" components="ProductButton">
                <For each={[false, true]}>
                  {(inUse) => (
                    <div class="dinkster-resource-model">
                      <span>Flux model</span>
                      <span>3.0 GB</span>
                      <span class="dinkster-resource-model-action">
                        <span aria-hidden="true">Unload</span>
                        <Show
                          when={inUse}
                          fallback={
                            <ProductButton density="panel" icon={MemoryStick}>
                              Unload
                            </ProductButton>
                          }
                        >
                          <span>In use</span>
                        </Show>
                      </span>
                    </div>
                  )}
                </For>
              </Section>
              <Section
                title="Partial telemetry"
                components="ProductResourceUsage"
              >
                <ProductResourceUsage
                  label="Card reporting usage only"
                  total={16}
                  segments={[{ label: 'Used', value: 5, tone: 'other' }]}
                  samples={[]}
                  now={120_000}
                  format={(value) => formatByteSize(value * 1024 ** 3)}
                  historyLabel="Last 2 minutes"
                  limitLabel="Limit"
                />
              </Section>
              <Section
                title="Pending memory breakdown"
                components="ProductResourceUsage"
              >
                <For each={['Loading...', 'not available']}>
                  {(unknownLabel) => (
                    <ProductResourceUsage
                      label="Measured usage with unknown model memory"
                      total={16}
                      used={7}
                      unknownLabel={unknownLabel}
                      segments={[
                        { label: 'Models', value: undefined, tone: 'models' },
                        { label: 'Held, unused', value: 1, tone: 'held' },
                        {
                          label: 'Other memory',
                          value: undefined,
                          tone: 'other',
                        },
                      ]}
                      samples={[]}
                      now={120_000}
                      format={(value) => formatByteSize(value * 1024 ** 3)}
                      historyLabel="Last 2 minutes"
                      limitLabel="Limit"
                    />
                  )}
                </For>
              </Section>
            </Match>
            <Match when={route() === '#desktop-about'}>
              <Section
                title="Native window chrome"
                components="ProductWindowChrome"
              >
                <ProductLink href="#window-toolbar">
                  Inspect responsive window toolbar
                </ProductLink>
                <ProductLink href="#editor-bar">
                  Inspect the editor bar and left bar
                </ProductLink>
                <ProductLink href="#projects">
                  Inspect the projects page
                </ProductLink>
                <ProductLink href="#templates">
                  Inspect the templates page
                </ProductLink>
                <For each={['win32', 'linux', 'darwin'] as const}>
                  {(platform) => {
                    const [error, setError] = createSignal(true)
                    const [notification, setNotification] = createSignal<
                      { message: string } | undefined
                    >({ message: 'Project changes saved.' })
                    return (
                      <div class="dinkster-stack">
                        <span class="dinkster-metadata">
                          {platform === 'darwin'
                            ? 'macOS'
                            : platform === 'win32'
                              ? 'Windows'
                              : 'Linux'}
                        </span>
                        <div class="dinkster-desktop-preview">
                          <ProductWindowChrome
                            title="Dinkster Desktop"
                            platform={platform}
                            qa
                            development
                          />
                          <div class="dinkster-page">
                            <Show when={error()}>
                              <ProductErrorBanner
                                onDismiss={() => setError(false)}
                              >
                                Project changes could not be saved.
                              </ProductErrorBanner>
                            </Show>
                          </div>
                          <ProductToast
                            notification={notification()}
                            onDismiss={() => setNotification(undefined)}
                          />
                        </div>
                      </div>
                    )
                  }}
                </For>
              </Section>
              <Section title="Dark appearance" components="ProductAbout">
                <div class="dinkster-about-preview" data-theme="dark">
                  <ProductAbout
                    title="Dinkster Desktop"
                    version="0.2.8"
                    theme="dark"
                  />
                </div>
              </Section>
              <Section title="QA identity" components="ProductAbout">
                <div class="dinkster-about-preview" data-theme="dark">
                  <ProductAbout
                    title="Dinkster Desktop [QA]"
                    version="0.2.8"
                    theme="dark"
                  />
                </div>
              </Section>
            </Match>
            <Match when={route() === '#canvas'}>
              <CanvasGallery />
            </Match>
            <Match when={route() === '#canvas-chrome'}>
              <Section
                title="Canvas corner, view bar and Run"
                components="CanvasCornerControls, CanvasViewControls, WorkflowQueueControl"
              >
                <CanvasChromeGallery />
              </Section>
            </Match>
            <Match when={route() === '#engine-states'}>
              <Section
                title="Engine states"
                components="EngineRunControl, WorkflowQueueControl"
              >
                <EngineStatesGallery />
              </Section>
            </Match>
            <Match when={route() === '#search'}>
              <SearchGallery />
            </Match>
            <Match when={route() === '#suggestions'}>
              <SuggestionsGallery />
            </Match>
            <Match when={route() === '#result-pictures'}>
              <ResultPicturesGallery />
            </Match>
            <Match when={route() === '#node-search'}>
              <NodeSearchGallery />
            </Match>
            <Match when={route() === '#settings'}>
              <SettingsGallery />
            </Match>
            <Match when={route() === '#storage'}>
              <StorageGallery />
            </Match>
            <Match when={route() === '#models'}>
              <ModelsGallery />
            </Match>
            <Match when={route() === '#log'}>
              <LogGallery />
            </Match>
            <Match when={route() === '#run-controls'}>
              <Section
                title="Run controls"
                components="RunActivityControl, WorkflowQueueControl, RunRow, RunSection, ProductCancelButton"
              >
                <RunControlsGallery />
              </Section>
            </Match>
            <Match when={route() === '#context-menus'}>
              <Section title="Context menus" components="ProductCascadingMenu">
                <ContextMenuGallery />
              </Section>
            </Match>
            <Match when={route() === '#dropdowns'}>
              <SelectGallery />
            </Match>
            <Match when={route() === '#resize'}>
              <ResizeGallery />
            </Match>
            <Match when={route() === '#scrollbars'}>
              <ScrollbarsGallery />
            </Match>
            <Match when={route() === '#dock-tabs'}>
              <DockTabsGallery />
            </Match>
            <Match when={route() === '#search-field'}>
              <Section
                title="Search field"
                components="ProductSearchInput, ProductField, ProductIconButton"
              >
                <ProductField
                  label="Search pictures"
                  description={
                    searchQuery()
                      ? `Matching: ${searchQuery()}`
                      : 'All pictures'
                  }
                >
                  {(attributes) => (
                    <ProductSearchInput
                      {...attributes}
                      clearLabel="Clear picture search"
                      placeholder="Search pictures"
                      value={searchQuery()}
                      onInput={(event) =>
                        setSearchQuery(event.currentTarget.value)
                      }
                    />
                  )}
                </ProductField>
                <ProductField label="Toolbar search">
                  {(attributes) => (
                    <ProductSearchInput
                      {...attributes}
                      density="panel"
                      clearLabel="Clear toolbar search"
                      placeholder="Search pictures"
                      value={searchQuery()}
                      onInput={(event) =>
                        setSearchQuery(event.currentTarget.value)
                      }
                    />
                  )}
                </ProductField>
                <ProductField label="Empty search">
                  {(attributes) => (
                    <ProductSearchInput
                      {...attributes}
                      clearLabel="Clear empty search"
                      placeholder="Search pictures"
                    />
                  )}
                </ProductField>
                <ProductField label="Unavailable search">
                  {(attributes) => (
                    <ProductSearchInput
                      {...attributes}
                      clearLabel="Clear unavailable search"
                      value="Portrait"
                      disabled
                    />
                  )}
                </ProductField>
                <ProductField label="Read-only search">
                  {(attributes) => (
                    <ProductSearchInput
                      {...attributes}
                      clearLabel="Clear read-only search"
                      value="Portrait"
                      readOnly
                    />
                  )}
                </ProductField>
              </Section>
            </Match>
            <Match when={route() === '#tooltips'}>
              <TooltipsGallery />
            </Match>
            <Match
              when={
                route() === '#field-alignment' ||
                route() === '#site-field-alignment'
              }
            >
              <FieldAlignmentGallery />
            </Match>
            <Match when={route() === '#controls'}>
              <Section
                title="Button roles and fills"
                components="ProductButton"
              >
                <p class="dinkster-description">
                  Variant samples only. A page, form or window has at most one
                  bright filled main button, which finishes its job. Removals
                  open a confirmation first.
                </p>
                <For each={['add', 'remove', 'neutral'] as ProductRole[]}>
                  {(intent) => {
                    const label = intent[0]!.toUpperCase() + intent.slice(1)
                    return (
                      <div class="dinkster-actions">
                        <ProductButton
                          intent={intent}
                          onClick={() => complete(`${label} dim chosen`)}
                        >
                          {label} dim
                        </ProductButton>
                        <ProductButton
                          intent={intent}
                          fill="solid"
                          onClick={() => complete(`${label} solid chosen`)}
                        >
                          {label} solid
                        </ProductButton>
                        <ProductButton intent={intent} disabled>
                          {label} disabled
                        </ProductButton>
                        <ProductButton intent={intent} pending>
                          {label} pending
                        </ProductButton>
                        <ProductButton intent={intent} fill="solid" disabled>
                          {label} solid disabled
                        </ProductButton>
                        <ProductButton intent={intent} fill="solid" pending>
                          {label} solid pending
                        </ProductButton>
                      </div>
                    )
                  }}
                </For>
              </Section>
              <Section
                title="Toggle buttons"
                components="ProductButton, ProductIconButton"
              >
                <p class="dinkster-description">
                  Independent toggles keep their label and turn cyan when on.
                </p>
                <For each={['text', 'outline', 'quiet'] as const}>
                  {(kind) => {
                    const [on, setOn] = createSignal(false)
                    return (
                      <div class="dinkster-actions">
                        <span class="dinkster-description">
                          {kind === 'text'
                            ? 'Text'
                            : kind === 'outline'
                              ? 'Outline icon'
                              : 'Quiet icon'}
                        </span>
                        <Show
                          when={kind === 'text'}
                          fallback={
                            <ProductIconButton
                              data-toggle=""
                              fill={kind === 'outline' ? 'outline' : 'quiet'}
                              icon={Repeat}
                              label={
                                kind === 'outline'
                                  ? 'Loop outlined media'
                                  : 'Loop quiet media'
                              }
                              aria-pressed={on()}
                              onClick={() => setOn(!on())}
                            />
                          }
                        >
                          <ProductButton
                            data-toggle=""
                            icon={Repeat}
                            aria-pressed={on()}
                            onClick={() => setOn(!on())}
                          >
                            Loop media
                          </ProductButton>
                        </Show>
                      </div>
                    )
                  }}
                </For>
                <div class="dinkster-actions">
                  <ProductButton
                    data-toggle=""
                    icon={Repeat}
                    aria-pressed="true"
                    disabled
                  >
                    Loop unavailable media
                  </ProductButton>
                  <ProductButton
                    data-toggle=""
                    icon={Repeat}
                    aria-pressed="true"
                    pending
                  >
                    Loop pending media
                  </ProductButton>
                </div>
              </Section>
              <Section
                title="Buttons on every surface"
                components="ProductButton"
              >
                <For each={['Page', 'Panel', 'Raised block', 'Dialog']}>
                  {(surface) => (
                    <div class="dinkster-button-surface" data-surface={surface}>
                      <span>{surface}</span>
                      <div class="dinkster-actions">
                        <ProductButton
                          intent="add"
                          onClick={() => complete('Add chosen')}
                        >
                          Add media
                        </ProductButton>
                        <ProductButton onClick={() => complete('Check chosen')}>
                          Check again
                        </ProductButton>
                        <ProductButton
                          intent="remove"
                          onClick={() => setDialog(true)}
                        >
                          Remove
                        </ProductButton>
                        <ProductButton
                          fill="solid"
                          onClick={() => complete('Set up chosen')}
                        >
                          Set up
                        </ProductButton>
                      </div>
                    </div>
                  )}
                </For>
              </Section>
              <Section
                title="Icon buttons, spinner, icon and link"
                components="ProductIconButton, ProductSpinner, ProductIcon, ProductLink"
              >
                <div class="dinkster-actions">
                  <ProductIconButton
                    label="Add item"
                    icon={Plus}
                    intent="add"
                    onClick={() => complete('Add item chosen')}
                  />
                  <ProductIconButton
                    label="Remove item"
                    data-tooltip-label="Remove this item"
                    icon={Trash2}
                    intent="remove"
                    onClick={() => setDialog(true)}
                  />
                  <ProductIconButton
                    label="Unavailable settings"
                    icon={Settings}
                    disabled
                    onClick={() => {}}
                  />
                  <ProductSpinner label="Pending work" />
                  <ProductIconButton
                    label="Loading preview"
                    icon={Play}
                    pending
                  />
                  <ProductIcon icon={Settings} />
                </div>
                <p class="dinkster-description">
                  A sentence can carry a{' '}
                  <ProductLink href="#lists">link to another page</ProductLink>.
                </p>
              </Section>
              <Section title="Run activity" components="ProductRunActivity">
                <div class="dinkster-actions">
                  <ProductRunActivity
                    running={1}
                    waiting={0}
                    label="1 running"
                  />
                  <ProductRunActivity
                    running={3}
                    waiting={0}
                    label="3 running"
                  />
                  <ProductRunActivity
                    running={0}
                    waiting={2}
                    label="2 queued"
                  />
                  <ProductRunActivity
                    running={1}
                    waiting={2}
                    label="1 running, 2 queued"
                  />
                  <ProductRunActivity
                    running={3}
                    waiting={1}
                    label="3 running, 1 queued"
                  />
                </div>
              </Section>
              <Section title="Run icons" components="ProductRunIcon">
                <div class="dinkster-actions">
                  <span>
                    Idle <ProductRunIcon icon={Settings} />
                  </span>
                  <span>
                    Queued <ProductRunIcon icon={Settings} queued />
                  </span>
                  <span>
                    Running <ProductRunIcon icon={Settings} running />
                  </span>
                  <span>
                    Finished{' '}
                    <ProductRunIcon icon={Settings} result="finished" />
                  </span>
                  <span>
                    Failed <ProductRunIcon icon={Settings} result="failed" />
                  </span>
                </div>
              </Section>
              <Section
                title="Text fields"
                components="ProductField with ProductTextInput, ProductTextArea or ProductSelect"
              >
                <ProductField
                  label="Display name"
                  description="Shown on your account."
                >
                  {(attributes) => (
                    <ProductTextInput
                      {...attributes}
                      placeholder="Enter a name"
                    />
                  )}
                </ProductField>
                <ProductField label="Keep at most">
                  {(attributes) => (
                    <ProductByteSizeInput
                      {...attributes}
                      value={sizeLimit()}
                      minimum={1}
                      onCommit={setSizeLimit}
                    />
                  )}
                </ProductField>
                <ProductField label="Unavailable size limit">
                  {(attributes) => (
                    <ProductByteSizeInput
                      {...attributes}
                      value={4097}
                      disabled
                      onCommit={() => {}}
                    />
                  )}
                </ProductField>
                <ProductField
                  label="Memory budget"
                  description="Enter a size or backend expression. Clear to use Automatic."
                >
                  {(attributes) => (
                    <ProductByteSizeInput
                      {...attributes}
                      allowExpressions
                      value={memoryBudget()}
                      placeholder="Automatic"
                      onCommit={setMemoryBudget}
                    />
                  )}
                </ProductField>
                <ProductField
                  label="Email address"
                  description="A filled field."
                >
                  {(attributes) => (
                    <ProductTextInput
                      {...attributes}
                      type="email"
                      value="alex@example.test"
                    />
                  )}
                </ProductField>
                <ProductField label="Unavailable field">
                  {(attributes) => (
                    <ProductTextInput
                      {...attributes}
                      disabled
                      value="Read-only account"
                    />
                  )}
                </ProductField>
                <ProductField
                  label="Read-only field"
                  description="Selectable, not editable."
                >
                  {(attributes) => (
                    <ProductTextInput
                      {...attributes}
                      readOnly
                      value="dk_live_example"
                    />
                  )}
                </ProductField>
                <ProductField
                  label="Project ID"
                  error="Enter a project ID you own."
                >
                  {(attributes) => (
                    <ProductTextInput {...attributes} value="unknown-project" />
                  )}
                </ProductField>
                <ProductField
                  label="Notes"
                  description="Multiline text uses the same field anatomy."
                >
                  {(attributes) => <ProductTextArea {...attributes} rows={3} />}
                </ProductField>
                <ProductField label="Unavailable notes">
                  {(attributes) => (
                    <ProductTextArea
                      {...attributes}
                      disabled
                      value="Read-only notes"
                    />
                  )}
                </ProductField>
                <ProductField
                  label="Invalid notes"
                  error="Enter a description."
                >
                  {(attributes) => <ProductTextArea {...attributes} value="" />}
                </ProductField>
                <ProductField
                  label="Invalid access"
                  error="Choose an access level."
                >
                  {(attributes) => (
                    <ProductSelect
                      {...attributes}
                      options={[
                        { value: '', label: 'Choose access' },
                        { value: 'read', label: 'Read only' },
                      ]}
                    />
                  )}
                </ProductField>
                <ProductField label="Access">
                  {(attributes) => (
                    <ProductSelect
                      {...attributes}
                      options={[
                        { value: 'read', label: 'Read only' },
                        {
                          value: 'disabled',
                          label: 'Unavailable',
                          disabled: true,
                        },
                        { value: 'mint', label: 'Mint only' },
                      ]}
                    />
                  )}
                </ProductField>
                <ProductField label="Editable choice">
                  {(attributes) => (
                    <ProductSelect
                      {...attributes}
                      editable
                      placeholder="Choose or type a name"
                      options={[
                        { value: 'caption-service', label: 'caption-service' },
                        {
                          value: 'caption-service-work',
                          label: 'caption-service-work',
                        },
                        { value: 'image-host', label: 'image-host' },
                      ]}
                    />
                  )}
                </ProductField>
                <ProductField label="Unavailable choice">
                  {(attributes) => (
                    <ProductSelect
                      {...attributes}
                      disabled
                      options={[{ value: 'read', label: 'Read only' }]}
                    />
                  )}
                </ProductField>
                <ProductField label="Picture">
                  {(attributes) => (
                    <ProductAssetField
                      {...attributes}
                      kind="image"
                      placeholder="Choose image"
                      name="Landscape.png"
                      thumbnail="/templates/diner.jpg"
                    />
                  )}
                </ProductField>
                <ProductField label="Empty picture">
                  {(attributes) => (
                    <ProductAssetField
                      {...attributes}
                      kind="image"
                      placeholder="Choose image"
                    />
                  )}
                </ProductField>
                <ProductField label="Long picture name">
                  {(attributes) => (
                    <ProductAssetField
                      {...attributes}
                      kind="image"
                      placeholder="Choose image"
                      name="A landscape overlooking the coast with mountains in the distance at sunrise.png"
                    />
                  )}
                </ProductField>
                <ProductField label="Video">
                  {(attributes) => (
                    <ProductAssetField
                      {...attributes}
                      kind="video"
                      placeholder="Choose video"
                      name="Coast.mp4"
                      thumbnail="/templates/diner.jpg"
                    />
                  )}
                </ProductField>
                <ProductField label="Sound">
                  {(attributes) => (
                    <ProductAssetField
                      {...attributes}
                      kind="audio"
                      placeholder="Choose audio"
                      name="Waves.flac"
                    />
                  )}
                </ProductField>
                <ProductLink href="#dropdowns">All dropdown states</ProductLink>
              </Section>
              <Section
                title="Choices"
                components="ProductCheckbox, ProductRadio"
              >
                <ProductCheckbox label="Unchecked option" />
                <ProductCheckbox label="Checked option" checked />
                <ProductCheckbox label="Disabled option" disabled />
                <ProductCheckbox
                  label="Disabled checked option"
                  checked
                  disabled
                />
                <ProductRadio label="First choice" name="choices" checked />
                <ProductRadio label="Second choice" name="choices" />
                <ProductRadio
                  label="Unavailable radio"
                  name="disabled-choice"
                  disabled
                />
                <ProductRadio
                  label="Selected unavailable radio"
                  name="selected-disabled"
                  disabled
                  checked
                />
              </Section>
              <Section title="Sliders" components="ProductSlider">
                <ProductField label="Media position">
                  {(attributes) => (
                    <ProductSlider
                      id={attributes.id}
                      ariaLabel="Media position"
                      variant="media"
                      value={sliderValue()}
                      min={0}
                      max={1}
                      step={0.01}
                      onInput={setSliderValue}
                    />
                  )}
                </ProductField>
                <ProductField
                  label="Amount"
                  description="The arrow keys move one step; Home and End select the ends."
                >
                  {(attributes) => (
                    <ProductSlider
                      id={attributes.id}
                      ariaLabel="Amount"
                      ariaDescribedBy={attributes['aria-describedby']}
                      value={sliderValue()}
                      min={0}
                      max={1}
                      step={0.01}
                      onInput={setSliderValue}
                    />
                  )}
                </ProductField>
                <ProductField label="Unavailable amount">
                  {(attributes) => (
                    <ProductSlider
                      id={attributes.id}
                      ariaLabel="Unavailable amount"
                      value={0.65}
                      min={0}
                      max={1}
                      step={0.01}
                      disabled
                      onInput={() => {}}
                    />
                  )}
                </ProductField>
              </Section>
              <Section title="Number fields" components="ProductNumberInput">
                <ProductField label="Duration">
                  {(attributes) => (
                    <ProductNumberInput
                      id={attributes.id}
                      ariaLabel="Duration"
                      value={numberValue()}
                      min={1}
                      max={300}
                      integer
                      unit="s"
                      onCommit={setNumberValue}
                    />
                  )}
                </ProductField>
                <ProductField label="Unavailable duration">
                  {(attributes) => (
                    <ProductNumberInput
                      id={attributes.id}
                      ariaLabel="Unavailable duration"
                      value={12}
                      unit="s"
                      disabled
                    />
                  )}
                </ProductField>
                <ProductField
                  label="Invalid duration"
                  error="Enter a duration between 1 and 300 seconds."
                >
                  {(attributes) => (
                    <ProductNumberInput
                      id={attributes.id}
                      ariaLabel="Invalid duration"
                      ariaDescribedBy={attributes['aria-describedby']}
                      ariaInvalid
                      value="outside the range"
                    />
                  )}
                </ProductField>
                <ProductField
                  label="Amount to save"
                  description="Change the value and press Enter. Finish save completes the pending request."
                >
                  {(attributes) => (
                    <ProductNumberInput
                      id={attributes.id}
                      ariaLabel="Amount to save"
                      ariaDescribedBy={attributes['aria-describedby']}
                      value={savedNumber()}
                      min={0}
                      max={20}
                      integer
                      onCommitAsync={async (raw, stillWanted) => {
                        await new Promise<void>((resolve) =>
                          setFinishNumberSave(() => resolve),
                        )
                        if (stillWanted()) setSavedNumber(raw)
                        setFinishNumberSave(undefined)
                        return true
                      }}
                    />
                  )}
                </ProductField>
                <ProductButton
                  disabled={!finishNumberSave()}
                  onClick={() => finishNumberSave()?.()}
                >
                  Finish save
                </ProductButton>
              </Section>
            </Match>
            <Match when={route() === '#secrets'}>
              <SecretsGallery />
            </Match>
            <Match when={route() === '#forms'}>
              <span class="dinkster-metadata dinkster-mono">ProductForm</span>
              <ProductNotice>
                Save is available only after a change. Undo or a successful save
                returns to the unchanged state.
              </ProductNotice>
              <ProductCheckbox
                label="Reject the next save"
                checked={fail()}
                onChange={(event) => setFail(event.currentTarget.checked)}
              />
              <ProductCheckbox
                label="Refuse the next name as taken"
                checked={refuseName()}
                onChange={(event) => setRefuseName(event.currentTarget.checked)}
              />
              <ProductCheckbox
                label="Show field error"
                checked={invalid()}
                onChange={(event) => setInvalid(event.currentTarget.checked)}
              />
              <ProductForm
                initialValues={{
                  name: 'Alex Morgan',
                  description: 'Personal account',
                  showEmail: false,
                }}
                onSave={async () => {
                  await new Promise((resolve) =>
                    window.setTimeout(resolve, 600),
                  )
                  if (fail()) throw new Error('Gallery refusal')
                  if (refuseName()) {
                    setNameTaken(true)
                    return false
                  }
                  setNameTaken(false)
                  complete('Changes saved')
                  reportProductEvent({
                    type: 'action-completed',
                    route: 'gallery',
                    action: 'save',
                  })
                }}
              >
                {(form) => (
                  <>
                    <ProductField
                      label="Display name"
                      description="Your public name."
                      error={
                        nameTaken()
                          ? 'That name is taken.'
                          : invalid()
                            ? 'Enter a display name.'
                            : ''
                      }
                    >
                      {(attributes) => (
                        <ProductTextInput
                          {...attributes}
                          value={form.values().name}
                          onInput={(event) => {
                            setNameTaken(false)
                            form.setValue('name', event.currentTarget.value)
                          }}
                          disabled={form.pending()}
                          required
                        />
                      )}
                    </ProductField>
                    <ProductField label="Description">
                      {(attributes) => (
                        <ProductTextArea
                          {...attributes}
                          value={form.values().description}
                          onInput={(event) =>
                            form.setValue(
                              'description',
                              event.currentTarget.value,
                            )
                          }
                          disabled={form.pending()}
                        />
                      )}
                    </ProductField>
                    <ProductCheckbox
                      label="Show my email on my profile"
                      checked={form.values().showEmail}
                      onChange={(event) =>
                        form.setValue('showEmail', event.currentTarget.checked)
                      }
                      disabled={form.pending()}
                    />
                    <p class="dinkster-metadata" role="status">
                      {form.pending()
                        ? 'Saving changes'
                        : form.dirty()
                          ? 'Unsaved changes'
                          : 'No unsaved changes'}
                    </p>
                  </>
                )}
              </ProductForm>
            </Match>
            <Match when={route() === '#form-actions'}>
              <ProductSection title="Actions after editing">
                <ProductForm
                  actions="when-dirty"
                  initialValues={{ name: 'Alex Morgan' }}
                  onSave={async () => complete('Changes saved')}
                >
                  {(form) => (
                    <ProductPanel fill="quiet">
                      <ProductField label="Account name">
                        {(attributes) => (
                          <ProductTextInput
                            {...attributes}
                            value={form.values().name}
                            onInput={(event) =>
                              form.setValue('name', event.currentTarget.value)
                            }
                          />
                        )}
                      </ProductField>
                    </ProductPanel>
                  )}
                </ProductForm>
              </ProductSection>
            </Match>
            <Match when={route() === '#count-strips'}>
              <Section title="Count strips" components="ProductCountStrip">
                <For each={['dark'] as const}>
                  {(theme) => {
                    const colors = canvasTypePaintForTheme(theme).typeColors
                    return (
                      <div
                        class="dinkster-panel dinkster-stack"
                        data-theme={theme}
                      >
                        <h3 class="dinkster-heading">Dark</h3>
                        <For
                          each={[
                            'All sizes known',
                            'One size unavailable',
                            'No sizes known',
                          ]}
                        >
                          {(state) => (
                            <div class="dinkster-stack">
                              <h4 class="dinkster-heading">{state}</h4>
                              <ProductCountStrip
                                label={`Model kinds, ${theme}, ${state}`}
                                segments={[
                                  {
                                    label: 'LoRAs',
                                    count: 38,
                                    kind: 'model/lora',
                                  },
                                  {
                                    label: 'Checkpoints',
                                    count: 12,
                                    kind: 'model/checkpoint',
                                  },
                                  {
                                    label: 'ControlNet',
                                    count: 9,
                                    kind: 'model/controlnet',
                                  },
                                  {
                                    label: 'Text encoders',
                                    count: 6,
                                    kind: 'model/text-encoder',
                                  },
                                  {
                                    label: 'VAEs',
                                    count: 4,
                                    kind: 'model/vae',
                                  },
                                  {
                                    label: 'Upscalers',
                                    count: 3,
                                    kind: 'model/upscaler',
                                  },
                                  { label: 'Other', count: 1, kind: 'other' },
                                ].map((segment, index) => {
                                  const bytes =
                                    [16, 64, 9, 6, 4, 3, 1][index]! * 1024 ** 3
                                  return {
                                    ...segment,
                                    ...(state === 'No sizes known'
                                      ? {}
                                      : {
                                          weight:
                                            state === 'One size unavailable' &&
                                            index === 0
                                              ? 0
                                              : bytes,
                                          value:
                                            state === 'One size unavailable' &&
                                            index === 0
                                              ? `${segment.count} models`
                                              : formatByteSize(bytes),
                                        }),
                                    color: Object.hasOwn(
                                      modelKindColorMap,
                                      segment.kind,
                                    )
                                      ? colors[
                                          modelKindColorMap[segment.kind]!
                                        ]!
                                      : semanticTokensForTheme(theme).text
                                          .muted,
                                  }
                                })}
                              />
                            </div>
                          )}
                        </For>
                      </div>
                    )
                  }}
                </For>
              </Section>
            </Match>
            <Match when={route() === '#lists'}>
              <Section
                title="Editable text rows"
                components="ProductTextListEditor"
              >
                <ProductTextListEditor
                  initialValues={['Landscape', 'Portrait', 'Line art']}
                  label="Options"
                  addLabel="Add option"
                  fieldLabel={(index) => `Option ${index + 1}`}
                  moveLabel={(label) => `Move ${label}`}
                  removeLabel={(label) => `Remove ${label}`}
                  onChange={() => {}}
                />
              </Section>
              <Section
                title="Grouped expandable rows"
                components="ProductList, ProductListRow, ProductFacts, ProductMenu"
              >
                <ProductList label="Backend servers" variant="grouped">
                  <ProductListRow
                    title="This computer"
                    trailing="Dinkster, 70 node types"
                    expanded={serverOpen()}
                    onToggle={setServerOpen}
                    action={
                      <ProductMenu
                        label="Server actions"
                        icon={Ellipsis}
                        iconOnly
                        fill="quiet"
                        items={[
                          {
                            label: 'Change access token',
                            onSelect: () =>
                              complete('Change access token chosen'),
                          },
                        ]}
                      />
                    }
                  >
                    <ProductFacts
                      label="This computer"
                      items={[
                        { label: 'Address', value: 'This computer' },
                        { label: 'Engine', value: 'Running' },
                      ]}
                    />
                    <ProductButton
                      density="panel"
                      icon={RefreshCw}
                      onClick={() => complete('Restart engine chosen')}
                    >
                      Restart engine
                    </ProductButton>
                  </ProductListRow>
                  <ProductListRow title="Studio" trailing="Not connected" />
                </ProductList>
              </Section>
              <Section
                title="Plain navigation rows"
                components="ProductList, ProductListRow"
              >
                <ProductList label="Asset folders" variant="plain">
                  <ProductListRow
                    title="Renders"
                    description={
                      <code class="dinkster-mono">
                        /home/name/Portraits/renders
                      </code>
                    }
                    trailing="24 files"
                    onActivate={() => complete('Renders opened')}
                  />
                </ProductList>
              </Section>
              <Section
                title="Separate place cards"
                components="ProductList, ProductListRow, ProductPath"
              >
                <ProductList label="Storage places" variant="cards">
                  <ProductListRow
                    title="Outputs"
                    description={
                      <ProductPath value="/home/sam/Dinkster/Outputs" />
                    }
                    descriptionOutsideAction
                    trailing="24 files"
                    onActivate={() => complete('Outputs opened')}
                  />
                  <ProductListRow
                    title="Imports"
                    description={
                      <ProductPath value="/home/sam/Dinkster/Imports" />
                    }
                    trailing="7 files"
                  />
                </ProductList>
              </Section>
              <Section
                title="Rows with progress"
                components="ProductList, ProductListRow, ProductProgress"
              >
                <ProductList label="Model downloads" variant="plain">
                  <ProductListRow
                    title="Studio checkpoint"
                    description="Checkpoint"
                    trailing="42%"
                    expanded={progressOpen()}
                    onToggle={setProgressOpen}
                    status={
                      <ProductProgress
                        label="Downloading Studio checkpoint"
                        value={0.42}
                      />
                    }
                  >
                    <p class="dinkster-metadata">
                      Download continues when details are closed.
                    </p>
                  </ProductListRow>
                  <ProductListRow
                    title="Pending checkpoint"
                    description="Checkpoint, not downloaded"
                    action={
                      <ProductButton
                        density="panel"
                        icon={Download}
                        aria-label="Download Pending checkpoint, 7.1 GB"
                        intent="add"
                        onClick={() => complete('Checkpoint download chosen')}
                      >
                        7.1 GB
                      </ProductButton>
                    }
                  />
                </ProductList>
              </Section>
              <Section
                title="Installation history"
                components="ProductList, ProductListRow, ProductButton"
              >
                <ProductList label="Main history" variant="timeline">
                  <For each={['Updated Video pack', 'Updated engine and editor', 'Set up Main']}>{(title, index) => {
                    const [expanded, setExpanded] = createSignal(false)
                    return <ProductListRow title={title} description={index() ? 'December 21, 10:15' : '1.0.1 -> 1.0.2 - Yesterday, 14:20'}
                      expanded={expanded()} onToggle={setExpanded} current={index() === 0}
                      trailing={index() === 0 ? 'Current' : undefined}
                      action={index() ? <ProductButton density="panel" onClick={() => complete('Restore review opened')}>Restore</ProductButton> : undefined}>
                      <p class="dinkster-metadata">Engine 0.0.25 - Editor 0.1.2 - Video pack 1.0.2</p>
                    </ProductListRow>
                  }}</For>
                </ProductList>
              </Section>
              <Section
                title="Selectable rows"
                components="ProductList, ProductListRow, ProductButton"
              >
                <ProductButton
                  density="panel"
                  icon={Crosshair}
                  onClick={() => versionButton?.focus()}
                >
                  Focus version
                </ProductButton>
                <ProductList label="Model versions" variant="plain">
                  <ProductListRow
                    title="Studio checkpoint fp16"
                    ref={(element) => {
                      versionButton = element
                    }}
                    tabIndex={-1}
                    pressed={versionSelected()}
                    onActivate={() => setVersionSelected(!versionSelected())}
                  />
                </ProductList>
              </Section>
              <Section
                title="Storage places"
                components="ProductList, ProductListRow, ProductPath, ProductMenu, ProductCountStrip, ProductFacts"
              >
                <div class="storage-folders">
                  <div class="storage-places-heading">
                    <span class="dinkster-metadata">6 TB in 2 places</span>
                    <ProductMenu
                      intent="add"
                      icon={Plus}
                      label="Add"
                      align="end"
                      items={[
                        {
                          label: 'Add a model folder',
                          onSelect: () => complete('Add a model folder chosen'),
                        },
                        {
                          label: 'Add a mount',
                          onSelect: () => complete('Add a mount chosen'),
                        },
                      ]}
                    />
                  </div>
                  <ProductCountStrip
                    label="Places"
                    legend={false}
                    segments={[
                      {
                        label: 'Studio models',
                        count: 60,
                        weight: 6000,
                        value: '6 TB',
                        color:
                          canvasTypePaintForTheme('dark').typeColors
                            .CONTROL_NET!,
                      },
                      {
                        label: 'Renders',
                        count: 24,
                        weight: 400,
                        value: '400 GB',
                        color:
                          canvasTypePaintForTheme('dark').typeColors.IMAGE!,
                      },
                    ]}
                  />
                  <ProductList label="Places" variant="cards">
                    <ProductListRow
                      title={
                        <span class="storage-place-title">
                          <svg
                            class="storage-place-color"
                            aria-hidden="true"
                            width="8"
                            height="8"
                          >
                            <rect
                              width="100%"
                              height="100%"
                              rx="2"
                              fill={
                                canvasTypePaintForTheme('dark').typeColors
                                  .CONTROL_NET!
                              }
                            />
                          </svg>
                          <strong>
                            Studio models folder with a long descriptive name
                          </strong>
                        </span>
                      }
                      trailing="6 TB"
                      expanded={storageOpen()}
                      onToggle={setStorageOpen}
                      descriptionOutsideAction
                      description={
                        <span class="storage-folder-description">
                          <span class="storage-place-facts">
                            <span class="storage-folder-path">
                              <ProductPath value="/home/name/Dinkster/Models" />
                            </span>
                            <span class="storage-place-files">60 files</span>
                          </span>
                          <span class="storage-folder-role">
                            <ProductIcon icon={Download} />
                            Model downloads land here
                          </span>
                        </span>
                      }
                      action={
                        <ProductMenu
                          label="Folder actions"
                          fill="quiet"
                          icon={Ellipsis}
                          iconOnly
                          items={[
                            {
                              label: 'Edit',
                              onSelect: () => complete('Edit folder chosen'),
                            },
                          ]}
                        />
                      }
                    >
                      <ProductFacts
                        label="Model kinds"
                        items={[
                          { label: 'Checkpoints', value: 12 },
                          { label: 'LoRAs', value: 48 },
                        ]}
                      />
                      <ProductButton
                        density="panel"
                        icon={Boxes}
                        onClick={() => complete('Models chosen')}
                      >
                        Show these models
                      </ProductButton>
                    </ProductListRow>
                    <ProductListRow
                      title={
                        <span class="storage-place-title">
                          <svg
                            class="storage-place-color"
                            aria-hidden="true"
                            width="8"
                            height="8"
                          >
                            <rect
                              width="100%"
                              height="100%"
                              rx="2"
                              fill={
                                canvasTypePaintForTheme('dark').typeColors
                                  .IMAGE!
                              }
                            />
                          </svg>
                          <strong>Renders</strong>
                        </span>
                      }
                      trailing="400 GB"
                      onActivate={() => complete('Assets chosen')}
                      descriptionOutsideAction
                      description={
                        <span class="storage-folder-description">
                          <span class="storage-place-facts">
                            <span class="storage-folder-path">
                              <ProductPath value="/home/name/Portraits/renders" />
                            </span>
                            <span class="storage-place-files">24 files</span>
                          </span>
                          <span class="storage-folder-role">
                            <ProductIcon icon={Check} />
                            New saves go here
                          </span>
                        </span>
                      }
                    />
                  </ProductList>
                </div>
              </Section>
              <Section
                title="Bordered list"
                components="ProductList, ProductListRow"
              >
                <ProductList label="Sign-in methods">
                  <ProductListRow
                    title="Password"
                    description="Last updated today"
                    action={
                      <ProductButton
                        onClick={() => complete('Change password chosen')}
                      >
                        Change
                      </ProductButton>
                    }
                  />
                  <ProductListRow
                    title="Security key"
                    description="Not configured"
                    action={
                      <ProductButton
                        intent="add"
                        onClick={() => complete('Add security key chosen')}
                      >
                        Add key
                      </ProductButton>
                    }
                  />
                  <ProductListRow
                    title="alex.with.a.long.address.for.layout@example.test"
                    description="A long row wraps its content without wrapping its action label."
                    action={
                      <ProductButton
                        intent="remove"
                        onClick={() => setDialog(true)}
                      >
                        Remove
                      </ProductButton>
                    }
                  />
                </ProductList>
              </Section>
              <Section
                title="Rows to pick from"
                components=".dinkster-list-rows, .dinkster-list-row"
              >
                <ul class="dinkster-list-rows" aria-label="Recent workflows">
                  <li class="dinkster-list-row">
                    <span class="dinkster-list-row-name">Portrait upscale</span>
                    <span class="dinkster-list-row-detail">
                      Edited 2 hours ago
                    </span>
                  </li>
                  <li class="dinkster-list-row" aria-current="true">
                    <span class="dinkster-list-row-name">
                      Product shots, studio light
                    </span>
                    <span class="dinkster-list-row-detail">Open now</span>
                  </li>
                  <li class="dinkster-list-row" data-state="opening">
                    <span class="dinkster-list-row-name">Landscape batch</span>
                    <span class="dinkster-list-row-detail">Opening...</span>
                  </li>
                  <li class="dinkster-list-row" data-state="failed">
                    <span class="dinkster-list-row-name">
                      Old inpainting setup
                    </span>
                    <span class="dinkster-list-row-detail">
                      <ProductIcon icon={TriangleAlert} />
                      Could not open: a node pack is missing
                    </span>
                  </li>
                  <li class="dinkster-list-row">
                    <span class="dinkster-list-row-name">
                      A workflow with a much longer name that wraps onto a
                      second line in a narrow panel
                    </span>
                    <span class="dinkster-list-row-detail">
                      Edited yesterday
                    </span>
                  </li>
                </ul>
              </Section>
              <Section title="Table" components="ProductTable">
                <ProductTable
                  label="Published packages"
                  columns={[
                    {
                      label: 'Package',
                      cell: (row: { name: string; version: string }) =>
                        row.name,
                    },
                    { label: 'Version', cell: (row) => row.version },
                    {
                      label: 'Action',
                      cell: () => (
                        <ProductButton
                          onClick={() => complete('Package opened')}
                        >
                          View
                        </ProductButton>
                      ),
                    },
                  ]}
                  rows={[
                    { name: 'Image tools', version: '1.2.0' },
                    {
                      name: 'Audio tools with a longer package name',
                      version: '2.0.1',
                    },
                  ]}
                />
              </Section>
              <Section
                title="Empty and loading"
                components="ProductPanelMessage, ProductLoading"
              >
                <ProductPanelMessage
                  tone="empty"
                  message="No API keys yet."
                  action={
                    <ProductButton
                      intent="add"
                      onClick={() => complete('Create key chosen')}
                    >
                      Create key
                    </ProductButton>
                  }
                />
                <ProductLoading label="Loading packages" />
                <ProductPanelMessage
                  tone="empty"
                  message="No matching packages."
                />
                <ProductTable
                  label="Empty package table"
                  columns={[{ label: 'Package', cell: (row: string) => row }]}
                  rows={[]}
                />
              </Section>
              <Section
                title="Panel messages"
                components="ProductPanelMessage, ProductButton"
              >
                <ProductPanelMessage
                  tone="info"
                  message="Restart the engine to use these folder changes"
                  action={
                    <ProductButton
                      density="panel"
                      icon={RefreshCw}
                      onClick={() => complete('Engine restart chosen')}
                    >
                      Restart engine
                    </ProductButton>
                  }
                />
                <ProductPanelMessage
                  tone="warning"
                  message="Engine not connected"
                  action={
                    <ProductButton
                      density="panel"
                      icon={RotateCcw}
                      onClick={() => complete('Connection retry chosen')}
                    >
                      Retry
                    </ProductButton>
                  }
                />
                <ProductPanelMessage
                  tone="error"
                  message="Could not load runs"
                  action={
                    <ProductButton
                      density="panel"
                      icon={RotateCcw}
                      onClick={() => complete('Read retry chosen')}
                    >
                      Retry
                    </ProductButton>
                  }
                />
                <ProductPanelMessage
                  tone="empty"
                  message="No packs installed"
                />
              </Section>
              <Section
                title="Message actions"
                components="ProductPanelMessage, ProductNotice, ProductButton"
              >
                <p class="dinkster-description">
                  {rules.messages.layout.placement}{' '}
                  {rules.messages.layout.width}
                </p>
                <ProductPanelMessage
                  tone="warning"
                  message="Engine not connected"
                  action={
                    <ProductButton
                      density="panel"
                      icon={RotateCcw}
                      onClick={() => complete('Connection retry chosen')}
                    >
                      Retry
                    </ProductButton>
                  }
                />
                <div class="dinkster-gallery-message-host">
                  <ProductPanelMessage
                    tone="error"
                    message="Could not load runs"
                    action={
                      <ProductButton
                        density="panel"
                        icon={RotateCcw}
                        onClick={() => complete('Read retry chosen')}
                      >
                        Retry
                      </ProductButton>
                    }
                  />
                </div>
                <div class="dinkster-gallery-message-host">
                  <ProductNotice
                    tone="warning"
                    detail="Prepare the private distribution before starting this engine."
                    action={
                      <ProductButton
                        density="panel"
                        icon={Wrench}
                        onClick={() => complete('Preparation chosen')}
                      >
                        Prepare
                      </ProductButton>
                    }
                    onDismiss={() => complete('Notice dismissed')}
                  >
                    The engine is not ready
                  </ProductNotice>
                </div>
                <p class="dinkster-description">
                  {rules.messages.layout.exceptions}
                </p>
              </Section>
              <Section
                title="Fitted message panel"
                components="ProductPanel, ProductNotice, ProductButton"
              >
                <ProductPanel fill="quiet" fit="message">
                  <div class="dinkster-stack">
                    <p class="dinkster-description">
                      This explanation wraps within the message panel instead of
                      stretching its background across the page.
                    </p>
                    <ProductNotice
                      tone="warning"
                      detail="Prepare the private distribution before starting this engine."
                      action={
                        <ProductButton
                          icon={Wrench}
                          onClick={() => complete('Preparation chosen')}
                        >
                          Prepare
                        </ProductButton>
                      }
                    >
                      The engine is not ready
                    </ProductNotice>
                  </div>
                </ProductPanel>
              </Section>
            </Match>
            <Match when={route() === '#message-names'}>
              <Section
                title="Names in messages"
                components="ProductMessageText, ProductNodeName, ProductNameChip"
              >
                <MessageNamesGallery />
              </Section>
            </Match>
            <Match when={route() === '#refusals'}>
              <Section title="Failed button press" components="ProductRefusal">
                {(() => {
                  const failure = createActionFailure()
                  return (
                    <>
                      <ProductButton
                        icon={Download}
                        onClick={(event) =>
                          failure.show(
                            event.currentTarget,
                            'The download could not be completed.',
                          )
                        }
                      >
                        Download
                      </ProductButton>
                      <failure.Notice />
                    </>
                  )
                })()}
              </Section>
              <Section title="Pointer refusals" components="ProductRefusal">
                <ProductButton
                  onClick={(event) =>
                    setRefusal({ x: event.clientX, y: event.clientY })
                  }
                >
                  Show pointer refusal
                </ProductButton>
                <Show when={refusal()} keyed>
                  {(point) => (
                    <ProductRefusal
                      balanced
                      ref={(element) =>
                        queueMicrotask(() => {
                          const box = element.getBoundingClientRect()
                          element.style.left = `${Math.max(12, Math.min(point.x, window.innerWidth - box.width - 12))}px`
                          element.style.top = `${Math.max(12, Math.min(point.y, window.innerHeight - box.height - 12))}px`
                        })
                      }
                      onDismiss={() => setRefusal(undefined)}
                    >
                      Desktop is still working. Try again when it is done.
                    </ProductRefusal>
                  )}
                </Show>
              </Section>
              <Section
                title="Pointer choices"
                components="ProductPointerChoice"
              >
                <ProductButton
                  onClick={(event) =>
                    setPointerChoice({ x: event.clientX, y: event.clientY })
                  }
                >
                  Show pointer choice
                </ProductButton>
                <Show when={pointerChoice()} keyed>
                  {(point) => (
                    <ProductPointerChoice
                      ref={(element) =>
                        queueMicrotask(() => {
                          const box = element.getBoundingClientRect()
                          element.style.left = `${Math.max(12, Math.min(point.x, window.innerWidth - box.width - 12))}px`
                          element.style.top = `${Math.max(12, Math.min(point.y, window.innerHeight - box.height - 12))}px`
                        })
                      }
                      message="sunset.png holds a workflow"
                      onDismiss={() => setPointerChoice(undefined)}
                      actions={[
                        {
                          label: 'Open its workflow',
                          icon: Workflow,
                          onSelect: () => setPointerChoice(undefined),
                        },
                        {
                          label: 'Use as image',
                          icon: ImageIcon,
                          onSelect: () => setPointerChoice(undefined),
                        },
                      ]}
                    />
                  )}
                </Show>
              </Section>
            </Match>
            <Match when={route() === '#toasts'}>
              <Section
                title="Toast stack"
                components="ProductToastStack, ProductFixesNotice"
              >
                <ToastGallery />
              </Section>
            </Match>
            <Match when={route() === '#messages'}>
              <Section
                title="Menus"
                components="ProductMenu, ProductAccountMenu"
              >
                <div class="dinkster-actions">
                  <ProductMenu
                    label="Package actions"
                    items={[
                      {
                        label: 'View package',
                        keys: ['Ctrl', 'Shift', '1'],
                        onSelect: () => complete('Package viewed'),
                      },
                      {
                        label: 'Add version',
                        intent: 'add',
                        icon: Plus,
                        onSelect: () => complete('Add version chosen'),
                      },
                      {
                        label: 'Unavailable action',
                        disabled: true,
                        onSelect: () => {},
                      },
                      {
                        label: 'Remove package',
                        intent: 'remove',
                        icon: Trash2,
                        onSelect: () => setDialog(true),
                      },
                    ]}
                  />
                  <ProductMenu
                    label="Unavailable actions"
                    items={[
                      {
                        label: 'Unavailable item',
                        disabled: true,
                        onSelect: () => {},
                      },
                    ]}
                  />
                  <ProductAccountMenu
                    name="Alex Morgan"
                    email="alex@example.test"
                    onSignOut={() => complete('Signed out')}
                  />
                  <ProductMenu
                    label={`Type: ${quietType().toLowerCase()}`}
                    fill="quiet"
                    items={['Any type', 'Image', 'String'].map((type) => ({
                      label: type,
                      selected: type === quietType(),
                      onSelect: () => setQuietType(type),
                    }))}
                  />
                </div>
              </Section>
              <Section
                title="Messages"
                components="ProductNotice, ProductErrorBanner, ProductToast, ProductField"
              >
                <ProductLink href="#toasts">Toast stack examples</ProductLink>
                <ProductNotice>
                  This is a standing page notice. It has no dismiss action.
                </ProductNotice>
                <ProductNotice tone="warning">
                  QA environment. This is a warning-tone standing notice.
                </ProductNotice>
                <Show
                  when={error()}
                  fallback={
                    <ProductButton onClick={() => setError(true)}>
                      Show error banner
                    </ProductButton>
                  }
                >
                  <ProductErrorBanner onDismiss={() => setError(false)}>
                    The request could not be completed. Try again.
                  </ProductErrorBanner>
                </Show>
                <ProductButton
                  onClick={() => setToast({ message: 'Changes saved' })}
                >
                  Show success toast
                </ProductButton>
                <ProductField
                  label="Invalid value"
                  error="Check this value before continuing."
                >
                  {(attributes) => (
                    <ProductTextInput {...attributes} value="Invalid" />
                  )}
                </ProductField>
              </Section>
            </Match>
            <Match when={route() === '#signed-out'}>
              <ProductSection title="Page without account navigation">
                <p class="dinkster-description">
                  The shared shell keeps its full-width top bar without an empty
                  sidebar or a navigation toggle when no pages are supplied.
                </p>
                <ProductLink href="#account-data">
                  Return to the gallery
                </ProductLink>
              </ProductSection>
            </Match>
            <Match when={route() === '#account-data'}>
              <Section title="Account facts" components="ProductFacts">
                <ProductFacts
                  label="Account details"
                  items={[
                    { label: 'Username', value: 'alex' },
                    {
                      label: 'Email',
                      value: 'alex.with.a.long.address.for.layout@example.test',
                    },
                    {
                      label: 'Verification',
                      value: (
                        <ProductLink href="#messages">Verify email</ProductLink>
                      ),
                    },
                  ]}
                />
              </Section>
              <Section
                title="Show-once value"
                components="ProductCopyValue with ProductCodeBlock"
              >
                <ProductNotice>
                  This is a public sample, not a usable credential. A real page
                  clears a show-once value when you leave it.
                </ProductNotice>
                <ProductCopyValue
                  label="Example API key"
                  value="dk_sample_not_a_credential_abcdefghijklmnopqrstuvwxyz0123456789_abcdefghijklmnopqrstuvwxyz0123456789"
                  onCopied={() => complete('Copied.')}
                />
              </Section>
              <Section
                title="Terminal commands"
                components="ProductCommandBlock"
              >
                <p>Run these in a terminal, in order.</p>
                <ProductCommandBlock value="sudo apt install apparmor-profiles" />
                <ProductCommandBlock value="sudo ln -s /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/bwrap" />
                <ProductCommandBlock value="sudo apparmor_parser -r /etc/apparmor.d/bwrap" />
              </Section>
              <Section
                title="Copy menus"
                components="ProductMenu, ProductContextMenu"
              >
                <p>
                  Menus close immediately. Refusal labels stay by a surviving
                  trigger; right-click menus use a short toast.
                </p>
                <div class="dinkster-actions">
                  <ProductMenu
                    label="Copy menu"
                    icon={Ellipsis}
                    iconOnly
                    items={[
                      {
                        label: 'Copy details',
                        copy: true,
                        onSelect: () =>
                          Promise.reject(new Error('Clipboard refused')),
                      },
                    ]}
                  />
                  <ProductContextMenu
                    label="Copy context menu"
                    items={[
                      {
                        label: 'Copy details',
                        copy: true,
                        onSelect: () =>
                          Promise.reject(new Error('Clipboard refused')),
                      },
                    ]}
                  >
                    <span>Right-click for Copy details</span>
                  </ProductContextMenu>
                </div>
              </Section>
              <Section title="Copy feedback" components="ProductCopyButton">
                <p>
                  Copy keeps its word and ordinary width. For two seconds, its
                  icon shows a check on success or an error mark on refusal,
                  with a Could not copy tooltip.
                </p>
                <div class="dinkster-actions">
                  <ProductCopyButton
                    fill="outline"
                    label="Copy path"
                    copy={() => Promise.reject(new Error('Clipboard refused'))}
                  />
                  <ProductCopyButton
                    fill="outline"
                    label="Copy image"
                    iconOnly
                    copy={() => Promise.reject(new Error('Clipboard refused'))}
                  />
                  <ProductCopyButton
                    fill="outline"
                    label="Copy value"
                    iconOnly
                    copy={() => Promise.resolve()}
                  />
                </div>
              </Section>
              <Section title="Recovery codes" components="ProductCodeBlock">
                <ProductCodeBlock
                  label="Example recovery codes"
                  value={'sample-1234\nsample-5678\nsample-9012'}
                />
              </Section>
              <Section title="Authenticator setup" components="ProductQrCode">
                <ProductQrCode
                  src="./qr-example.svg"
                  alt="Example QR code linking to dinkster.org, not an enrollment secret"
                />
              </Section>
              <Section
                title="Inactive history"
                components="ProductPanel, ProductDisclosure, ProductList"
              >
                <ProductPanel fill="quiet">
                  <ProductDisclosure title="Revoked tokens (1)">
                    <ProductList label="Revoked tokens" variant="plain">
                      <ProductListRow
                        title="Old publishing token"
                        description="Revoked today"
                      />
                    </ProductList>
                  </ProductDisclosure>
                </ProductPanel>
                <ProductPanel fill="quiet">
                  <ProductDisclosure title="Expired tokens (1)" open>
                    <ProductList label="Expired tokens" variant="plain">
                      <ProductListRow
                        title="Release token"
                        description="Expired yesterday"
                      />
                    </ProductList>
                  </ProductDisclosure>
                </ProductPanel>
              </Section>
              <Section
                title="Signed-out shell"
                components="ProductShell with empty navigation"
              >
                <ProductLink href="#signed-out">
                  View shell without account navigation
                </ProductLink>
              </Section>
            </Match>
            <Match when={route() === '#confirmations'}>
              <Section title="Popup" components="ProductConfirmation">
                <div class="dinkster-gallery-message-host">
                  <ProductConfirmation
                    surface="popup"
                    consequence="Everyone keeps their own copy."
                    actionLabel="Stop"
                    intent="remove"
                    onConfirm={() => complete('Sharing stopped')}
                    onCancel={() => complete('Sharing kept')}
                  />
                </div>
              </Section>
              <Section title="In place" components="ProductConfirmation">
                <ProductList label="Backend above the question">
                  <ProductListRow title="Local" description="This computer" />
                </ProductList>
                <ProductConfirmation
                  title={'Remove "Studio B"?'}
                  consequence="Studio B and its saved access tokens are removed from this project. No files are deleted."
                  actionLabel="Remove backend"
                  intent="remove"
                  pending={pending()}
                  onConfirm={async () => {
                    setPending(true)
                    await new Promise((resolve) =>
                      window.setTimeout(resolve, 600),
                    )
                    setPending(false)
                    complete('Key removed')
                  }}
                  onCancel={() => complete('Removal cancelled')}
                />
                <ProductList label="Backend below the question">
                  <ProductListRow
                    title="Render farm"
                    description="Disconnected"
                  />
                </ProductList>
              </Section>
              <Section
                title="Something is lost"
                components="ProductConfirmationDialog"
              >
                <ProductButton intent="remove" onClick={() => setDialog(true)}>
                  Review removal
                </ProductButton>
                <ProductButton onClick={() => setWideDialog(true)}>
                  Open wide dialog
                </ProductButton>
              </Section>
              <For
                each={[
                  { id: 'several' as const, title: 'Several things' },
                  { id: 'safe' as const, title: 'Nothing is lost' },
                  { id: 'folder' as const, title: 'Folder path' },
                  { id: 'working' as const, title: 'Working' },
                  { id: 'failed' as const, title: 'Failed' },
                ]}
              >
                {(example) => (
                  <Section
                    title={example.title}
                    components="ProductConfirmationDialog"
                  >
                    <ProductButton
                      onClick={() => {
                        setConfirmationCase(example.id)
                        setPending(example.id === 'working')
                        setDialog(true)
                        if (example.id === 'working')
                          window.setTimeout(() => setPending(false), 600)
                      }}
                    >
                      Review {example.title.toLowerCase()}
                    </ProductButton>
                    <Show when={example.id === 'folder'}>
                      <ProductButton
                        onClick={() => {
                          setConfirmationCase('tracking')
                          setDialog(true)
                        }}
                      >
                        Review list removal
                      </ProductButton>
                    </Show>
                  </Section>
                )}
              </For>
              <Section
                title="Replaced built-in text"
                components="ProductStringsProvider"
              >
                <ProductStringsProvider
                  strings={{ ...testProductStrings, cancel: 'Keep the key' }}
                >
                  <ProductConfirmation
                    consequence="A product replaces the text the components supply, such as for another language."
                    actionLabel="Remove this key"
                    intent="remove"
                    onConfirm={() => setDialog(true)}
                    onCancel={() => complete('Key kept')}
                  />
                </ProductStringsProvider>
              </Section>
              <Section
                title="App modal surface"
                components="ProductModalSurface"
              >
                <For each={['ordinary', 'bare', 'blocked', 'late'] as const}>
                  {(kind) => (
                    <ProductButton
                      onClick={() => {
                        setModalControlReady(false)
                        setModalSurface(kind)
                      }}
                    >
                      {kind === 'ordinary'
                        ? 'Open ordinary modal'
                        : kind === 'bare'
                          ? 'Open bare modal'
                          : kind === 'blocked'
                            ? 'Open blocked modal'
                            : 'Open late-content modal'}
                    </ProductButton>
                  )}
                </For>
              </Section>
            </Match>
          </Switch>
        </Show>
        <Show
          when={
            route() !== '#canvas' &&
            route() !== '#page-loading' &&
            route() !== '#project-loading'
          }
        >
          <p class="dinkster-metadata" role="status">
            {activity()}
          </p>
        </Show>
      </ProductPage>
      <ProductToast
        notification={toast()}
        onDismiss={() => setToast(undefined)}
      />
      <Show when={modalSurface()} keyed>
        {(kind) => (
          <ProductModalSurface
            title={
              kind === 'ordinary'
                ? 'Ordinary modal'
                : kind === 'bare'
                  ? 'Bare modal'
                  : kind === 'blocked'
                    ? 'Blocked modal'
                    : 'Late-content modal'
            }
            modalId={`gallery-${kind}`}
            bare={kind === 'bare'}
            dismissBlocked={kind === 'blocked'}
            focusArrives={kind === 'late'}
            onRequestClose={() => setModalSurface(undefined)}
          >
            <div class="dinkster-gallery-modal-body dinkster-stack">
              <Show when={kind === 'bare'}>
                <h2 class="dinkster-heading">Bare modal</h2>
              </Show>
              <p class="dinkster-description">
                {kind === 'bare'
                  ? 'The content supplies its own heading and close action.'
                  : kind === 'blocked'
                    ? 'Escape, the backdrop and the header close button cannot dismiss this modal.'
                    : kind === 'late'
                      ? 'The dialog holds focus until its first field arrives, unless you move focus.'
                      : 'Escape, the backdrop and the header close button dismiss this modal.'}
              </p>
              <Show
                when={kind === 'late'}
                fallback={
                  <ProductField label="Name">
                    {(attributes) => (
                      <ProductTextInput id={attributes.id} value="Portrait" />
                    )}
                  </ProductField>
                }
              >
                <Show
                  when={modalControlReady()}
                  fallback={
                    <ProductButton onClick={() => setModalControlReady(true)}>
                      Load field
                    </ProductButton>
                  }
                >
                  <ProductField label="Arrived name">
                    {(attributes) => (
                      <ProductTextInput
                        id={attributes.id}
                        ref={focusOnArrival}
                        value="Portrait"
                      />
                    )}
                  </ProductField>
                </Show>
              </Show>
              <ProductButton onClick={() => setModalSurface(undefined)}>
                {kind === 'blocked' ? 'Finish' : 'Close modal'}
              </ProductButton>
            </div>
          </ProductModalSurface>
        )}
      </Show>
      <Show when={dialog()}>
        <ProductConfirmationDialog
          title={
            confirmationCase() === 'several'
              ? 'Close 3 other tabs?'
              : confirmationCase() === 'safe'
                ? 'Show "strength" on Portrait fix?'
                : confirmationCase() === 'folder'
                  ? 'Delete folder "archive"?'
                  : confirmationCase() === 'tracking'
                    ? 'Remove "archive" from list?'
                    : 'Remove "Studio B"?'
          }
          pending={pending()}
          pendingMessage={
            confirmationCase() === 'working' ? 'Working...' : undefined
          }
          consequence={
            confirmationCase() === 'folder' ||
            confirmationCase() === 'tracking' ? (
              <span class="dinkster-stack">
                <span class="dinkster-list-row-detail dinkster-mono" dir="ltr">
                  /home/artist/production/landscapes/retained-materials/archive
                </span>
                <span>
                  {confirmationCase() === 'tracking'
                    ? 'Dinkster stops tracking this folder. Nothing on disk changes.'
                    : 'The folder and its 14 files (96 MB) are removed from disk.'}
                </span>
              </span>
            ) : confirmationCase() === 'several' ? (
              'Two of them have unsaved changes, which will be lost.'
            ) : confirmationCase() === 'safe' ? (
              'The row is added to each subgraph on the way up. A subgraph used in several places gets it in every place.'
            ) : (
              'Studio B and its saved access tokens are removed from this project. No files are deleted.'
            )
          }
          actionLabel={
            confirmationCase() === 'tracking'
              ? 'Remove from list'
              : confirmationCase() === 'folder'
                ? 'Delete folder and files'
                : confirmationCase() === 'several'
                  ? 'Close and discard'
                  : confirmationCase() === 'safe'
                    ? 'Show on Portrait fix'
                    : 'Remove backend'
          }
          actionFill={confirmationCase() === 'tracking' ? 'outline' : 'solid'}
          intent={
            confirmationCase() === 'tracking'
              ? 'neutral'
              : confirmationCase() === 'safe'
                ? 'add'
                : 'remove'
          }
          items={
            confirmationCase() === 'several'
              ? [
                  {
                    name: 'Valley matte paintings',
                    outcome: 'Unsaved changes',
                  },
                  {
                    name: 'Film grain experiments',
                    outcome: 'Unsaved changes',
                  },
                ]
              : confirmationCase() === 'safe'
                ? [
                    {
                      name: 'Blend detail',
                      detail: 'used in 2 places',
                      outcome: 'Already has it',
                    },
                    {
                      name: 'Detail pass',
                      detail: 'used in 2 places',
                      outcome: 'Gets the row',
                    },
                    {
                      name: 'Portrait fix',
                      detail: 'used in 3 places',
                      outcome: 'Gets the row',
                    },
                  ]
                : undefined
          }
          error={
            confirmationCase() === 'failed'
              ? 'Studio B was not removed. The library did not answer.'
              : undefined
          }
          onConfirm={async () => {
            setPending(true)
            await new Promise((resolve) => window.setTimeout(resolve, 600))
            setPending(false)
            setDialog(false)
            setConfirmationCase('one')
            complete('Item removed')
          }}
          onCancel={() => {
            setDialog(false)
            setConfirmationCase('one')
          }}
        />
      </Show>
      <Show when={wideDialog()}>
        <ProductDialog
          title="Diagnostics"
          size="wide"
          onDismiss={() => setWideDialog(false)}
        >
          <ProductCodeBlock
            label="Output"
            value="Startup complete. All services are available and ready to accept requests."
          />
        </ProductDialog>
      </Show>
    </ProductShell>
  )
}

// The same width at which the stylesheet switches to the narrow layout.
const narrowQuery = matchMedia(
  `(max-width: ${components.layout.sidebarBreakpoint}px)`,
)

function WindowToolbarGallery() {
  const [state, setState] = createSignal('idle')
  const [shortcut, setShortcut] = createSignal('Ctrl+K')
  const [runActivity, setRunActivity] = createSignal('idle')
  const runCounts = () => ({
    running:
      runActivity() === 'multiple' ? 3 : runActivity() === 'running' ? 1 : 0,
    waiting: runActivity() === 'idle' ? 0 : 2,
  })
  const runSummary = () =>
    `${runCounts().running} running, ${runCounts().waiting} queued`
  const [brand, setBrand] = createSignal('menu')
  const [projectName, setProjectName] = createSignal('Sample project')
  const [account, setAccount] = createSignal('none')
  const [rightAttention, setRightAttention] = createSignal('none')
  const rightPanelAttention = (): ProductAttention | undefined =>
    rightAttention() === 'info'
      ? { count: 1, tone: 'info', label: '1 message' }
      : rightAttention() === 'warning'
        ? { count: 2, tone: 'warning', label: '2 warnings' }
        : rightAttention() === 'problem'
          ? { count: 3, tone: 'problem', label: '3 problems' }
          : undefined
  const [visible, setVisible] = createSignal<Record<string, boolean>>({
    'Left panel': true,
    'Bottom panel': false,
    'Right panel': true,
    'Left bar': true,
    'Status bar': true,
  })
  const panels = [
    ['Left panel', PanelLeft],
    ['Bottom panel', PanelBottom],
    ['Right panel', PanelRight],
  ] as const
  const toggle = (label: string) => {
    setVisible((value) => ({ ...value, [label]: !value[label] }))
    setActivity(`${label} ${visible()[label] ? 'shown' : 'hidden'}`)
  }
  const [activity, setActivity] = createSignal('No action yet')
  return (
    <main class="dinkster-stack">
      <ProductPage
        title="Window toolbar"
        description="Shared native geometry and responsive actions; these previews do not exercise OS controls."
      >
        <ProductLink href="#desktop-about">
          Back to Desktop information
        </ProductLink>
        <ProductSection title="Shortcut keys">
          <div class="dinkster-stack">
            <span class="dinkster-description">Compact</span>
            <div class="dinkster-search-row-keys">
              <ProductShortcut keys="Ctrl+Shift+O" />
              <ProductShortcut keys="Cmd+," />
              <ProductShortcut keys={['Alt', '+']} />
            </div>
          </div>
          <div class="dinkster-stack">
            <span class="dinkster-description">Settings</span>
            <ProductShortcut keys="Ctrl+Shift+O" size="settings" />
          </div>
          <div class="dinkster-stack">
            <span class="dinkster-description">Two presses in sequence</span>
            <div class="dinkster-search-row-keys">
              <ProductShortcut keys="Ctrl+K" />
              <ProductShortcut keys="Ctrl+C" />
            </div>
          </div>
          <p class="dinkster-description">
            <ProductShortcutText text="Pan moves the canvas; `Ctrl+wheel` zooms. `Cmd+,` opens settings." />
          </p>
        </ProductSection>
        <ProductField label="Execution state">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              value={state()}
              onChange={setState}
              options={['idle', 'running', 'pending'].map((value) => ({
                value,
                label: value,
              }))}
            />
          )}
        </ProductField>
        <ProductField label="All-workflow activity">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              value={runActivity()}
              onChange={setRunActivity}
              options={[
                { value: 'idle', label: 'Idle' },
                { value: 'waiting', label: 'Queued only' },
                { value: 'running', label: 'One running, two queued' },
                { value: 'multiple', label: 'Three running, two queued' },
              ]}
            />
          )}
        </ProductField>
        <ProductField label="Brand presentation">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              value={brand()}
              onChange={setBrand}
              options={[
                { value: 'menu', label: 'Plain menu' },
                { value: 'wordmark', label: 'D symbol action' },
              ]}
            />
          )}
        </ProductField>
        <ProductField label="Project name">
          {(attributes) => (
            <ProductTextInput
              {...attributes}
              value={projectName()}
              onInput={(event) => setProjectName(event.currentTarget.value)}
            />
          )}
        </ProductField>
        <ProductField label="Account state">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              value={account()}
              onChange={setAccount}
              options={[
                { value: 'none', label: 'No account control' },
                { value: 'signed-out', label: 'Signed out' },
                { value: 'signing-in', label: 'Signing in' },
                {
                  value: 'signing-in-no-url',
                  label: 'Signing in without local URL',
                },
                {
                  value: 'sign-in-unavailable',
                  label: 'Sign in from engine machine',
                },
                { value: 'signed-in', label: 'Signed in' },
                { value: 'signed-in-email', label: 'Email only' },
                { value: 'signed-in-empty', label: 'No profile' },
              ]}
            />
          )}
        </ProductField>
        <ProductField label="Right panel attention">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              value={rightAttention()}
              onChange={setRightAttention}
              options={[
                { value: 'none', label: 'None' },
                { value: 'info', label: 'One message' },
                { value: 'warning', label: 'Two warnings' },
                { value: 'problem', label: 'Three problems' },
              ]}
            />
          )}
        </ProductField>
        <ProductField label="Search shortcut">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              value={shortcut()}
              onChange={setShortcut}
              options={[
                { value: 'Ctrl+K', label: 'Default binding' },
                { value: 'Alt+K', label: 'Alternate binding' },
                { value: '', label: 'No shortcut' },
              ]}
            />
          )}
        </ProductField>
        <p role="status">{activity()}</p>
      </ProductPage>
      <For each={['dark'] as const}>
        {(theme) => (
          <For each={['production', 'qa', 'custom'] as const}>
            {(service) => (
              <For each={['win32', 'darwin', 'linux'] as const}>
                {(platform) => (
                  <section
                    class="dinkster-stack dinkster-root"
                    data-theme={theme}
                    aria-label={`${service} ${theme} ${platform}`}
                  >
                    <h2 class="dinkster-heading">
                      {service} / {theme} / {platform}
                    </h2>
                    <ProductWindowToolbar
                      title="Application controls"
                      platform={platform}
                      service={
                        service === 'production'
                          ? undefined
                          : service === 'qa'
                            ? 'QA services'
                            : 'Custom services'
                      }
                      serviceKind={
                        service === 'production' ? undefined : service
                      }
                      qa={service === 'qa'}
                      development={service !== 'production'}
                      account={
                        <Show when={account() !== 'none'}>
                          <Show
                            when={account().startsWith('signed-in')}
                            fallback={
                              <ProductSignInControl
                                pending={account().startsWith('signing-in')}
                                unavailableReason={
                                  account() === 'sign-in-unavailable'
                                    ? 'Sign in from the computer that runs Dinkster.'
                                    : ''
                                }
                                onSignIn={() => {
                                  setActivity('Sign in opened')
                                  setAccount('signing-in')
                                }}
                                onCancel={() => {
                                  setAccount('signed-out')
                                  setActivity('Sign-in cancelled')
                                }}
                                onOpenSignInPage={
                                  account() === 'signing-in'
                                    ? () => setActivity('Sign-in page opened')
                                    : undefined
                                }
                              />
                            }
                          >
                            <ProductAccountMenu
                              name={
                                account() === 'signed-in' ? 'Alex Rivers' : null
                              }
                              email={
                                account() === 'signed-in-empty'
                                  ? null
                                  : 'alex@example.test'
                              }
                              onSignOut={() => setActivity('Signed out')}
                            />
                          </Show>
                        </Show>
                      }
                      brand={
                        <>
                          <Show
                            when={brand() === 'wordmark'}
                            fallback={
                              <ProductMenu
                                label="Dinkster"
                                triggerName="Dinkster menu"
                                icon={() => <ProductBrandMark />}
                                iconOnly
                                items={[
                                  {
                                    label: 'Projects',
                                    onSelect: () =>
                                      setActivity('Projects opened'),
                                  },
                                ]}
                              />
                            }
                          >
                            <ProductWindowAction
                              label="Dinkster menu"
                              labelContent={<ProductBrandMark />}
                              icon={() => <ProductBrandMark />}
                              pending={state() === 'pending'}
                              onClick={() => setActivity('Dinkster opened')}
                            />
                          </Show>
                          <ProductProjectMenu
                            name={projectName()}
                            projects={[
                              { id: 'teapot', name: 'Teapot product shots' },
                              { id: 'valley', name: 'Valley matte paintings' },
                            ]}
                            onSwitch={() => setActivity('Project switched')}
                            onOpenWindow={() =>
                              setActivity('Project opened in a window')
                            }
                            onAllProjects={() => setActivity('Projects opened')}
                            onNewProject={() =>
                              setActivity('New project opened')
                            }
                          />
                        </>
                      }
                      search={
                        <ProductWindowAction
                          label="Search"
                          icon={Search}
                          shortcut={shortcut()}
                          onClick={() => setActivity('Search opened')}
                        />
                      }
                      actions={(narrow) => (
                        <>
                          <Show
                            when={runCounts().running > 0 || state() !== 'idle'}
                          >
                            <span class="run-activity-control">
                              <Show when={runCounts().running > 0}>
                                <ProductRunActivity
                                  {...runCounts()}
                                  label={runSummary()}
                                />
                              </Show>
                              <Show when={state() !== 'idle'}>
                                <ProductCancelButton
                                  label="Cancel Long run"
                                  pending={state() === 'pending'}
                                  onClick={() => setActivity('Run cancelled')}
                                />
                              </Show>
                            </span>
                          </Show>
                          <ProductIconButton
                            label="Collaboration"
                            icon={Users}
                            onClick={() => setActivity('Collaboration opened')}
                          />
                          <ProductMenu
                            label="Customize layout"
                            icon={SlidersHorizontal}
                            attention={
                              narrow() ? rightPanelAttention() : undefined
                            }
                            items={[
                              ...[
                                ...(narrow()
                                  ? panels.map(([label]) => label)
                                  : []),
                                'Left bar',
                                'Status bar',
                              ].map((label) => ({
                                label,
                                checked: visible()[label]!,
                                attention:
                                  label === 'Right panel'
                                    ? rightPanelAttention()
                                    : undefined,
                                onSelect: () => toggle(label),
                              })),
                              {
                                label: 'Reset layout',
                                onSelect: () => {
                                  setVisible({
                                    'Left panel': true,
                                    'Bottom panel': false,
                                    'Right panel': true,
                                    'Left bar': true,
                                    'Status bar': true,
                                  })
                                  setActivity('Layout reset')
                                },
                              },
                            ]}
                          />
                          <Show when={!narrow()}>
                            <For each={panels}>
                              {([label, icon]) => (
                                <ProductIconButton
                                  label={label}
                                  icon={icon}
                                  aria-pressed={visible()[label]}
                                  onClick={() => toggle(label)}
                                />
                              )}
                            </For>
                          </Show>
                        </>
                      )}
                    />
                  </section>
                )}
              </For>
            )}
          </For>
        )}
      </For>
    </main>
  )
}

function GalleryRoot() {
  const [route, setRoute] = createSignal(window.location.hash)
  const [narrow, setNarrow] = createSignal(narrowQuery.matches)
  const tooltips = new TooltipController()
  const [tooltip, setTooltip] = createSignal(tooltips.visible)
  tooltips.register({
    id: 'gallery.dom',
    resolve(target, options) {
      const dom = target as Partial<DomTooltipTarget>
      return dom.kind === 'dom' && dom.label
        ? {
            lines: [dom.label],
            ...(dom.shortcut ? { shortcut: dom.shortcut } : {}),
            ...(options.detailed && dom.detail ? { detail: dom.detail } : {}),
          }
        : undefined
    },
  })
  onMount(() => {
    createEffect(() => {
      if (route() === '#tooltips') return
      const detach = attachDomTooltips(
        document.getElementById('root')!,
        tooltips,
      )
      const unsubscribe = tooltips.subscribe(() => setTooltip(tooltips.visible))
      onCleanup(() => {
        detach()
        tooltips.hide()
        unsubscribe()
        setTooltip(undefined)
      })
    })
  })
  // The site pages use the site form throughout. The gallery uses the Canvas
  // page's frame, except that below the breakpoint its other pages keep the
  // site form's narrow frame. Their content uses the site form, except the
  // Canvas and canvas chrome pages, which show app controls at the app's size.
  createEffect(() => {
    document.documentElement.dataset.density = route().startsWith('#site-')
      ? 'site'
      : ![
            '#canvas',
            '#canvas-chrome',
            '#run-controls',
            '#engine-states',
            '#design-rules',
            '#window-toolbar',
            '#editor-bar',
            '#projects',
            '#templates',
            '#model-downloads',
            '#page-tabs',
            '#settings',
            '#storage',
            '#models',
            '#settings-section',
            '#setup-components',
            '#field-alignment',
            '#choose-folder',
          ].includes(route()) && narrow()
        ? 'site'
        : 'app'
  })
  onMount(() => {
    const change = () => setNarrow(narrowQuery.matches)
    narrowQuery.addEventListener('change', change)
    onCleanup(() => narrowQuery.removeEventListener('change', change))
  })
  onMount(() => {
    const update = () => setRoute(window.location.hash)
    window.addEventListener('hashchange', update)
    onCleanup(() => window.removeEventListener('hashchange', update))
  })
  return (
    <>
      <Show
        when={
          route().startsWith('#site-') && route() !== '#site-field-alignment'
        }
        fallback={
          // These pages render without ProductShell, so each draws the document's bar itself.
          <Switch fallback={<Gallery />}>
            <Match when={route() === '#design-rules'}>
              <DesignRulesGallery />
              <ProductScrollbar page />
            </Match>
            <Match when={route() === '#window-toolbar'}>
              <WindowToolbarGallery />
              <ProductScrollbar page />
            </Match>
            <Match when={route() === '#editor-bar'}>
              <EditorBarGallery />
              <ProductScrollbar page />
            </Match>
            <Match when={route() === '#projects'}>
              <ProjectsGallery />
              <ProductScrollbar page />
            </Match>
            <Match when={route() === '#templates'}>
              <TemplatesGallery />
              <ProductScrollbar page />
            </Match>
            <Match when={route() === '#model-downloads'}>
              <ModelDownloadsGallery />
              <ProductScrollbar page />
            </Match>
            <Match when={route() === '#page-tabs'}>
              <PageTabsGallery />
              <ProductScrollbar page />
            </Match>
          </Switch>
        }
      >
        <SiteGallery
          route={route()}
          onNavigate={(href) => {
            window.location.hash = href
            setRoute(href)
          }}
        />
      </Show>
      <Show when={tooltip()}>
        {(tip) => <ProductTooltip tip={tip()} label="Context help" />}
      </Show>
    </>
  )
}

render(() => <GalleryRoot />, document.getElementById('root')!)
