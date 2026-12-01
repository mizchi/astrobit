import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { promisify } from 'node:util'
import type { Plugin } from 'vite'

const VIRTUAL_PREFIX = 'virtual:moonbit:'

const execFileAsync = promisify(execFile)

type MoonBuildMessage = {
  $message_type: string
  target_backend?: string
  path?: string
}

async function buildPackage(pkgDir: string): Promise<string> {
  const { stdout } = await execFileAsync(
    'moon', ['build', '--target', 'js', '--debug', '--output-json', pkgDir],
    { cwd: pkgDir },
  )
  const artifact = stdout.split(/\r?\n/)
    .filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line) as MoonBuildMessage)
    .find(message => message.$message_type === 'artifact' && message.target_backend === 'js')
  if (!artifact?.path) {
    throw new Error(`[astrobit] No JavaScript artifact for ${pkgDir}. Export the component hooks in a linked MoonBit package.`)
  }
  return artifact.path
}

// URL スタイル (/src/...) または相対パスを絶対ファイルシステムパスに変換する
function toFsPath(id: string, importer: string | undefined, projectRoot: string): string {
  if (id.startsWith('.') && importer && !importer.startsWith('\0')) {
    return path.resolve(path.dirname(importer), id)
  }
  if (path.isAbsolute(id) && fs.existsSync(id)) return id
  const rel = id.startsWith('/') ? id.slice(1) : id
  return path.join(projectRoot, rel)
}

// .mbt ファイルのパスからグルーコードを生成して返す
function loadMbt(builtJs: string): string {
  return [
    `import * as moonbit from ${JSON.stringify(builtJs)}`,
    `export default {`,
    `  __moonbit: true,`,
    `  ...(moonbit.mount   ? { mount:   (el, props) => moonbit.mount(el, props) }   : {}),`,
    `  ...(moonbit.render  ? { render:  (props) => moonbit.render(props) }           : {}),`,
    `  ...(moonbit.hydrate ? { hydrate: (el, props) => moonbit.hydrate(el, props) } : {}),`,
    `}`,
  ].join('\n')
}

export function moonbitVitePlugin(): Plugin {
  let projectRoot = ''
  const builds = new Map<string, Promise<string>>()

  async function loadComponent(file: string): Promise<string> {
    const pkgDir = path.dirname(file)
    let built = builds.get(pkgDir)
    if (!built) {
      built = buildPackage(pkgDir)
      builds.set(pkgDir, built)
    }
    return loadMbt(await built)
  }

  return {
    name: 'vite-plugin-moonbit',
    enforce: 'pre',

    configResolved(config) {
      projectRoot = config.root
    },

    resolveId(id, importer) {
      if (id.startsWith(VIRTUAL_PREFIX)) return id
      if (!id.endsWith('.mbt')) return
      const fsPath = toFsPath(id, importer, projectRoot)
      return VIRTUAL_PREFIX + fsPath
    },

    load(id) {
      if (id.startsWith(VIRTUAL_PREFIX)) {
        const mbtFsPath = id.slice(VIRTUAL_PREFIX.length)
        return loadComponent(mbtFsPath)
      }
      const cleanId = id.split('?')[0]
      if (cleanId.endsWith('.mbt')) {
        const mbtFsPath = toFsPath(cleanId, undefined, projectRoot)
        return loadComponent(mbtFsPath)
      }
    },

    async transform(_code, id) {
      if (id.startsWith(VIRTUAL_PREFIX)) return
      const cleanId = id.split('?')[0]
      if (!cleanId.endsWith('.mbt')) return
      const mbtFsPath = toFsPath(cleanId, undefined, projectRoot)
      return { code: await loadComponent(mbtFsPath), map: null }
    },

    handleHotUpdate({ file, server }) {
      if (!file.endsWith('.mbt')) return
      builds.clear()
      for (const [, mod] of server.moduleGraph.idToModuleMap) {
        if (mod.id?.startsWith(VIRTUAL_PREFIX)) {
          server.moduleGraph.invalidateModule(mod)
        }
      }
      server.ws.send({ type: 'full-reload' })
      return []
    },
  }
}
