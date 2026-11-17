import { defineConfig, transformWithEsbuild } from "vite";
import react from "@vitejs/plugin-react";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { constants as zlibConstants, gzip } from "node:zlib";

const gzipAsync = promisify(gzip);

/**
 * Writes `<file>.gz` (level 9) beside every compressible file in the build output, the files
 * copied from public/ included (plugins.bundle.js alone is 2.4 MB). nginx serves them with
 * `gzip_static on` (client/nginx.conf) instead of compressing the same files on every request.
 * Skips small files (nginx's gzip_min_length) and any file gzip does not make clearly smaller.
 */
function precompress({ minBytes = 1024, extensions = /\.(js|mjs|css|html|svg|json|txt|xml|map|ttf|otf|eot|ico)$/i } = {}) {
  let outDir = "dist";
  let logger;
  return {
    name: "bidbison-precompress",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      logger = config.logger;
    },
    async closeBundle() {
      const files = [];
      const walk = async (dir) => {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(full);
          else if (extensions.test(entry.name)) files.push(full);
        }
      };
      await walk(outDir);
      let written = 0;
      await Promise.all(
        files.map(async (file) => {
          const raw = await fs.readFile(file);
          if (raw.length < minBytes) return;
          const gz = await gzipAsync(raw, { level: zlibConstants.Z_BEST_COMPRESSION });
          if (gz.length >= raw.length * 0.95) return;
          await fs.writeFile(`${file}.gz`, gz);
          written += 1;
        }),
      );
      logger?.info(`precompressed ${written} of ${files.length} files (.gz beside each)`);
    },
  };
}

/**
 * npm libraries in their own long-lived files: a deploy that changes only app code leaves
 * their names (content hashes) unchanged, so returning visitors keep them from cache. Chart
 * and spreadsheet libraries are not part of the first load; they come with the pages that
 * use them.
 */
const NM = "[\\\\/]node_modules[\\\\/]";
const VENDOR_CHUNKS = [
  ["react-vendor", new RegExp(`${NM}(react|react-dom|scheduler|react-is|prop-types|react-router|react-router-dom|@remix-run[\\\\/]router)[\\\\/]`)],
  ["apexcharts", new RegExp(`${NM}(apexcharts|react-apexcharts)[\\\\/]`)],
  ["highcharts", new RegExp(`${NM}highcharts[\\\\/]`)],
  ["xlsx", new RegExp(`${NM}xlsx[\\\\/]`)],
  ["excel-export", new RegExp(`${NM}(write-excel-file|jszip|file-saver|pako|lie|immediate|setimmediate|readable-stream)[\\\\/]`)],
  ["moment", new RegExp(`${NM}moment[\\\\/]`)],
  ["react-bootstrap", new RegExp(`${NM}(react-bootstrap|@restart|dom-helpers|react-transition-group|@popperjs|uncontrollable|warning|invariant)[\\\\/]`)],
  ["iconify", new RegExp(`${NM}@iconify[\\\\/]`)],
];

/** Every module the entry loads without a dynamic import(): the app shell. */
let shellModules = null;
function shellModulesOf(getModuleIds, getModuleInfo) {
  const seen = new Set();
  const stack = [...getModuleIds()].filter((id) => getModuleInfo(id)?.isEntry);
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dep of getModuleInfo(id)?.importedIds ?? []) stack.push(dep);
  }
  return seen;
}

function manualChunks(id, { getModuleIds, getModuleInfo }) {
  shellModules ??= shellModulesOf(getModuleIds, getModuleInfo);
  // Rollup's CommonJS helpers are used by React (CommonJS) and by libraries in every other
  // vendor file. In react-vendor, which imports nothing, the vendor files form no import cycle
  // (a cycle can run a library before React is ready) and never import from the entry.
  if (id.includes("commonjsHelpers")) return "react-vendor";
  if (!id.includes("node_modules")) return undefined;
  // pnpm paths hold the package twice (.pnpm/<name>@<ver>/node_modules/<name>/); test the last.
  const tail = id.slice(id.lastIndexOf("node_modules") - 1);
  for (const [name, test] of VENDOR_CHUNKS) if (test.test(tail)) return name;
  // The rest of npm that the shell itself loads (antd's core, axios, styled-components...)
  // shares one vendor file. Parts only some pages use (antd's Table, Upload...) are left to
  // Rollup, which puts them in chunks loaded with those pages.
  return shellModules.has(id) ? "vendor" : undefined;
}

export default defineConfig({
  plugins: [
    {
      name: "treat-tsx-files-as-jsx",
      async transform(code, id) {
        if (!/\/src\/.*\.(tsx|ts)$/.test(id)) {
          return null;
        }
        return transformWithEsbuild(code, id, {
          loader: "tsx",
          jsx: "automatic",
        });
      },
    },
    react(),
    precompress(),
  ],
  build: {
    rollupOptions: {
      output: { manualChunks },
    },
  },
  optimizeDeps: {
    esbuildOptions: {
      loader: {
        ".ts": "tsx",
        ".tsx": "tsx",
      },
    },
  },
});
