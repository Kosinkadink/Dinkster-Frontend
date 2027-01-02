import { createContext, mergeProps, useContext, type JSX } from 'solid-js'

/** Fill each named placeholder once without interpreting the supplied values. */
export function formatProductString(message: string, params: Readonly<Record<string, string | number>>): string {
  const used = new Set<string>()
  const rendered = message.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/gu, (_, name: string) => {
    if (!Object.hasOwn(params, name)) throw new Error(`Missing product string parameter: ${name}`)
    used.add(name)
    return String(params[name])
  })
  for (const name of Object.keys(params)) {
    if (!used.has(name)) throw new Error(`Unused product string parameter: ${name}`)
  }
  return rendered
}

export interface ProductStrings {
  readonly imageUnavailable: string
  readonly closeNamed: string
  readonly searchResults: string
  readonly qaMark: string
  readonly qaShort: string
  readonly suggestionsLoading: string
  readonly suggestionsEmpty: string
  readonly suggestionAvailable: string
  readonly suggestionsAvailable: string
  readonly suggestionActive: string
  readonly suggestionsActive: string
  readonly suggestionSummary: string
  readonly suggestionsSummary: string
  readonly mainNavigation: string
  readonly toggleNavigation: string
  readonly contextHelp: string
  readonly accountMenu: string
  readonly signedIn: string
  readonly qaServices: string
  readonly customServices: string
  readonly customServiceShort: string
  readonly developmentProject: string
  readonly development: string
  readonly developmentShort: string
  readonly signIn: string
  readonly signingIn: string
  readonly openSignInPage: string
  readonly cancelSignIn: string
  readonly signOut: string
  readonly projects: string
  readonly allProjects: string
  readonly newProject: string
  readonly openInNewWindow: string
  readonly projectsUnavailable: string
  readonly noMenuMatches: string
  readonly dismissError: string
  readonly dismissRefusal: string
  readonly dismissNotification: string
  readonly moreNotifications: string
  readonly showFewerNotifications: string
  readonly clearNotifications: string
  readonly close: string
  readonly cancel: string
  readonly chooseFolder: string
  readonly folderPlaces: string
  readonly folderUp: string
  readonly folderPath: string
  readonly folderContents: string
  readonly folderName: string
  readonly folderNew: string
  readonly folderChoose: string
  readonly folderEmpty: string
  readonly folderMissing: string
  readonly folderCannotOpen: string
  readonly folderCreateFailed: string
  readonly folderFree: string
  readonly save: string
  readonly undoChanges: string
  readonly saveFailed: string
  readonly setSecretTitle: string
  readonly secretName: string
  readonly secretNamePlaceholder: string
  readonly secretNameInvalid: string
  readonly secretKeepValue: string
  readonly secretUse: string
  readonly secretAccessFailed: string
  readonly secretScope: string
  readonly secretAccountScope: string
  readonly secretDeploymentScope: string
  readonly secretValue: string
  readonly secretSave: string
  readonly secretSaving: string
  readonly secretSaveFailed: string
  readonly removeSecretTitle: string
  readonly secretRemove: string
  readonly secretRemoveConfirm: string
  readonly secretRemoveFallback: string
  readonly secretRemoveMissing: string
  readonly secretRemoveFailed: string
  readonly byteSizeInvalid: string
  readonly byteSizeMinimum: string
  readonly colorValue: string
  readonly colorInvalid: string
  readonly colorSaturationValue: string
  readonly colorHue: string
  readonly colorOpacity: string
  readonly colorSwatches: string
  readonly colorPickScreen: string
  readonly colorPickCanvas: string
  readonly colorPickImage: string
  readonly colorCanvasHint: string
  readonly colorCanvasMiss: string
  readonly colorImageHint: string
  readonly colorImageUnavailable: string
  readonly colorDefaultSwatch: string
  readonly numberDecrease: string
  readonly numberIncrease: string
  readonly audioPosition: string
  readonly trimStart: string
  readonly trimEnd: string
  readonly trimZoom: string
  readonly trimFit: string
  readonly trimFull: string
  readonly trimPan: string
  readonly listEarlierOptions: string
  readonly listMoreOptions: string
  readonly listFilterOptions: string
  readonly listNamedOptions: string
  readonly listSaved: string
  readonly fieldDecrease: string
  readonly fieldIncrease: string
  readonly fieldDecreaseNamed: string
  readonly fieldIncreaseNamed: string
  readonly fieldLabelValue: string
  readonly fieldNoMatchingDisplays: string
  readonly fieldSaved: string
  readonly fieldDefault: string
  readonly fieldDisplay: string
  readonly fieldNothingArrives: string
  readonly fieldUnknownArrival: string
  readonly fieldStored: string
  readonly fieldWireColor: string
  readonly fieldUsedColor: string
  readonly fieldColorStoring: string
  readonly fieldNoOpacity: string
  readonly fieldPicked: string
  readonly fieldSaturationValue: string
  readonly fieldSquareKeys: string
  readonly fieldHue: string
  readonly fieldHueKeys: string
  readonly fieldOpacity: string
  readonly fieldOpacityKeys: string
  readonly fieldSwatchKeys: string
  readonly fieldSeedRandomize: string
  readonly fieldSeedFixed: string
  readonly fieldSeedIncrement: string
  readonly fieldSeedDecrement: string
  readonly fieldModeFixed: string
  readonly fieldModeIncrement: string
  readonly fieldModeDecrement: string
  readonly fieldModeRandomize: string
  readonly fieldAfterRun: string
  readonly fieldNewSeed: string
  readonly fieldNumbers: string
  readonly loading: string
  readonly tryAgain: string
  readonly version: string
  readonly copy: string
  readonly copied: string
  readonly copyFailed: string
  readonly couldNotCopy: string
  readonly statusSeparator: string
  readonly modelNotDownloaded: string
  readonly modelDownloading: string
  readonly modelChecking: string
  readonly modelDownloadFailed: string
  readonly modelUnavailable: string
  readonly modelDownload: string
  readonly modelHide: string
  readonly modelActions: string
  readonly modelVersions: string
  readonly modelInstalled: string
}

const ProductStringsContext = createContext<ProductStrings>()

/** The host supplies every message; UI components have no language fallback. */
export function ProductStringsProvider(props: {
  strings: ProductStrings
  children: JSX.Element
}) {
  const strings = mergeProps(() => props.strings)
  return (
    <ProductStringsContext.Provider value={strings}>
      {props.children}
    </ProductStringsContext.Provider>
  )
}

export function useProductStrings(): ProductStrings {
  const strings = useContext(ProductStringsContext)
  if (!strings) throw new Error('ProductStringsProvider is required')
  return strings
}
