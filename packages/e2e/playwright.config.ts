import { defineConfig } from "@playwright/test";

const appCommand =
  process.env["DINKSTER_UI_BUILT"] === "1" ? "exec vite" : "dev";
const devPort = Number(process.env["DINKSTER_E2E_PORT"] ?? "5199");
if (!Number.isSafeInteger(devPort) || devPort < 1024 || devPort > 65535)
  throw new Error("DINKSTER_E2E_PORT must be a valid non-privileged port");
const nativeFrontendPort = Number(
  process.env["DINKSTER_E2E_NATIVE_FRONTEND_PORT"] ?? devPort + 1,
);
if (
  !Number.isSafeInteger(nativeFrontendPort) ||
  nativeFrontendPort < 1024 ||
  nativeFrontendPort > 65535 ||
  nativeFrontendPort === devPort
) {
  throw new Error(
    "DINKSTER_E2E_NATIVE_FRONTEND_PORT must be a distinct valid non-privileged port",
  );
}
process.env["DINKSTER_E2E_NATIVE_FRONTEND"] =
  `http://127.0.0.1:${nativeFrontendPort}`;

/**
 * smoke suite. Requires:
 * - a native backend (override DINKSTER_NATIVE_BACKEND)
 * - a fresh isolated dev server is started automatically.
 */
/**
 * Specs that touch SHARED MUTABLE backend state (native :8765 writes - run-history even
 * clears scope=local). These must run one
 * at a time; everything else is client-side or route-mocked and safe to
 * parallelize at file granularity (no spec uses beforeAll or
 * describe.serial). A NEW SPEC THAT EXECUTES PROMPTS OR WRITES SERVER
 * STATE MUST BE ADDED HERE - a missing entry shows up as cross-worker
 * flake in the parallel-safe project, not locally.
 */
const BACKEND_SERIAL_SPECS = [
  // Execution writers share one queue and history.
  "collections.spec.ts",
  "execution-ux.spec.ts",
  "minimap.spec.ts",
  "multi-backend.spec.ts",
  "overlay-pins.spec.ts",
  "previews-remote.spec.ts",
  "reconnect.spec.ts",
  "reroutes.spec.ts",
  "seed-controller.spec.ts",
  "smoke.spec.ts",
  // Native (:8765) writers: library records, uploads, runs; run-history
  // clears the whole local scope.
  "workflow-library.spec.ts",
  "asset-widget.spec.ts",
  "run-history.spec.ts",
  "peek-preview.spec.ts",
  "dev-blueprint-live.spec.ts",
  "preferred-preview-publication-live.spec.ts",
  "native-imagery-live.spec.ts",
  "mirror-native-live.spec.ts",
  "lora-conditioning-scheduling-live.spec.ts",
  "image-upload-byte-proof.spec.ts",
  "midgraph-preview-live.spec.ts",
  "gallery-live.spec.ts",
  "starter-templates-live.spec.ts",
  "collab-noodle-presence.spec.ts",
  "string-split-output-lifecycle.spec.ts",
  "text-preview-live.spec.ts",
  "curve-editor.spec.ts",
  "trellis2-official-workflow-live.spec.ts",
  "audio-recording-live.spec.ts",
  "recording-3d-editors-live.spec.ts",
  "painter-live.spec.ts",
  "image-compare-live.spec.ts",
  "wire-viewer-prototype.spec.ts",
  "camera-angle-live.spec.ts",
  "save-target-live.spec.ts",
  "video-frame-stepping-live.spec.ts",
  "glsl-shader.spec.ts",
  "executable-examples-live.spec.ts",
  "dev-node-features-live.spec.ts",
  "app-view-queue-buttons-native.spec.ts",
  "cancel-execution-live.spec.ts",
  "output-mount-live.spec.ts",
  "browser-mount-live.spec.ts",
  "local-assets-live.spec.ts",
  "crop-input-live.spec.ts",
  "subgraph-modes-live.spec.ts",
];

const NATIVE_STARTUP_SPECS = [
  "startup-discovery.spec.ts",
  "project-last-workflow.spec.ts",
  "collab-agent-live.spec.ts",
  "delegated-agents-live.spec.ts",
];

export default defineConfig({
  testDir: "./tests",
  snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}{ext}",
  timeout: 60_000,
  reporter: [
    [process.env["CI"] ? "line" : "list"],
    ["./custom-widget-server-reporter.ts"],
  ],
  // Workers share one dev server and live backend per protocol. Client-only
  // specs run in parallel-safe; execution and shared-state writers run in
  // backend-serial with one worker. Startup checks use native-startup.
  // Re-check parallel-only failures serially before changing their project.
  workers: 1,
  projects: [
    {
      name: "parallel-safe",
      testIgnore: [
        ...BACKEND_SERIAL_SPECS,
        ...NATIVE_STARTUP_SPECS,
        "extension-contract-pack.spec.ts",
        "product-surface-visuals.spec.ts",
        "plain-http-startup.spec.ts",
      ].map((f) => `tests/${f}`),
    },
    {
      name: "backend-serial",
      testMatch: BACKEND_SERIAL_SPECS.map((f) => `tests/${f}`),
    },
    {
      name: "native-startup",
      testMatch: NATIVE_STARTUP_SPECS.map((f) => `tests/${f}`),
    },
  ],
  use: {
    baseURL: `http://127.0.0.1:${devPort}`,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    launchOptions: {
      args: [
        "--disable-gpu",
        "--disable-gpu-compositing",
        "--disable-partial-raster",
        "--force-device-scale-factor=1",
        "--font-render-hinting=none",
      ],
    },
  },
  webServer: [
    {
      command: `pnpm --filter @dinkster/app ${appCommand} --mode test --host 127.0.0.1 --port ${devPort} --strictPort`,
      url: `http://127.0.0.1:${devPort}`,
      reuseExistingServer: false,
      env: {
        // Forced optimizers must not replace another live server's dependencies.
        // Browser fixtures import the primary server's conventional cache URLs.
        DINKSTER_TEST_CACHE_DIR: "node_modules/.vite",
        DINKSTER_NATIVE_BACKEND:
          process.env["DINKSTER_NATIVE_BACKEND"] ?? "http://127.0.0.1:8765",
      },
      cwd: "../..",
    },
    {
      command: `pnpm --filter @dinkster/app ${appCommand} --mode test --host 127.0.0.1 --port ${nativeFrontendPort} --strictPort`,
      url: `http://127.0.0.1:${nativeFrontendPort}`,
      reuseExistingServer: false,
      env: {
        DINKSTER_TEST_CACHE_DIR: `node_modules/.vite/e2e-${nativeFrontendPort}`,
        DINKSTER_NATIVE_BACKEND:
          process.env["DINKSTER_NATIVE_BACKEND"] ?? "http://127.0.0.1:8765",
      },
      cwd: "../..",
    },
  ],
});
