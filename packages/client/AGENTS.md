# Client invariants (`@dinkster/client`)

- **Immutable pack-version schema sharing:** Load public immutable pack-version schemas once via `registryFetch`; keep discovery indexes revalidatable and keep authenticated or mutable requests unshared.
- **Shared and batched mount reads:** Share in-flight and recent mount reads via `DinksterConnection.fetchMountSettings` (invalidated on `mounts_changed`, project, or principal change) and batch multi-digest location queries via `fetchAssetLocationsBatch` (`POST /api/mounts/locations`).
