import type { NextConfig } from 'next'
import type { ResolvedApp } from './types.ts'

/**
 * Where a config plugin lists itself on the config it returns, so that a
 * monolith brings it along with the app that uses it, rather than refusing
 * the options it set. `withLocalization` from `@fairgarden/localization` is
 * one: an app's `.ftl` files need its loader rule wherever the app builds.
 *
 * A plugin defines this symbol and `MonolithPlugin` again on its side
 * (`@fairgarden/localization`'s `src/next.ts`), with no import between them:
 * a change to the contract must be made to both.
 */
export const PLUGINS = Symbol.for('@fairgarden/monolith.plugins')

export interface MonolithPlugin {
  /** Its package: what tells two apps' uses of it apart from two plugins. */
  name: string
  /** Its options, as a string: apps that use it alike share one application. */
  key: string
  /** The config options it set that the app did not: the monolith carries these. */
  options: string[]
  /** Adds to a config what the plugin added to the app's. */
  apply: (config: NextConfig) => NextConfig
}

/** The plugins a config lists. */
export const pluginsOf = (config: NextConfig): MonolithPlugin[] => {
  const listed = (config as Record<symbol, unknown>)[PLUGINS]
  return Array.isArray(listed) ? (listed as MonolithPlugin[]) : []
}

/**
 * The app's config without what its plugins set, which the monolith carries
 * for it: what is left is the app's own, which must still be mergeable.
 */
export const withoutCarried = (config: NextConfig): NextConfig => {
  const carried = new Set(pluginsOf(config).flatMap((plugin) => plugin.options))
  return Object.fromEntries(
    Object.entries(config).filter(([option]) => !carried.has(option))
  ) as NextConfig
}

/**
 * Each plugin the apps use, once. Apps that use one with different options
 * cannot share it: one monolith applies it once, to every app's files.
 */
export const carriedPlugins = (apps: ResolvedApp[]): MonolithPlugin[] => {
  const byName = new Map<string, { plugin: MonolithPlugin; app: string }>()
  const problems: string[] = []
  for (const app of apps) {
    for (const plugin of pluginsOf(app.nextConfig)) {
      const seen = byName.get(plugin.name)
      if (!seen) byName.set(plugin.name, { plugin, app: app.name })
      else if (seen.plugin.key !== plugin.key) {
        problems.push(
          `"${seen.app}" and "${app.name}" use ${plugin.name} with different options ` +
            `(${seen.plugin.key} and ${plugin.key}), and the monolith applies it once, ` +
            'to both. Give them the same options.'
        )
      }
    }
  }
  if (problems.length > 0) {
    throw new Error(`Incompatible Next config in the monolith:\n  - ${problems.join('\n  - ')}`)
  }
  return [...byName.values()].map(({ plugin }) => plugin)
}
