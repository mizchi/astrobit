// vite-plugin.ts
import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";
var VIRTUAL_PREFIX = "virtual:moonbit:";
var execFileAsync = promisify(execFile);
async function buildPackage(pkgDir) {
  const { stdout } = await execFileAsync(
    "moon",
    ["build", "--target", "js", "--debug", "--output-json", pkgDir],
    { cwd: pkgDir }
  );
  const artifact = stdout.split(/\r?\n/).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).find((message) => message.$message_type === "artifact" && message.target_backend === "js");
  if (!artifact?.path) {
    throw new Error(`[astrobit] No JavaScript artifact for ${pkgDir}. Export the component hooks in a linked MoonBit package.`);
  }
  return artifact.path;
}
function toFsPath(id, importer, projectRoot) {
  if (id.startsWith(".") && importer && !importer.startsWith("\0")) {
    return path.resolve(path.dirname(importer), id);
  }
  if (path.isAbsolute(id) && fs.existsSync(id)) return id;
  const rel = id.startsWith("/") ? id.slice(1) : id;
  return path.join(projectRoot, rel);
}
function loadMbt(builtJs) {
  return [
    `import * as moonbit from ${JSON.stringify(builtJs)}`,
    `export default {`,
    `  __moonbit: true,`,
    `  ...(moonbit.mount   ? { mount:   (el, props) => moonbit.mount(el, props) }   : {}),`,
    `  ...(moonbit.render  ? { render:  (props) => moonbit.render(props) }           : {}),`,
    `  ...(moonbit.hydrate ? { hydrate: (el, props) => moonbit.hydrate(el, props) } : {}),`,
    `}`
  ].join("\n");
}
function moonbitVitePlugin() {
  let projectRoot = "";
  const builds = /* @__PURE__ */ new Map();
  async function loadComponent(file) {
    const pkgDir = path.dirname(file);
    let built = builds.get(pkgDir);
    if (!built) {
      built = buildPackage(pkgDir);
      builds.set(pkgDir, built);
    }
    return loadMbt(await built);
  }
  return {
    name: "vite-plugin-moonbit",
    enforce: "pre",
    configResolved(config) {
      projectRoot = config.root;
    },
    resolveId(id, importer) {
      if (id.startsWith(VIRTUAL_PREFIX)) return id;
      if (!id.endsWith(".mbt")) return;
      const fsPath = toFsPath(id, importer, projectRoot);
      return VIRTUAL_PREFIX + fsPath;
    },
    load(id) {
      if (id.startsWith(VIRTUAL_PREFIX)) {
        const mbtFsPath = id.slice(VIRTUAL_PREFIX.length);
        return loadComponent(mbtFsPath);
      }
      const cleanId = id.split("?")[0];
      if (cleanId.endsWith(".mbt")) {
        const mbtFsPath = toFsPath(cleanId, void 0, projectRoot);
        return loadComponent(mbtFsPath);
      }
    },
    async transform(_code, id) {
      if (id.startsWith(VIRTUAL_PREFIX)) return;
      const cleanId = id.split("?")[0];
      if (!cleanId.endsWith(".mbt")) return;
      const mbtFsPath = toFsPath(cleanId, void 0, projectRoot);
      return { code: await loadComponent(mbtFsPath), map: null };
    },
    handleHotUpdate({ file, server }) {
      if (!file.endsWith(".mbt")) return;
      builds.clear();
      for (const [, mod] of server.moduleGraph.idToModuleMap) {
        if (mod.id?.startsWith(VIRTUAL_PREFIX)) {
          server.moduleGraph.invalidateModule(mod);
        }
      }
      server.ws.send({ type: "full-reload" });
      return [];
    }
  };
}

// integration.ts
function astrobit() {
  return {
    name: "astrobit",
    hooks: {
      "astro:config:setup": ({ addRenderer, updateConfig }) => {
        addRenderer({
          name: "astrobit",
          clientEntrypoint: new URL("./client.js", import.meta.url).href,
          serverEntrypoint: new URL("./server.js", import.meta.url).href
        });
        updateConfig({ vite: { plugins: [moonbitVitePlugin()] } });
      },
      "astro:config:done": ({ injectTypes }) => {
        injectTypes({
          filename: "astrobit.d.ts",
          content: `declare module '*.mbt' {
  interface MoonBitComponent {
    (props: Record<string, unknown>): unknown
    __moonbit: true
    mount?: (element: Element, props: Record<string, unknown>) => void
    render?: (props: Record<string, unknown>) => string
    hydrate?: (element: Element, props: Record<string, unknown>) => void
  }
  const component: MoonBitComponent
  export default component
}`
        });
      }
    }
  };
}
export {
  astrobit as default
};
