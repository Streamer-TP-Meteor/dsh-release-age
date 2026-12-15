/**
 * dsh-release-age — host half.
 *
 * The official Plugins page decides an update's target as "the newest version
 * that declares a bundle and accepts the running DSH" — it knows nothing about
 * pnpm's supply-chain observation window (`minimumReleaseAge`), which the Host's
 * package manager enforces at install time. So a package published minutes ago
 * looks installable in the UI and the update fails, then rolls back.
 *
 * This row answers one question for the page: of the versions the registry
 * lists for one package, which ones are past that window *now*, and what is the
 * newest one that is. It reads the same pnpm-workspace.yaml the installer reads,
 * so the answer matches what an install would do.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-release-age'
/**
 * The route can only be mounted once the Host web server exists. A cold start
 * composes this row too early for that (`inject: []` applies immediately), which
 * is why an install-time mount works and the next launch leaves the client half
 * without a route — the page then shows "HTTP 404". Declaring the dependency
 * makes cordis wait instead of applying us into an empty facade.
 */
export const inject = ['webServer']

const PREFIX = '/api/dsh-release-age'
const POLICY_TTL_MS = 10_000
const MAX_BODY = 64 * 1024
const MAX_ATTACH_ATTEMPTS = 40
const ATTACH_RETRY_MS = 500

function debug(...args) {
  if (process.env.DSH_RELEASE_AGE_DEBUG === '1') console.log('[release-age]', ...args)
}

/** Electron profiles print nothing, so boot problems need their own record. */
const LOG_FILE = join(dshHome(), 'logs', 'dsh-release-age.log')

