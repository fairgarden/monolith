// A config plugin a mounted app uses comes along into the monolith: the
// options it set are carried, not refused, and it is applied once to the
// monolith's own config. An app's config function learns the app's folders.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PLUGINS, withMonolith } from '../dist/index.js'

const monolith = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'plugins-'))
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'mono' }))
  mkdirSync(path.join(root, 'src/app'), { recursive: true })
  writeFileSync(path.join(root, 'src/app/page.tsx'), 'export default () => null\n')
  writeFileSync(path.join(root, 'src/app/layout.tsx'), 'export default (p) => p\n')
  return root
}

const moduleAt = (root, at) => {
  const dir = path.join(root, at)
  mkdirSync(path.join(dir, 'app'), { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: `@acme/${path.basename(at)}` }))
  writeFileSync(path.join(dir, 'app', 'page.tsx'), 'export default () => null\n')
  return dir
}

/** What a plugin like withLocalization returns: its rule, and itself listed. */
const withRule = (config, { key = 'a', applied = [] } = {}) => {
  const apply = (target) => {
    applied.push(key)
    return { ...target, turbopack: { ...target.turbopack, rules: { ...target.turbopack?.rules, '*.ftl': { as: '*.json' } } } }
  }
  const options = ['turbopack', 'webpack'].filter((option) => config[option] === undefined)
  return {
    ...apply(config),
    webpack: (webpack) => webpack,
    [PLUGINS]: [{ name: '@acme/plugin', key, options, apply }],
  }
}

const options = (root) => ({ root, selfReference: false })

test('carries what an app’s plugin set, and applies the plugin to the monolith once', async () => {
  const root = monolith()
  moduleAt(root, 'modules/one')
  moduleAt(root, 'modules/two')
  const applied = []
  const config = await withMonolith(
    { reactStrictMode: true },
    {
      one: { root: 'modules/one', nextConfig: withRule({}, { applied }) },
      two: { root: 'modules/two', nextConfig: withRule({ rewrites: async () => [] }, { applied }) },
    },
    options(root)
  )('phase-production-build')
  assert.deepEqual(config.turbopack.rules, { '*.ftl': { as: '*.json' } })
  assert.equal(config.reactStrictMode, true)
  // Once for each app's own config, then once for the monolith's.
  assert.equal(applied.length, 3)
})

test('still refuses what an app set itself, beside its plugin', async () => {
  const root = monolith()
  moduleAt(root, 'modules/one')
  await assert.rejects(
    withMonolith(
      {},
      { one: { root: 'modules/one', nextConfig: withRule({ turbopack: { root: '/elsewhere' } }) } },
      options(root)
    )('phase-production-build'),
    /"one" sets turbopack, which a monolith cannot merge/
  )
})

test('refuses two apps using one plugin with different options', async () => {
  const root = monolith()
  moduleAt(root, 'modules/one')
  moduleAt(root, 'modules/two')
  await assert.rejects(
    withMonolith(
      {},
      {
        one: { root: 'modules/one', nextConfig: withRule({}, { key: 'a' }) },
        two: { root: 'modules/two', nextConfig: withRule({}, { key: 'b' }) },
      },
      options(root)
    )('phase-production-build'),
    /"one" and "two" use @acme\/plugin with different options/
  )
})

test('passes an app’s config function its own folders', async () => {
  const root = monolith()
  const dir = moduleAt(root, 'modules/one')
  let seen
  await withMonolith(
    {},
    {
      one: {
        root: 'modules/one',
        nextConfig: (phase, context) => {
          seen = { phase, ...context.mount }
          return {}
        },
      },
    },
    options(root)
  )('phase-production-build')
  assert.deepEqual(seen, { phase: 'phase-production-build', name: 'one', root: dir, appDir: path.join(dir, 'app') })
})
