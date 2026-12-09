import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { prefixPath } from '../dist/routes.js'
import { mergeRewrites, mergeRedirects, mergeHeaders } from '../dist/routes.js'

test('mounts a root path at the prefix itself', () => {
  assert.equal(prefixPath('/', '/id'), '/id')
})

test('mounts nested paths and keeps route params', () => {
  assert.equal(prefixPath('/login', '/id'), '/id/login')
  assert.equal(prefixPath('/:path*', '/id'), '/id/:path*')
  assert.equal(prefixPath('/en-US/:path*', '/id'), '/id/en-US/:path*')
})

test('leaves Next internals alone', () => {
  assert.equal(prefixPath('/_next/static/media/a.txt', '/id'), '/_next/static/media/a.txt')
})

test('leaves absolute URLs alone', () => {
  assert.equal(prefixPath('https://example.com/x', '/id'), 'https://example.com/x')
})

const app = (name, nextConfig, apiViaPages = false) => ({
  name,
  prefix: `/${name}`,
  root: `/tmp/${name}`,
  packageName: `@scope/${name}`,
  appDir: `/tmp/${name}/app`,
  publicDir: undefined,
  pagesDir: apiViaPages ? `/tmp/${name}/pages` : undefined,
  pagesApiDir: apiViaPages ? `/tmp/${name}/pages/api` : undefined,
  apiViaPages,
  nextConfig,
})

test('puts the mount after /api for Pages Router API routes', () => {
  // `pages/api` mounts at `pages/api/<name>`, so the prefix follows `/api`.
  assert.equal(prefixPath('/api/oidc', '/id', true), '/api/id/oidc')
  assert.equal(prefixPath('/api/oidc/:path*', '/id', true), '/api/id/oidc/:path*')
  assert.equal(prefixPath('/api', '/id', true), '/api/id')
})

test('leaves /api alone when the app has no Pages Router API', () => {
  // An App Router route handler lives under the app mount like anything else.
  assert.equal(prefixPath('/api/thing', '/id', false), '/id/api/thing')
})

test('does not mistake /apiary for /api', () => {
  assert.equal(prefixPath('/apiary', '/id', true), '/id/apiary')
})

test('rewrites an app\'s api paths to the api mount', async () => {
  const apps = [
    app(
      'id',
      {
        rewrites: async () => ({
          beforeFiles: [
            { source: '/oidc/:path*', destination: '/api/oidc/:path*' },
          ],
        }),
      },
      true
    ),
  ]
  const merged = await (await mergeRewrites({}, apps))()
  assert.deepEqual(merged.beforeFiles, [
    { source: '/id/oidc/:path*', destination: '/api/id/oidc/:path*' },
  ])
})

test('merges rewrites per phase, monolith first', async () => {
  const base = {
    rewrites: async () => ({ beforeFiles: [{ source: '/health', destination: '/api/health' }] }),
  }
  const apps = [
    app('id', {
      rewrites: async () => ({
        beforeFiles: [{ source: '/', destination: '/en-US' }],
        afterFiles: [{ source: '/oidc/:p*', destination: '/api/oidc/:p*' }],
        fallback: [],
      }),
    }),
  ]

  const merged = await (await mergeRewrites(base, apps))()

  assert.deepEqual(merged.beforeFiles, [
    { source: '/health', destination: '/api/health' },
    { source: '/id', destination: '/id/en-US' },
  ])
  assert.deepEqual(merged.afterFiles, [
    { source: '/id/oidc/:p*', destination: '/id/api/oidc/:p*' },
  ])
  assert.deepEqual(merged.fallback, [])
})

test('treats a bare rewrites array as afterFiles', async () => {
  const apps = [app('id', { rewrites: async () => [{ source: '/a', destination: '/b' }] })]
  const merged = await (await mergeRewrites({}, apps))()
  assert.deepEqual(merged.afterFiles, [{ source: '/id/a', destination: '/id/b' }])
  assert.deepEqual(merged.beforeFiles, [])
})

test('prefixes redirects but not their internal destinations', async () => {
  const apps = [
    app('id', {
      redirects: async () => [
        { source: '/en-US', destination: '/', permanent: true },
        { source: '/x', destination: '/_next/y', permanent: false },
      ],
    }),
  ]
  const merged = await (await mergeRedirects({}, apps))()
  assert.deepEqual(merged, [
    { source: '/id/en-US', destination: '/id', permanent: true },
    { source: '/id/x', destination: '/_next/y', permanent: false },
  ])
})

