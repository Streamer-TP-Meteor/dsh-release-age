import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'

// The host reads its policy and writes its log under DSH_HOME. Point that at a
// throwaway directory *before* importing the module (LOG_FILE is computed once).
const home = mkdtempSync(join(tmpdir(), 'dsh-release-age-test-'))
process.env.DSH_HOME = home
process.env.DSH_PROFILE = 'desktop'
delete process.env.DSH_PROFILE_NAME
mkdirSync(join(home, 'profiles', 'desktop'), { recursive: true })
writeFileSync(
  join(home, 'profiles', 'desktop', 'pnpm-workspace.yaml'),
  [
    'minimumReleaseAge: 1440',
    'minimumReleaseAgeExclude:',
    '  - dsh-exempt',
    '  - "dsh-pinned@1.2.3"',
    '  - dsh-range@^2.0.0',
    '',
  ].join('\n'),
)

const { apply, __test } = await import('../src/index.js')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const now = Date.now()
const isoAgo = minutes => new Date(now - minutes * 60_000).toISOString()

/** Shaped like the host pluginManager.listVersions() answer (newest first). */
function demoList() {
  return {
    status: 'listed',
    installed: '1.0.0',
    registry: 'npm',
    versions: [
      { version: '2.0.0', publishedAt: isoAgo(1), bundle: true, prerelease: false },
      { version: '1.6.0-beta.1', publishedAt: isoAgo(5), bundle: true, prerelease: true },
      { version: '1.5.0', publishedAt: isoAgo(30 * 60), bundle: true, prerelease: false },
      { version: '1.4.0', publishedAt: isoAgo(50 * 60), bundle: true, prerelease: false, deprecated: 'old' },
      { version: '1.3.0', publishedAt: isoAgo(50 * 60), bundle: true, prerelease: false, incompatible: { range: '>=9' } },
    ],
  }
}

after(() => rmSync(home, { recursive: true, force: true }))

test('parseWorkspace reads the threshold and its exclude list', () => {
  const parsed = __test.parseWorkspace(
    [
      '# comment',
      'minimumReleaseAge: 60 # one hour',
      'minimumReleaseAgeExclude:',
      '  - foo',
      '  - "bar@^1.0.0"',
      '  - \'baz\'',
      'otherKey: 1',
      '',
    ].join('\n'),
  )
  assert.equal(parsed.threshold, 60)
  assert.deepEqual(parsed.excludes, ['foo', 'bar@^1.0.0', 'baz'])
})

test('satisfiesRange covers the documented subset and refuses the unknown', () => {
  assert.equal(__test.satisfiesRange('1.2.3', '1.2.3'), true)
  assert.equal(__test.satisfiesRange('1.2.4', '1.2.3'), false)
  assert.equal(__test.satisfiesRange('1.9.0', '^1.2.3'), true)
  assert.equal(__test.satisfiesRange('2.0.0', '^1.2.3'), false)
  assert.equal(__test.satisfiesRange('1.2.9', '~1.2.3'), true)
  assert.equal(__test.satisfiesRange('1.3.0', '~1.2.3'), false)
  assert.equal(__test.satisfiesRange('1.4.0', '1.x'), true)
  assert.equal(__test.satisfiesRange('2.0.0', '1.x'), false)
  assert.equal(__test.satisfiesRange('2.1.0', '>=2.0.0'), true)
  assert.equal(__test.satisfiesRange('1.9.9', '>=2.0.0'), false)
  assert.equal(__test.satisfiesRange('2.5.0', '1.0.0 || >=2.0.0'), true)
  assert.equal(__test.satisfiesRange('1.5.0', '1.0.0 - 2.0.0'), true)
  assert.equal(__test.satisfiesRange('2.1.0', '1.0.0 - 2.0.0'), false)
  assert.equal(__test.satisfiesRange('1.2.3', '*'), true)
  assert.equal(__test.satisfiesRange('1.2.3', 'not a range'), false)
})

test('excluded matches bare names, pinned versions and ranges', () => {
  const excludes = ['dsh-exempt', 'dsh-pinned@1.2.3', 'dsh-range@^2.0.0', 'dsh-scope/*@>=1.0.0']
  assert.equal(__test.excluded('dsh-exempt', '9.9.9', excludes), true)
  assert.equal(__test.excluded('dsh-pinned', '1.2.3', excludes), true)
  assert.equal(__test.excluded('dsh-pinned', '1.2.4', excludes), false)
  assert.equal(__test.excluded('dsh-range', '2.5.0', excludes), true)
  assert.equal(__test.excluded('dsh-range', '1.5.0', excludes), false)
  assert.equal(__test.excluded('dsh-scope/tool', '1.0.0', excludes), true)
  assert.equal(__test.excluded('other', '1.0.0', excludes), false)
})

test('readPolicy merges the selected profile and exposes the configured window', async () => {
  const policy = await __test.readPolicy()
  assert.equal(policy.threshold, 1440)
  assert.equal(policy.source, 'desktop')
  assert.ok(policy.excludes.includes('dsh-exempt'))
  assert.deepEqual(policy.profiles.map(profile => profile.profile), ['desktop'])
})

