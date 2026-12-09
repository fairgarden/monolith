import { readdirSync } from 'node:fs'
import path from 'node:path'
import type { NextConfig } from 'next'
import type { ResolvedApp } from './types.ts'

type Rewrite = { source: string; destination: string; basePath?: false }
type Redirect = { source: string; destination: string }
type Header = { source: string; headers: Array<{ key: string; value: string }> }
type Rewrites = Awaited<ReturnType<NonNullable<NextConfig['rewrites']>>>

/** Next's own internals are served from the monolith root, never per app. */
const RESERVED = ['/_next/', '/__next', '/api/__']

/**
 * Move a path into an app's mount point.
 *
 * Absolute URLs and Next's internal paths are left alone; everything else is a
 * route belonging to the app and moves under `/<name>`.
 *
 * Pages Router API routes are the one exception. Next only treats files
 * directly under `pages/api/` as API routes, so an app's `pages/api` mounts at
 * `pages/api/<name>` and its paths become `/api/<name>/...` — the prefix goes
 * after `/api`, not before it.
 */
export const prefixPath = (
  value: string,
  prefix: string,
  apiViaPages = false
): string => {
  // An app served at the site root has nothing to prefix, and '/' must stay
  // '/' rather than becoming the empty prefix.
  if (prefix === '') return value
  if (!value.startsWith('/')) return value
  if (RESERVED.some((reserved) => value.startsWith(reserved))) return value
  if (apiViaPages && (value === '/api' || value.startsWith('/api/'))) {
    return `/api${prefix}${value.slice('/api'.length)}`
  }
  if (value === '/') return prefix
  return `${prefix}${value}`
}

interface Entry {
  name: string
  directory: boolean
}

const entriesOf = (dir: string): Entry[] => {
  try {
    return readdirSync(dir, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      directory: entry.isDirectory(),
    }))
  } catch {
    return []
  }
}

/** A pattern segment that can stand for any name: `:tenant`, `host~:tenant`. */
const isParam = (segment: string): boolean => segment.includes(':') || segment.includes('(')
/** One that can stand for any number of them: `:path*`, `:path+`. */
const isCatchAll = (segment: string): boolean => /:\w+[*+]$/.test(segment)
/** `\\.well-known` in a pattern is `.well-known` on disk. */
const literal = (segment: string): string => segment.replace(/\\(.)/g, '$1')
/** A route file's name without its extension: `oidc.ts` is `oidc`. */
const stem = (name: string): string => name.replace(/\.[^.]+$/, '')