test('prefixes header sources and keeps the headers', async () => {
  const apps = [
    app('id', {
      headers: async () => [
        { source: '/static/:p*', headers: [{ key: 'Cache-Control', value: 'private' }] },
      ],
    }),
  ]
  const merged = await (await mergeHeaders({}, apps))()
  assert.deepEqual(merged, [
    { source: '/id/static/:p*', headers: [{ key: 'Cache-Control', value: 'private' }] },
  ])
})

test('prefixes the paths a Link header names', async () => {
  const link = [
    '</theme.css>; rel=preload; as=style',
    '</_next/static/a.woff2>; rel=preload; as=font',
    '<//cdn.example/x.js>; rel=preload; as=script',
    '<https://api.example>; rel=preconnect',
  ].join(', ')
  const apps = [app('id', { headers: async () => [{ source: '/', headers: [{ key: 'Link', value: link }] }] })]
  const merged = await (await mergeHeaders({}, apps))()
  assert.deepEqual(merged[0].headers, [
    {
      key: 'Link',
      value: [
        '</id/theme.css>; rel=preload; as=style',
        '</_next/static/a.woff2>; rel=preload; as=font',
        '<//cdn.example/x.js>; rel=preload; as=script',
        '<https://api.example>; rel=preconnect',
      ].join(', '),
    },
  ])
})

test('keeps apps in declaration order', async () => {
  const apps = [
    app('id', { redirects: async () => [{ source: '/a', destination: '/b' }] }),
    app('members', { redirects: async () => [{ source: '/a', destination: '/b' }] }),
  ]
  const merged = await (await mergeRedirects({}, apps))()
  assert.deepEqual(
    merged.map((r) => r.source),
    ['/id/a', '/members/a']
  )
})

/**
 * An app with both routers' APIs, under a tenant segment, as apps/id has:
 * the OIDC provider in the Pages Router, everything else in the App Router.
 */
const bothRouters = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'both-routers-'))
  const file = (relative) => {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true })
    writeFileSync(path.join(root, relative), '')
  }
  file('pages/api/[tenant]/oidc/[...path].ts')
  file('app/api/[tenant]/v1alpha1/sessions/[name]/route.ts')
  file('app/api/[tenant]/route.ts')
  file('app/[tenant]/[locale]/page.tsx')
  return {
    ...app('id', {}, true),
    root,
    appDir: path.join(root, 'app'),
    pagesDir: path.join(root, 'pages'),
    pagesApiDir: path.join(root, 'pages', 'api'),
  }
}

test('sends an /api path to whichever router serves it, when an app has both', async () => {
  const tenant = ':tenant((?:host~|path~)[^/]+)'
  const id = {
    ...bothRouters(),
    nextConfig: {
      rewrites: async () => ({
        // What @fairgarden/indicators writes for an API, which the App Router serves here.
        beforeFiles: [
          { source: '/api/:path*', destination: '/api/host~:tenant/:path*' },
          { source: `/${tenant}/api/:path*`, destination: '/api/path~:tenant/:path*' },
        ],
        // And the app's own way to its provider, which only the Pages Router has.
        afterFiles: [{ source: `/${tenant}/oidc/:path+`, destination: '/api/:tenant/oidc/:path+' }],
      }),
      headers: async () => [{ source: '/api/v1alpha1/:path*', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] }],
    },
  }
  const merged = await (await mergeRewrites({}, [id]))()
  assert.deepEqual(merged.beforeFiles, [
    { source: '/id/api/:path*', destination: '/id/api/host~:tenant/:path*' },
    { source: `/id/${tenant}/api/:path*`, destination: '/id/api/path~:tenant/:path*' },
  ])
  assert.deepEqual(merged.afterFiles, [
    { source: `/id/${tenant}/oidc/:path+`, destination: '/api/id/:tenant/oidc/:path+' },
  ])
  const [header] = await (await mergeHeaders({}, [id]))()
  assert.equal(header.source, '/id/api/v1alpha1/:path*')
})

test('keeps every /api path in the Pages Router for an app with no App Router API', async () => {
  const id = { ...bothRouters(), appDir: '/nowhere/app' }
  id.nextConfig = { rewrites: async () => [{ source: '/api/:path*', destination: '/api/x/:path*' }] }
  const merged = await (await mergeRewrites({}, [id]))()
  assert.deepEqual(merged.afterFiles, [{ source: '/api/id/:path*', destination: '/api/id/x/:path*' }])
})
