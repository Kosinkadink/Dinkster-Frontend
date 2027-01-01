import type {
  EngineArea,
  LocalUploadArea,
  LocalUploadTransport,
  RouteMethods,
  RouteTransport,
  SupervisorArea,
} from '../http-endpoint.js'
import { MemoryRoutes } from './memory.js'
import { AssetsRoutes } from './assets.js'
import { TrashRoutes } from './trash.js'
import { AssetGuessRoutes } from './asset-guess.js'
import { LibraryRecordsRoutes } from './library-records.js'
import { LocalUploadsRoutes } from './local-uploads.js'
import { StandaloneFoldersRoutes } from './standalone-folders.js'
import { LocalUploadProofRoutes } from './local-upload-proof.js'
import { CatalogRoutes } from './catalog.js'
import { StorageCleanupRoutes } from './storage-cleanup.js'
import { RuntimeSettingsRoutes } from './runtime-settings.js'
import { IdentityRoutes } from './identity.js'
export type { HomeSetupStatus, HomeRunReview, HomeShares, HomeSetupWrite } from './identity.js'
import { ExecutionRoutes } from './execution.js'
import { CollabRoutes } from './collab.js'
import { ModelsRoutes, type ModelsContext } from './models.js'
import { MountsRoutes } from './mounts.js'
import { PacksRoutes } from './packs.js'
import { PackExtensionsRoutes } from './pack-extensions.js'
import { ProjectsRoutes } from './projects.js'
import { ProjectEnvironmentRoutes } from './project-environment.js'
import { LibraryBrowseRoutes } from './library-browse.js'
import { SupervisorRoutes } from './supervisor.js'
import { HomeRoutes } from './home.js'
export type { ProjectInstallationChoice, ProjectRecoveryScope, ProjectRecoveryState } from './home.js'
import { FoldersRoutes } from './folders.js'
import { InstallationsRoutes } from './installations.js'
import { SetupRoutes } from './setup.js'
import type { AccountStatus } from '../dinkster-wire.js'
import type { FetchLike } from '../connection-contract.js'
import { fetchRequest, requestFetch } from '../request-failure.js'

export {
  AssetsRoutes,
  AssetGuessRoutes,
  LibraryRecordsRoutes,
  LocalUploadsRoutes,
  StandaloneFoldersRoutes,
  LocalUploadProofRoutes,
  MemoryRoutes,
  CatalogRoutes,
  StorageCleanupRoutes,
  RuntimeSettingsRoutes,
  IdentityRoutes,
  ExecutionRoutes,
  ModelsRoutes,
  MountsRoutes,
  PacksRoutes,
  PackExtensionsRoutes,
  ProjectsRoutes,
  ProjectEnvironmentRoutes,
  LibraryBrowseRoutes,
  SupervisorRoutes,
  CollabRoutes,
  HomeRoutes,
  FoldersRoutes,
  InstallationsRoutes,
  SetupRoutes,
}

/** One client per area of the engine's frontend-audience routes. */
export interface EngineApi {
  readonly assets: AssetsRoutes
  readonly trash: TrashRoutes
  readonly assetGuess: AssetGuessRoutes
  readonly libraryRecords: LibraryRecordsRoutes
  readonly localUploads: LocalUploadsRoutes
  readonly standaloneFolders: StandaloneFoldersRoutes
  readonly catalog: CatalogRoutes
  readonly collab: CollabRoutes
  readonly execution: ExecutionRoutes
  readonly identity: IdentityRoutes
  readonly memory: MemoryRoutes
  readonly models: ModelsRoutes
  readonly mounts: MountsRoutes
  readonly packs: PacksRoutes
  readonly packExtensions: PackExtensionsRoutes
  readonly projects: ProjectsRoutes
  readonly projectEnvironment: ProjectEnvironmentRoutes
  readonly libraryBrowse: LibraryBrowseRoutes
  readonly runtimeSettings: RuntimeSettingsRoutes
  readonly storageCleanup: StorageCleanupRoutes
}

export function engineApi(
  transport: RouteTransport,
  principal: () => AbortSignal,
  onAccountStatus: (status: AccountStatus) => void,
  onSecretChanged: () => void,
  models: () => ModelsContext,
): EngineApi {
  return {
    assets: new AssetsRoutes(transport),
    trash: new TrashRoutes(transport),
    assetGuess: new AssetGuessRoutes(transport),
    libraryRecords: new LibraryRecordsRoutes(transport),
    localUploads: new LocalUploadsRoutes(transport),
    standaloneFolders: new StandaloneFoldersRoutes(transport),
    catalog: new CatalogRoutes(transport),
    collab: new CollabRoutes(transport),
    execution: new ExecutionRoutes(transport),
    identity: new IdentityRoutes(transport, onAccountStatus, onSecretChanged),
    memory: new MemoryRoutes(transport, principal),
    models: new ModelsRoutes(models),
    mounts: new MountsRoutes(models),
    packs: new PacksRoutes(transport),
    packExtensions: new PackExtensionsRoutes(transport),
    projects: new ProjectsRoutes(transport),
    projectEnvironment: new ProjectEnvironmentRoutes(transport),
    libraryBrowse: new LibraryBrowseRoutes(transport),
    runtimeSettings: new RuntimeSettingsRoutes(transport),
    storageCleanup: new StorageCleanupRoutes(transport),
  } satisfies { readonly [A in EngineArea]: RouteMethods<A> }
}

/** The private proof always bypasses the engine proxy and signed-in fetch. */
export function localUploadApi(port: number): {
  readonly localUploadProof: LocalUploadProofRoutes
} {
  const transport = {
    baseUrl: `http://127.0.0.1:${port}`,
    listener: 'local-upload',
    fetchFn: (url, init) =>
      fetch(url, {
        ...init,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        mode: 'cors',
      }),
  } satisfies LocalUploadTransport
  return {
    localUploadProof: new LocalUploadProofRoutes(transport),
  } satisfies { readonly [A in LocalUploadArea]: RouteMethods<A> }
}

/** One client per area of the supervisor's frontend-audience routes. */
export interface SupervisorApi {
  readonly folders: FoldersRoutes
  readonly home: HomeRoutes
  readonly installations: InstallationsRoutes
  readonly setup: SetupRoutes
  readonly supervisor: SupervisorRoutes
}

/**
 * The supervisor's area clients at `baseUrl`: an absolute origin, a path
 * prefix, or '' for the page's own origin.
 */
export function supervisorApi(
  baseUrl: string,
  fetchFn?: FetchLike,
): SupervisorApi {
  const transport = {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    fetchFn: fetchFn === undefined ? fetchRequest : requestFetch(fetchFn),
    listener: 'supervisor',
  } as const
  return {
    folders: new FoldersRoutes(transport),
    home: new HomeRoutes(transport),
    installations: new InstallationsRoutes(transport),
    setup: new SetupRoutes(transport),
    supervisor: new SupervisorRoutes(transport),
  } satisfies { readonly [A in SupervisorArea]: RouteMethods<A> }
}
