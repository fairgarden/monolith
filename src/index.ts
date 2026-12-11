import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { NextConfig } from 'next'
import { assertCompatible } from './compat.ts'
import { linkApps } from './link.ts'
import { materialisePublic } from './materialise.ts'
import { carriedPlugins, withoutCarried } from './plugins.ts'
import { resolveApps } from './resolve.ts'
import { mergeHeaders, mergeRedirects, mergeRewrites } from './routes.ts'
import { APPS_ENV, MOUNTS_ENV } from './mounts.ts'
import { reportOnce } from './portability.ts'
import { unservedLocaleProxies } from './proxies.ts'
import type {
  LinkStrategy,
  MonolithApps,
  MonolithOptions,
  ResolvedApp,
} from './types.ts'

export type {
  LinkStrategy,
  MonolithApp,
  MonolithApps,
  MonolithOptions,
  MountContext,
  ResolvedApp,
} from './types.ts'
export { PLUGINS, type MonolithPlugin } from './plugins.ts'
export { prefixPath } from './routes.ts'

export { APPS_ENV, MOUNTS_ENV } from './mounts.ts'
export {
  withMonolithicPortability,
  findPortabilityProblems,
  type PortabilityOptions,
} from './portability.ts'

const PHASE_DEVELOPMENT_SERVER = 'phase-development-server'
const PHASE_PRODUCTION_BUILD = 'phase-production-build'

/**
 * Set by the CLI, which loads the monolith's config only to discover which apps
 * it composes and must not touch the file tree while doing so. A worker Next
 * starts loads the config again too, after the process that started it has
 * linked everything — linking again there would undo what that process
 * materialised for the build.
 */
const skipLinking = (): boolean =>
  process.env.FG_MONOLITH_SKIP_LINK === '1' || process.env.IS_NEXT_WORKER === 'true'

/** The `fairgarden` part of an app's package.json, or undefined. */
const fairgardenOf = (root: string): unknown => {
  try {
    return (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { fairgarden?: unknown }).fairgarden
  } catch {
    return undefined
  }
}

/** Apps seen by the most recent `withMonolith` evaluation, for the CLI. */
let registered: ResolvedApp[] = []

export const getRegisteredApps = (): ResolvedApp[] => registered

/**
 * `next build` follows the committed symlinks, so it reads the source tree as
 * it stands. `next dev` does not discover routes through a symlinked
 * directory, so it gets a derived tree with the files symlinked individually.
 */
const pickStrategy = (
  strategy: MonolithOptions['strategy'],
  phase: string
): LinkStrategy => {
  if (strategy && strategy !== 'auto') return strategy
  return phase === PHASE_DEVELOPMENT_SERVER ? 'mirror' : 'source'
}

/**
 * Compose several Next.js apps into one deployable app.
 *
 * Each app's routes are mounted at `/<name>` and its assets at
 * `public/<name>`, and its rewrites, redirects and headers are merged into the
 * monolith's with that same prefix.
 *
 * ```ts
 * export default withMonolith(
 *   { reactStrictMode: true },
 *   { id: '@fairgarden/id', membership: '@fairgarden/membership' }
 * )
 * ```
 *
 * Apps may live in the surrounding monorepo or be plain dependencies. Because
 * `basePath` is not used, links inside an app are not prefixed automatically —
 * see the package README.
 */
export const withMonolith = (
  nextConfig: NextConfig = {},
  apps: MonolithApps = {},
  options: MonolithOptions = {}
): ((phase: string) => Promise<NextConfig>) => {
  return async (phase: string): Promise<NextConfig> => {
    const root = options.root ?? process.cwd()
    const resolved = await resolveApps(root, apps, phase)

    // What an app's plugins set, the monolith carries: it applies each plugin
    // once, below. What is left is the app's own.
    assertCompatible(
      nextConfig,
      resolved.map((app) => ({ ...app, nextConfig: withoutCarried(app.nextConfig) })),
      root
    )
    const plugins = carriedPlugins(resolved)
    registered = resolved

    // Not fatal: the app still serves every page, only nobody arriving at its
    // root is offered their language.
    for (const { app, message } of unservedLocaleProxies(root, resolved)) {
      reportOnce(`${app.root}#locale-proxy`, message)
    }

    if (!skipLinking()) {
      const strategy = pickStrategy(options.strategy, phase)
      const sourceDir = path.resolve(
        root,
        options.sourceDir ?? path.join('src', 'app')
      )
      const mounted = await linkApps(root, resolved, {
        strategy,
        sourceDir,
        sourcePagesDir: path.join(path.dirname(sourceDir), 'pages'),
        selfReference: options.selfReference,
        // Only needed to notice routes being added or removed.
        watch:
          options.watch ??
          (strategy !== 'source' && phase === PHASE_DEVELOPMENT_SERVER),
      })
      // What deploys a build copies public/ without following its links.
      if (phase === PHASE_PRODUCTION_BUILD) materialisePublic(root, mounted)
    }

    const mounts = Object.fromEntries(
      resolved.flatMap((app) =>
        app.packageName ? [[app.packageName, app.prefix]] : []
      )
    )
    const described = Object.fromEntries(
      resolved.flatMap((app) =>
        app.packageName
          ? [
              [
                app.packageName,
                {
                  mount: app.prefix,
                  // Its routes under a tenant segment: on a preview, the
                  // tenant comes after its mount, which an app linking to it
                  // has to know.
                  tenant: existsSync(path.join(app.appDir, '[tenant]')),
                  fairgarden: fairgardenOf(app.root),
                },
              ],
            ]
          : []
      )
    )

    const merged: NextConfig = {
      ...nextConfig,
      env: {
        ...nextConfig.env,
        [MOUNTS_ENV]: JSON.stringify(mounts),
        [APPS_ENV]: JSON.stringify(described),
      },
      rewrites: await mergeRewrites(nextConfig, resolved),
      redirects: await mergeRedirects(nextConfig, resolved),
      headers: await mergeHeaders(nextConfig, resolved),
    }
    return plugins.reduce((config, plugin) => plugin.apply(config), merged)
  }
}

export default withMonolith