/** A path pattern's segments, a `/` inside a parameter's pattern included in its segment. */
const splitPattern = (pattern: string): string[] => {
  const segments: string[] = []
  let depth = 0
  let current = ''
  for (const char of pattern) {
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (char === '/' && depth === 0) {
      if (current) segments.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (current) segments.push(current)
  return segments
}

/**
 * Whether some route under `dir` could answer a path pattern's segments, as
 * far as names on disk say. A dynamic directory, `[tenant]`, answers any
 * segment, and a pattern's parameter could be any name; route groups add
 * nothing to the path.
 */
const answers = (dir: string, segments: string[]): boolean => {
  const [segment, ...rest] = segments
  if (segment === undefined) return true
  if (isCatchAll(segment)) return true
  return entriesOf(dir).some((entry) => {
    if (entry.name.startsWith('_') || entry.name.startsWith('.') || entry.name.startsWith('@')) return false
    const full = path.join(dir, entry.name)
    if (entry.directory && entry.name.startsWith('(')) return answers(full, segments)
    const name = entry.directory ? entry.name : stem(entry.name)
    if (name.startsWith('[...') || name.startsWith('[[...')) return true
    const matches = name.startsWith('[') || isParam(segment) || name === literal(segment)
    if (!matches) return false
    return entry.directory ? answers(full, rest) : rest.length === 0
  })
}

/**
 * Whether an `/api` path in an app's config is the Pages Router's.
 *
 * An app with only `pages/api` has every one there, as ever. An app with an
 * App Router API too — `app/api/[tenant]/...` beside the OIDC provider in
 * `pages/api/[tenant]/oidc/` — has each where a route can answer it, and in
 * `app/api` when both could, as a pattern such as `/api/:path*` can: the
 * Pages Router then gets only what nothing else serves.
 */
const inPages = (app: ResolvedApp, value: string): boolean => {
  if (!app.apiViaPages || !(value === '/api' || value.startsWith('/api/'))) return app.apiViaPages
  const appApi = path.join(app.appDir, 'api')
  if (entriesOf(appApi).length === 0) return true
  const segments = splitPattern(value.slice('/api'.length))
  return answers(app.pagesApiDir!, segments) && !answers(appApi, segments)
}

const mountPath = (value: string, app: ResolvedApp): string =>
  prefixPath(value, app.prefix, inPages(app, value))

const prefixRewrite = (rewrite: Rewrite, app: ResolvedApp): Rewrite => ({
  ...rewrite,
  source: mountPath(rewrite.source, app),
  destination: mountPath(rewrite.destination, app),
})

const prefixRedirect = <T extends Redirect>(redirect: T, app: ResolvedApp): T => ({
  ...redirect,
  source: mountPath(redirect.source, app),
  destination: mountPath(redirect.destination, app),
})

/**
 * A `Link` header names paths too — `</theme.css>; rel=preload` — and they
 * move with the rest. Only root-relative targets: a protocol-relative one is
 * another host.
 */
const prefixLink = (value: string, app: ResolvedApp): string =>
  value.replace(
    /<(\/(?!\/)[^>]*)>/g,
    (_, target: string) => `<${mountPath(target, app)}>`
  )

const prefixHeader = <T extends Header>(header: T, app: ResolvedApp): T => ({
  ...header,
  source: mountPath(header.source, app),
  headers: header.headers.map((entry) =>
    entry.key.toLowerCase() === 'link' ? { ...entry, value: prefixLink(entry.value, app) } : entry
  ),
})

/** Rewrites are either a flat list or the three-phase object; normalize both. */
const toPhases = (
  rewrites: Rewrites | undefined
): { beforeFiles: Rewrite[]; afterFiles: Rewrite[]; fallback: Rewrite[] } => {
  if (!rewrites) return { beforeFiles: [], afterFiles: [], fallback: [] }
  if (Array.isArray(rewrites)) {
    return { beforeFiles: [], afterFiles: rewrites as Rewrite[], fallback: [] }
  }
  return {
    beforeFiles: (rewrites.beforeFiles ?? []) as Rewrite[],
    afterFiles: (rewrites.afterFiles ?? []) as Rewrite[],
    fallback: (rewrites.fallback ?? []) as Rewrite[],
  }
}

const call = async <T>(
  value: (() => T | Promise<T>) | undefined
): Promise<T | undefined> => (value ? await value() : undefined)

/**
 * Build the monolith's `rewrites`, keeping each phase's ordering: the
 * monolith's own entries stay ahead of the apps', and apps keep the order they
 * were declared in.
 */
export const mergeRewrites = async (
  base: NextConfig,
  apps: ResolvedApp[]
): Promise<NonNullable<NextConfig['rewrites']>> => {
  return async () => {
    const merged = toPhases(await call(base.rewrites))

    for (const app of apps) {
      const phases = toPhases(await call(app.nextConfig.rewrites))
      merged.beforeFiles.push(
        ...phases.beforeFiles.map((rule) => prefixRewrite(rule, app))
      )
      merged.afterFiles.push(
        ...phases.afterFiles.map((rule) => prefixRewrite(rule, app))
      )
      merged.fallback.push(...phases.fallback.map((rule) => prefixRewrite(rule, app)))
    }

    return merged
  }
}

export const mergeRedirects = async (
  base: NextConfig,
  apps: ResolvedApp[]
): Promise<NonNullable<NextConfig['redirects']>> => {
  return async () => {
    const merged = [...((await call(base.redirects)) ?? [])]
    for (const app of apps) {
      const redirects = (await call(app.nextConfig.redirects)) ?? []
      merged.push(...redirects.map((rule) => prefixRedirect(rule, app)))
    }
    return merged
  }
}

export const mergeHeaders = async (
  base: NextConfig,
  apps: ResolvedApp[]
): Promise<NonNullable<NextConfig['headers']>> => {
  return async () => {
    const merged = [...((await call(base.headers)) ?? [])]
    for (const app of apps) {
      const headers = (await call(app.nextConfig.headers)) ?? []
      merged.push(...headers.map((rule) => prefixHeader(rule, app)))
    }
    return merged
  }
}
