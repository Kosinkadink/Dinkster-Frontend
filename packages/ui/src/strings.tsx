import { createContext, mergeProps, useContext, type JSX } from 'solid-js'

export const defaultProductStrings = {
  mainNavigation: 'Main navigation',
  toggleNavigation: 'Toggle navigation',
  contextHelp: 'Context help',
  accountMenu: 'Account menu',
  signedIn: 'Signed in',
  qaServices: 'QA services',
  customServices: 'Custom services',
  customServiceShort: 'Custom',
  developmentProject: 'Development project - unpublished sources',
  development: 'Development',
  developmentShort: 'Dev',
  signIn: 'Sign in',
  signingIn: 'Signing in',
  openSignInPage: 'Open the sign-in page',
  cancelSignIn: 'Cancel sign-in',
  signOut: 'Sign out',
  projects: 'Projects',
  allProjects: 'All projects',
  newProject: 'New project',
  openInNewWindow: 'Open in a new window',
  projectsUnavailable: 'Projects could not be loaded',
  noMenuMatches: 'No matches',
  dismissError: 'Dismiss error',
  dismissNotification: 'Dismiss notification',
  moreNotifications: '{count} more',
  showFewerNotifications: 'Show fewer',
  clearNotifications: 'Clear all',
  close: 'Close',
  cancel: 'Cancel',
  chooseFolder: 'Choose folder',
  folderPlaces: 'Places',
  folderUp: 'Up one folder',
  folderPath: 'Folder path',
  folderContents: 'Folders',
  folderName: 'Folder name',
  folderNew: 'New folder',
  folderChoose: 'Choose this folder',
  folderEmpty: 'No folders here.',
  folderMissing: 'This folder does not exist.',
  folderCannotOpen: 'Cannot open this folder.',
  folderCreateFailed: 'Could not make the folder.',
  folderFree: '{size} free',
  save: 'Save',
  undoChanges: 'Undo changes',
  saveFailed: 'Changes could not be saved. Try again.',
  setSecretTitle: 'Set secret',
  secretName: 'Name',
  secretNamePlaceholder: 'Choose or type a name',
  secretNameInvalid: 'Use up to 128 letters, digits, underscores, dots or hyphens, starting with a letter or underscore.',
  secretKeepValue: 'Leave empty to keep the saved value',
  secretUse: 'Use secret',
  secretAccessFailed: 'Could not check this secret.',
  secretScope: 'Scope',
  secretAccountScope: 'Your account',
  secretDeploymentScope: 'Deployment',
  secretValue: 'Secret value',
  secretSave: 'Save secret',
  secretSaving: 'Saving...',
  secretSaveFailed: 'Could not save this secret.',
  removeSecretTitle: 'Remove your value for "{name}"?',
  secretRemove: 'Remove secret',
  secretRemoveConfirm: 'Remove',
  secretRemoveFallback: 'Runs will use the deployment value instead.',
  secretRemoveMissing: 'Nodes that require this secret will not run until it is set again.',
  secretRemoveFailed: 'Could not remove this secret.',
  byteSizeInvalid: 'Enter a size in B, KB, MB, GB or TB.',
  byteSizeMinimum: 'Enter a size of at least {size}.',
  colorValue: 'Color value',
  colorInvalid: 'Enter an RGB color as #rrggbb.',
  fieldSaved: 'Saved',
  fieldDefault: 'Default',
  fieldDisplay: 'Display',
  fieldNothingArrives: 'Nothing arrives: the node feeding this wire was skipped.',
  fieldUnknownArrival: "The wire's value is not known yet.",
  fieldStored: 'Stored {value}, used again when the wire is removed.',
  fieldWireColor: 'The wire brings {color}.',
  fieldUsedColor: 'This field does not use opacity, so {color} is used.',
  fieldColorStoring: 'Storing the color',
  fieldNoOpacity: 'This field does not use opacity.',
  fieldPicked: 'Picked',
  fieldSaturationValue: 'Saturation {saturation}%, value {value}%',
  fieldSquareKeys: 'Arrows change the square. Enter goes back to the text.',
  fieldHue: 'Hue {hue} degrees',
  fieldHueKeys: 'Arrows change the hue. Enter goes back to the text.',
  fieldOpacity: 'Opacity {opacity}%',
  fieldOpacityKeys: 'Arrows change the opacity. Enter goes back to the text.',
  fieldSwatchKeys: 'Left and Right choose a swatch. Enter puts it in the field.',
  fieldSeedRandomize: 'randomize: a new seed after each run',
  fieldSeedFixed: 'fixed: the seed stays as it is',
  fieldSeedIncrement: 'increment: {step} more after each run',
  fieldSeedDecrement: 'decrement: {step} less after each run',
  fieldModeFixed: 'fixed',
  fieldModeIncrement: 'increment',
  fieldModeDecrement: 'decrement',
  fieldModeRandomize: 'randomize',
  fieldAfterRun: 'After each run',
  fieldNewSeed: 'new seed',
  fieldNumbers: 'Type {count} numbers separated by commas',
  loading: 'Loading',
  tryAgain: 'Try again',
  version: 'Version',
  copy: 'Copy',
  copied: 'Copied',
  copyFailed: 'Could not copy. Select and copy the value instead.',
  statusSeparator: ', ',
  modelNotDownloaded: 'Not downloaded',
  modelDownloading: 'Downloading',
  modelChecking: 'Checking',
  modelDownloadFailed: 'Download failed',
  modelUnavailable: 'Unavailable',
  modelDownload: 'Download',
  modelHide: 'Hide in this project',
  modelActions: 'Actions',
  modelVersions: '{count} versions',
  modelInstalled: '{installed} of {total} installed',
}

export type ProductStrings = Readonly<
  Record<keyof typeof defaultProductStrings, string>
>

const ProductStringsContext = createContext<ProductStrings>(
  defaultProductStrings,
)

/** Replaces the text the components supply themselves, such as for another
 * language. Omitted entries keep their English default. */
export function ProductStringsProvider(props: {
  strings: Partial<ProductStrings>
  children: JSX.Element
}) {
  const strings = mergeProps(defaultProductStrings, () => props.strings)
  return (
    <ProductStringsContext.Provider value={strings}>
      {props.children}
    </ProductStringsContext.Provider>
  )
}

export const useProductStrings = (): ProductStrings =>
  useContext(ProductStringsContext)