test('computeState picks the newest installable non-prerelease, non-deprecated version', async () => {
  const ctx = { get: key => (key === 'pluginManager' ? { listVersions: async () => demoList() } : undefined) }
  const state = await __test.computeState(ctx, 'demo-plugin')

  assert.equal(state.threshold, 1440)
  assert.equal(state.installed, '1.0.0')
  assert.equal(state.versions[0].version, '2.0.0', 'newest first')
  const candidate = state.versions.find(version => version.installable && !version.prerelease && !version.deprecated)
  assert.equal(candidate.version, '2.0.0')
  assert.equal(candidate.mature, false)
  assert.ok(candidate.remainingMinutes > 1430 && candidate.remainingMinutes <= 1440)
  assert.equal(state.newestMature, '1.5.0', 'a mature older version is still known')
  assert.equal(state.pending[0].version, '2.0.0')
  assert.equal(state.versions.find(version => version.version === '1.4.0').deprecated, true)
  assert.equal(state.versions.find(version => version.version === '1.3.0').installable, false)
  assert.equal(state.versions.find(version => version.version === '1.6.0-beta.1').prerelease, true)
})

test('cachedState caches per package and deduplicates in-flight lookups', async () => {
  let calls = 0
  const manager = {
    listVersions: async () => {
      calls += 1
      await sleep(25)
      return demoList()
    },
  }
  const ctx = { get: key => (key === 'pluginManager' ? manager : undefined) }
  const pkg = `cache-demo-${Date.now()}`

  const a = await __test.cachedState(ctx, pkg)
  const b = await __test.cachedState(ctx, pkg)
  assert.equal(a, b)
  assert.equal(calls, 1, 'a second read is served from memory')

  const other = `${pkg}-other`
  const [c, d] = await Promise.all([__test.cachedState(ctx, other), __test.cachedState(ctx, other)])
  assert.equal(c, d)
  assert.equal(calls, 2, 'two concurrent reads share one listVersions call')
})

test('HTTP routes: reads work; updates require the header, a loopback peer and a mature version', async () => {
  const updated = []
  const manager = {
    listVersions: async () => demoList(),
    updateBundle: async (name, version) => {
      updated.push(`${name}@${version}`)
      return { ok: true }
    },
  }
  const effects = []
  let route
  const webServer = {
    register(registration) {
      route = registration
      return () => {}
    },
  }
  const ctx = {
    get: key => (key === 'webServer' ? webServer : key === 'pluginManager' ? manager : undefined),
    effect: fn => effects.push(fn),
  }

  apply(ctx)
  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, '/api/dsh-release-age')
  assert.equal(typeof route.handler, 'function')
  assert.equal(effects.length, 1, 'the web server disposer is owned by the plugin')

  const server = http.createServer((req, res) => route.handler(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/api/dsh-release-age`

  try {
    const policy = await (await fetch(`${base}/policy`)).json()
    assert.equal(policy.ok, true)
    assert.equal(policy.threshold, 1440)

    const pkg = `route-demo-${Date.now()}`
    const stateResponse = await fetch(`${base}/state?name=${encodeURIComponent(pkg)}`)
    assert.equal(stateResponse.status, 200)
    const state = await stateResponse.json()
    assert.equal(state.ok, true)
    assert.equal(state.versions.find(version => version.version === '2.0.0').mature, false)

    const post = (headers, body) =>
      fetch(`${base}/update`, { method: 'POST', headers, body: JSON.stringify(body) })
    const json = { 'content-type': 'application/json' }
    const withHeader = { ...json, 'x-dsh-release-age': '1' }

    const noHeader = await post(json, { name: pkg, version: '1.5.0' })
    assert.equal(noHeader.status, 403)

    const wrongType = await post({ ...withHeader, 'content-type': 'text/plain' }, { name: pkg, version: '1.5.0' })
    assert.equal(wrongType.status, 415)

    const immature = await post(withHeader, { name: pkg, version: '2.0.0' })
    assert.equal(immature.status, 409)
    assert.match((await immature.json()).error, /还没过发布观察期/)
    assert.deepEqual(updated, [], 'nothing was installed')

    const incompatible = await post(withHeader, { name: pkg, version: '1.3.0' })
    assert.equal(incompatible.status, 409)
    assert.deepEqual(updated, [])

    const mature = await post(withHeader, { name: pkg, version: '1.5.0' })
    assert.equal(mature.status, 200)
    assert.deepEqual(updated, [`${pkg}@1.5.0`])

    const unknown = await fetch(`${base}/nope`)
    assert.equal(unknown.status, 404)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('a request whose socket peer is not loopback is refused', async () => {
  let route
  apply({
    get: key => (key === 'webServer' ? { register(registration) { route = registration; return () => {} } } : undefined),
    effect() {},
  })

  let status = 0
  let body = ''
  const req = {
    method: 'GET',
    url: '/api/dsh-release-age/policy',
    headers: {},
    socket: { remoteAddress: '192.0.2.10' },
  }
  const res = {
    get statusCode() { return status },
    set statusCode(value) { status = value },
    setHeader() {},
    end(chunk) { body = String(chunk) },
  }

  await route.handler(req, res)
  assert.equal(status, 403)
  assert.deepEqual(JSON.parse(body), { ok: false, error: '只允许本机访问' })
})
