import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { semanticCssRoot } from "../core/src/ui/tokens.js";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extname } from "node:path";

const brandRoot = new URL("../../branding/", import.meta.url);
const brandFiles = ["svg", "raster/color", "platform", "favicon"].flatMap(
  (directory) =>
    readdirSync(new URL(`${directory}/`, brandRoot)).map(
      (name) => `${directory}/${name}`,
    ),
);
const manifest = JSON.stringify({
  name: "Dinkster",
  short_name: "Dinkster",
  start_url: "./",
  display: "standalone",
  icons: [192, 512].map((size) => ({
    src: `./branding/favicon/${size}.png`,
    sizes: `${size}x${size}`,
    type: "image/png",
    purpose: "any",
  })),
});

// Native requests never fall through to the SPA when the engine is absent.
const NATIVE =
  process.env["DINKSTER_NATIVE_BACKEND"] ?? "http://127.0.0.1:3639";
// Preserve the browser origin for the engine's same-origin account controls.
const nativeHttp = { target: NATIVE, changeOrigin: false };

export default defineConfig(({ command, mode }) => {
  const buildId = command === "build" ? randomUUID() : "development";
  return {
    define: {
      __DINKSTER_COMPARE_INTERFACES__:
        process.env["DINKSTER_COMPARE_INTERFACES"] === "1",
      __DINKSTER_BUILD__: JSON.stringify(buildId),
      "import.meta.env.DINKSTER_HOME_PROXY": command === "serve",
    },
    ...(mode === "test"
      ? {
          cacheDir:
            process.env["DINKSTER_TEST_CACHE_DIR"] ?? "node_modules/.vite",
        }
      : {}),
    // Keep linked core bundled during tests, but rebuild it at startup because
    // changing its source does not change the dependency lockfile.
    optimizeDeps: {
      include: mode === "test" ? ["@dinkster/core", "lucide-solid"] : [],
      force: mode === "test",
    },
    resolve: {
      // The Solid source entry fans out to every icon. Use the library's
      // precompiled ESM entry without transforming every icon's JSX.
      alias: [
        {
          find: /^lucide-solid$/,
          replacement: fileURLToPath(import.meta.resolve("lucide-solid")),
        },
        {
          find: /^lucide-solid\/icons\/(.+)$/,
          replacement: fileURLToPath(
            new URL("./icons/$1.mjs", import.meta.resolve("lucide-solid")),
          ),
        },
      ],
    },
    plugins: [
      {
        name: "dinkster-brand-assets",
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            const path = request.url?.split("?")[0];
            if (path === "/manifest.webmanifest") {
              response.setHeader("Content-Type", "application/manifest+json");
              response.end(manifest);
              return;
            }
            const relative =
              path === "/favicon.ico"
                ? "favicon/favicon.ico"
                : path?.startsWith("/branding/")
                  ? path.slice("/branding/".length)
                  : "";
            if (!brandFiles.includes(relative)) return next();
            response.setHeader(
              "Content-Type",
              {
                ".svg": "image/svg+xml",
                ".png": "image/png",
                ".ico": "image/x-icon",
                ".icns": "application/octet-stream",
              }[extname(relative)] ?? "application/octet-stream",
            );
            response.end(readFileSync(new URL(relative, brandRoot)));
          });
        },
        generateBundle() {
          this.emitFile({
            type: "asset",
            fileName: "favicon.ico",
            source: readFileSync(new URL("favicon/favicon.ico", brandRoot)),
          });
          this.emitFile({
            type: "asset",
            fileName: "manifest.webmanifest",
            source: manifest,
          });
          for (const path of brandFiles)
            this.emitFile({
              type: "asset",
              fileName: `branding/${path}`,
              source: readFileSync(new URL(path, brandRoot)),
            });
        },
      },
      {
        name: "dinkster-semantic-tokens",
        transformIndexHtml: {
          order: "pre",
          handler: () => [
            {
              tag: "style",
              attrs: { "data-dinkster-semantic-tokens": "" },
              children: semanticCssRoot,
              injectTo: "head-prepend",
            },
          ],
        },
      },
      {
        name: "dinkster-build-identity",
        generateBundle() {
          if (command === "build") {
            this.emitFile({
              type: "asset",
              fileName: "build.json",
              source: JSON.stringify({ build: buildId }),
            });
          }
        },
      },
      solid(),
    ],
    server: {
      port: 5199,
      fs: {
        // Allow importing golden workflow fixtures from @dinkster/core.
        allow: ["..", fileURLToPath(brandRoot)],
      },
      proxy: {
        // Native engine: whole surfaces, never SPA fallthrough.
        "/api/events": { ...nativeHttp, ws: true },
        // Collab session delivery (GET /api/sessions/{id}/events) upgrades to
        // a WebSocket; without ws here the upgrade dies at the dev server.
        "/api/sessions": { ...nativeHttp, ws: true },
        // Retained installations keep their event listener below their API prefix.
        "/api": { ...nativeHttp, ws: true },
        "/memory": nativeHttp,
        "/cache": nativeHttp,
        "/supervisor": nativeHttp,
      },
    },
  };
});