function logFile(...args) {
  const line = `${new Date().toISOString()} ${args
    .map(arg => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg)))
    .join(' ')}\n`
  try {
    mkdirSync(join(dshHome(), 'logs'), { recursive: true })
    appendFileSync(LOG_FILE, line)
  } catch {
    // Logging must never break the plugin.
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/* ------------------------------------------------------------------ policy */

function dshHome() {
  return process.env.DSH_HOME || process.env.DSH_DATA_DIR || join(homedir(), '.dsh')
}

/** Read `minimumReleaseAge` (minutes) and `minimumReleaseAgeExclude` from one workspace file. */
function parseWorkspace(text) {
  const lines = String(text).split(/\r?\n/)
  let threshold = 0
  const excludes = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const age = line.match(/^minimumReleaseAge:\s*(\d+)\s*(?:#.*)?$/)
    if (age) {
      threshold = Number(age[1])
      continue
    }
    if (/^minimumReleaseAgeExclude:\s*(?:#.*)?$/.test(line)) {
      let j = i + 1
      for (; j < lines.length; j += 1) {
        const item = lines[j].match(/^\s*-\s*(.+?)\s*$/)
        if (!item) break
        excludes.push(item[1].replace(/^['"]|['"]$/g, ''))
      }
      i = j - 1
    }
  }
  return { threshold, excludes }
}

let policyCache = null

/**
 * The effective window for this Host.
 *
 * The desktop GUI runs one profile, and its workspace file is the one pnpm
 * reads. Which profile that is comes from the environment when the Host exports
 * it; otherwise `desktop` is the GUI's profile and the rest are only consulted
 * when there is no such directory. Several declaring profiles take the strictest
 * window, so the answer never promises more than the installer allows.
 */
async function readPolicy() {
  if (policyCache && Date.now() - policyCache.at < POLICY_TTL_MS) return policyCache.value
  const base = join(dshHome(), 'profiles')
  let names = []
  try {
    names = await readdir(base)
  } catch {
    const value = { threshold: 0, excludes: [], profiles: [], source: 'unreadable' }
    policyCache = { at: Date.now(), value }
    return value
  }

  const preferred = [process.env.DSH_PROFILE, process.env.DSH_PROFILE_NAME].filter(Boolean)
  let chosen = names.filter(entry => preferred.includes(entry))
  if (chosen.length === 0) chosen = names.includes('desktop') ? ['desktop'] : names

  let threshold = 0
  const excludes = new Set()
  const profiles = []
  for (const profile of chosen) {
    try {
      const text = await readFile(join(base, profile, 'pnpm-workspace.yaml'), 'utf8')
      const parsed = parseWorkspace(text)
      profiles.push({ profile, threshold: parsed.threshold, excludes: parsed.excludes })
      threshold = Math.max(threshold, parsed.threshold)
      for (const entry of parsed.excludes) excludes.add(entry)
    } catch {
      // A profile without a workspace file simply declares no window.
    }
  }
  const value = { threshold, excludes: [...excludes], profiles, source: chosen.join(',') }
  policyCache = { at: Date.now(), value }
  return value
}

/** `name`, `name@1.2.3`, `name@^1.2.0`, `name@1.x`, `dsh-any-*` … */
function splitSpec(entry) {
  const at = entry.lastIndexOf('@')
  return at > 0 ? { pattern: entry.slice(0, at), range: entry.slice(at + 1) } : { pattern: entry, range: '*' }
}

/**
 * Whether pnpm's `minimumReleaseAgeExclude` covers this exact version.
 *
 * Entries are a package name, optionally pinned to a version or a range — the
 * real profile uses `name@1.1.17 || 1.1.19 || …`, and a bare `name` means every
 * version. Getting this wrong in the permissive direction would claim a version
 * is installable that pnpm still refuses, so anything unrecognised stays blocked.
 */
function excluded(packageName, version, excludes) {
  if (excludes.length === 0) return false
  for (const entry of excludes) {
    const { pattern, range } = splitSpec(entry)
    const nameMatches =
      pattern.includes('*') || pattern.includes('?')
        ? globRegExp(pattern).test(packageName)
        : pattern === packageName
    if (!nameMatches) continue
    if (satisfiesRange(version, range)) return true
  }
  return false
}

function globRegExp(pattern) {
  let source = '^'
  for (const character of pattern) {
    if (character === '*') source += '[^/]*'
    else if (character === '?') source += '.'
    else source += character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`${source}$`)
}


/* ----------------------------------------------------------------- semver */

function parseVersion(text) {
  const match = String(text ?? '').match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? '',
  }
}

function compareAsc(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return String(left).localeCompare(String(right))
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (a.prerelease === b.prerelease) return 0
  // A release outranks its own prereleases.
  if (a.prerelease === '') return 1
  if (b.prerelease === '') return -1
  return a.prerelease < b.prerelease ? -1 : 1
}

function compareVersions(left, right) {
  return -compareAsc(left, right)
}

const WILDCARD = new Set(['x', 'X', '*'])

/** A pragmatic subset of node-semver: exact, `x`/`*` segments, `-` ranges, `<`/`<=`/`>`/`>=`/`=`/`^`/`~`, `||`. */
function satisfiesRange(version, range) {
  const text = String(range ?? '').trim()
  if (text === '' || text === '*' || text === 'latest' || text === 'any') return true
  if (text.includes('||')) return text.split('||').some(part => satisfiesRange(version, part))
  if (text.includes(' - ')) {
    const [low, high] = text.split(' - ').map(part => part.trim())
    return compareAsc(version, low) >= 0 && compareAsc(version, high) <= 0
  }

  const segments = /^[v=]?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(text)
  if (segments) {
    const actual = parseVersion(version)
    if (!actual) return false
    const have = [String(actual.major), String(actual.minor), String(actual.patch)]
    const wanted = [segments[1], segments[2], segments[3]]
    for (let index = 0; index < 3; index += 1) {
      const segment = wanted[index]
      if (segment === undefined) break
      if (WILDCARD.has(segment)) return true
      if (String(Number(segment)) !== have[index]) return false
    }
    return true
  }

  const compared = /^(>=|<=|>|<|=|\^|~)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(text)
  if (!compared) return false
  const operator = compared[1] ?? '='
  const target = compared[2]
  const order = compareAsc(version, target)
  if (operator === '=') return order === 0
  if (operator === '>') return order > 0
  if (operator === '>=') return order >= 0
  if (operator === '<') return order < 0
  if (operator === '<=') return order <= 0

  const base = parseVersion(target)
  if (!base) return false
  if (order < 0) return false
  if (operator === '~') return compareAsc(version, `${base.major}.${base.minor}.999999999`) <= 0
  if (base.major > 0) return compareAsc(version, `${base.major}.999999999.999999999`) <= 0
  if (base.minor > 0) return compareAsc(version, `0.${base.minor}.999999999`) <= 0
  return compareAsc(version, `0.0.${base.patch}`) <= 0
}


/* ------------------------------------------------------------------- state */

function hostService(ctx, key) {
  try {
    return typeof ctx?.get === 'function' ? ctx.get(key) : undefined
  } catch {
    return undefined
  }
}

function requireManager(ctx) {
  const manager = hostService(ctx, 'pluginManager')
  if (!manager || typeof manager.listVersions !== 'function') {
    throw new HttpError(503, '当前 Host 没有提供 pluginManager 服务，插件页可能没有启用')
  }
  return manager
}

/** One package's versions, each marked with whether the installer would accept it right now. */
async function computeState(ctx, packageName) {
  const manager = requireManager(ctx)
  const policy = await readPolicy()
  const list = await manager.listVersions(packageName, {})
  const now = Date.now()
  const threshold = policy.threshold

  const raw = Array.isArray(list?.versions) ? list.versions : []
  const versions = raw.map(version => {
    const published = version.publishedAt ? Date.parse(version.publishedAt) : Number.NaN
    const ageMinutes = Number.isFinite(published) ? (now - published) / 60_000 : null
    const exempt = excluded(packageName, version.version, policy.excludes)
    const mature = exempt || ageMinutes === null || ageMinutes >= threshold
    return {
      version: version.version,
      publishedAt: version.publishedAt ?? null,
      publishedLocal: Number.isFinite(published) ? new Date(published).toISOString() : null,
      ageMinutes: ageMinutes === null ? null : Math.round(ageMinutes * 10) / 10,
      mature,
      exempt,
      remainingMinutes: mature || ageMinutes === null ? 0 : Math.max(0, Math.ceil((threshold - ageMinutes) * 10) / 10),
      prerelease: version.prerelease === true || (parseVersion(version.version)?.prerelease ?? '') !== '',
      deprecated: version.deprecated !== undefined && version.deprecated !== null && version.deprecated !== false,
      incompatible: version.incompatible !== undefined,
      installable: Boolean(version.bundle) && version.incompatible === undefined,
      recommended: version.recommended === true,
    }
  })

  versions.sort((left, right) => compareVersions(left.version, right.version))

  const installable = versions.filter(entry => entry.installable)
  const newest = installable[0] ?? null
  const newestMature = installable.find(entry => entry.mature && !entry.prerelease && !entry.deprecated) ?? null
  const installed = typeof list?.installed === 'string' ? list.installed : null
  const pending = installable.filter(entry => !entry.mature)

  return {
    name: packageName,
    status: list?.status ?? null,
    registry: list?.registry ?? null,
    installed,
    threshold,
    exempt: excluded(packageName, installed ?? '', policy.excludes),
    policySource: policy.source,
    profiles: policy.profiles,
    checkedAt: new Date().toISOString(),
    versions,
    newest: newest?.version ?? null,
    newestMature: newestMature?.version ?? null,
    newestMatureInstalled: newestMature !== null && newestMature.version === installed,
    pending: pending.map(entry => ({
      version: entry.version,
      remainingMinutes: entry.remainingMinutes,
      publishedLocal: entry.publishedLocal,
    })),
  }
}

/* ----------------------------------------------------------------- cache */

const STATE_TTL_MS = 60_000
/** Answers kept for a minute so opening the plugins list does not re-spawn pnpm for every row. */
const stateCache = new Map()
const stateInflight = new Map()

/**
 * One package's state, deduplicated and cached briefly.
 *
 * The list page asks for every row that shows "可更新" in one burst; without
 * this, two rows sharing a package or two quick visits would each run the
 * registry lookups again. `/update` deliberately stays on the uncached
 * `computeState`: it must judge the window as it is at that instant.
 */
async function cachedState(ctx, packageName) {
  const hit = stateCache.get(packageName)
  if (hit && Date.now() - hit.at < STATE_TTL_MS) return hit.value
  const flying = stateInflight.get(packageName)
  if (flying) return flying
  const task = computeState(ctx, packageName)
    .then(value => {
      stateCache.set(packageName, { at: Date.now(), value })
      return value
    })
    .finally(() => {
      stateInflight.delete(packageName)
    })
  stateInflight.set(packageName, task)
  return task
}

/* -------------------------------------------------------------------- http */

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(body)
}

function isLoopback(req) {
  const address = req?.socket?.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

async function readJsonBody(req) {
  const type = String(req?.headers?.['content-type'] ?? '')
  if (!type.includes('application/json')) throw new HttpError(415, '需要 application/json 请求体')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new HttpError(413, '请求体过大')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON')
  }
}

async function handle(ctx, req, res) {
  // The browser reaches these routes on the same origin as the GUI; anything
  // that is not this machine is not the plugin page.
  if (!isLoopback(req)) {
    sendJson(res, 403, { ok: false, error: '只允许本机访问' })
    return
  }
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) || '/' : url.pathname

  try {
    if (path === '/policy' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, ...(await readPolicy()) })
      return
    }
    if (path === '/state' && req.method === 'GET') {
      const packageName = url.searchParams.get('name')
      if (!packageName) throw new HttpError(400, '缺少 name 参数')
      sendJson(res, 200, { ok: true, ...(await cachedState(ctx, packageName)) })
      return
    }
    if (path === '/update' && req.method === 'POST') {
      // A custom header plus JSON means a cross-site form cannot reach this
      // route: the browser has to preflight, and this server never answers one.
      if (String(req?.headers?.['x-dsh-release-age'] ?? '') !== '1') {
        throw new HttpError(403, '缺少 x-dsh-release-age 请求头')
      }
      const body = await readJsonBody(req)
      const packageName = typeof body?.name === 'string' ? body.name.trim() : ''
      const version = typeof body?.version === 'string' ? body.version.trim() : ''
      if (!packageName || !version) throw new HttpError(400, '缺少 name 或 version')

      const state = await computeState(ctx, packageName)
      const target = state.versions.find(entry => entry.version === version)
      if (!target) throw new HttpError(404, `注册表里没有 ${packageName}@${version}`)
      if (!target.installable) throw new HttpError(409, `${version} 与当前 DSH 不兼容，装不上`)
      if (!target.mature) {
        throw new HttpError(409, `${version} 还没过发布观察期（${target.remainingMinutes} 分钟后才可装）`)
      }

      const manager = requireManager(ctx)
      if (typeof manager.updateBundle !== 'function') throw new HttpError(503, 'pluginManager 不支持 updateBundle')
      debug('updateBundle', packageName, version)
      const result = await manager.updateBundle(packageName, version)
      policyCache = null
      stateCache.delete(packageName)
      sendJson(res, 200, { ok: true, name: packageName, version, result })
      return
    }
    if (path === '/' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, routes: ['/policy', '/state?name=<pkg>', 'POST /update'] })
      return
    }
    throw new HttpError(404, `未知路径 ${path}`)
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500
    const message = error instanceof Error ? error.message : String(error)
    if (status >= 500) console.error('[release-age]', path, message)
    sendJson(res, status, { ok: false, error: message })
  }
}

/* ------------------------------------------------------------------ attach */

export function apply(ctx) {
  logFile('apply() entered; webServer =', describeService(ctx, 'webServer'))

  const attach = attempt => {
    const webServer = hostService(ctx, 'webServer')
    if (!webServer || typeof webServer.register !== 'function') {
      logFile(`apply() attempt ${attempt}: webServer still unavailable`)
      if (attempt >= MAX_ATTACH_ATTEMPTS) {
        logFile('apply() gave up; the page will report HTTP 404 until the next launch')
        return
      }
      schedule(ctx, () => attach(attempt + 1), ATTACH_RETRY_MS)
      return
    }
    try {
      const dispose = webServer.register({
        kind: 'prefix',
        path: PREFIX,
        handler: (req, res) => {
          return handle(ctx, req, res).catch(error => {
            logFile('route failed:', error)
            try {
              sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
            } catch {
              // The response may already be gone.
            }
          })
        },
      })
      if (typeof dispose === 'function' && typeof ctx.effect === 'function') ctx.effect(() => dispose)
      logFile(`apply(): mounted ${PREFIX} (attempt ${attempt})`)
      debug(`routes mounted at ${PREFIX}`)
    } catch (error) {
      logFile('apply(): register() threw:', error)
      if (attempt < MAX_ATTACH_ATTEMPTS) schedule(ctx, () => attach(attempt + 1), ATTACH_RETRY_MS)
    }
  }

  attach(0)
}

/** Which services this row can see right now — one line of boot evidence. */
function describeService(ctx, key) {
  try {
    const service = hostService(ctx, key)
    if (!service) return 'missing'
    const kind = typeof service
    const hasRegister = typeof service.register
    return `${kind} (register: ${hasRegister})`
  } catch (error) {
    return `probe threw: ${error?.message ?? error}`
  }
}

function schedule(ctx, fn, ms) {
  if (typeof ctx.setTimeout === 'function') {
    const timer = ctx.setTimeout(fn, ms)
    if (typeof ctx.effect === 'function') ctx.effect(() => () => ctx.clearTimeout?.(timer))
    return
  }
  const timer = setTimeout(fn, ms)
  timer.unref?.()
}

/** Internals for the smoke test; not part of the plugin surface. */
export const __test = { excluded, satisfiesRange, compareAsc, parseWorkspace, readPolicy, computeState, cachedState }
