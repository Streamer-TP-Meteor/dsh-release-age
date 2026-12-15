/**
 * dsh-release-age — client half (hand-written, no build step).
 *
 * Two mounts on the official plugin detail page:
 *   plugins.detail.badge    a pill beside the title: which version is installable
 *                           right now, and how long the newer ones still have to wait
 *   plugins.detail.section  the version list again, with the observation window
 *                           applied, plus a button that only offers versions the
 *                           installer will actually accept
 *
 * Data comes from this plugin's own host routes (`/api/dsh-release-age/...`),
 * because the client runtime exposes no pluginManager service.
 */
window.__ModuleLoader__.load({
  id: 'dsh-release-age',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo } = React

    const API = '/api/dsh-release-age'
    const CACHE_TTL_MS = 15_000
    const cache = new Map()

    const color = {
      text: 'var(--dsw-alias-label-primary, #1f2328)',
      muted: 'var(--dsw-alias-label-secondary, #6b7280)',
      border: 'var(--dsw-alias-border-l1, rgba(128,128,128,0.3))',
      layer: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.08))',
      good: 'var(--dsw-alias-state-success-primary, #2ea36b)',
      warn: 'var(--dsw-alias-state-warn-primary, #c9822a)',
      brand: 'var(--dsw-alias-brand-primary, #4f7cff)',
      error: 'var(--dsw-alias-state-error-primary, #d14343)',
    }

    /* ---------------------------------------------------------------- data */

    async function fetchState(name, force) {
      const hit = cache.get(name)
      if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value
      const url = `${API}/state?name=${encodeURIComponent(name)}`
      // The Host mounts this route only once its web server exists, which a cold
      // start can beat by a few hundred milliseconds — one quiet retry covers it.
      let response
      let bodyText = ''
      for (let attempt = 0; attempt < 2; attempt += 1) {
        response = await fetch(url, { headers: { accept: 'application/json' } })
        bodyText = typeof response.text === 'function' ? await response.text().catch(() => '') : ''
        if (response.ok || response.status !== 404 || attempt === 1) break
        await new Promise(resolve => setTimeout(resolve, 1200))
      }
      let payload = null
      try {
        payload = bodyText ? JSON.parse(bodyText) : null
      } catch {
        // Fall through to the status-based message below.
      }
      if (!response.ok || !payload || payload.ok !== true) {
        const hint =
          (payload && payload.error) || bodyText.replace(/\s+/g, ' ').slice(0, 120) || '空响应'
        throw new Error(`HTTP ${response.status} · ${url} · ${hint}`)
      }
      cache.set(name, { at: Date.now(), value: payload })
      return payload
    }

    async function fetchPolicy() {
      const url = `${API}/policy`
      const response = await fetch(url, { headers: { accept: 'application/json' } })
      const bodyText = typeof response.text === 'function' ? await response.text().catch(() => '') : ''
      let payload = null
      try {
        payload = bodyText ? JSON.parse(bodyText) : null
      } catch {
        // Keep the raw text for the message below.
      }
      if (!response.ok || !payload || payload.ok !== true) {
        throw new Error(
          `HTTP ${response.status} · ${url} · ${(payload && payload.error) || bodyText.slice(0, 120)}`,
        )
      }
      return payload
    }

    async function requestUpdate(name, version) {
      const response = await fetch(`${API}/update`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dsh-release-age': '1',
          accept: 'application/json',
        },
        body: JSON.stringify({ name, version }),
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        // Same as above.
      }
      if (!response.ok || !payload || payload.ok !== true) {
        throw new Error((payload && payload.error) || `HTTP ${response.status}`)
      }
      cache.delete(name)
      return payload
    }

    function useReleaseAge(subject) {
      const name = subject && subject.kind === 'bundle' && subject.pkg ? subject.pkg.name : null
      const installed = subject && subject.kind === 'bundle' && subject.pkg ? subject.pkg.version : null
      const [generation, setGeneration] = useState(0)
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)

      useEffect(() => {
        if (name === null) return undefined
        let live = true
        fetchState(name, generation > 0)
          .then(value => {
            if (live) {
              setState(value)
              setError(null)
            }
          })
          .catch(cause => {
            if (live) setError(String((cause && cause.message) || cause))
          })
        return () => {
          live = false
        }
      }, [name, generation])

      const reload = useCallback(() => {
        if (name !== null) cache.delete(name)
        setGeneration(value => value + 1)
      }, [name])

      return { name, installed, state, error, reload }
    }

    /* ----------------------------------------------------------- formatting */

    function waitText(minutes) {
      if (typeof minutes !== 'number' || !Number.isFinite(minutes)) return ''
      const left = Math.max(0, minutes)
      if (left >= 60) {
        const hours = left / 60
        const shown = hours >= 10 || Number.isInteger(hours) ? hours.toFixed(0) : hours.toFixed(1)
        return `还需 ${shown} 小时`
      }
      return `还需 ${Math.max(1, Math.round(left))} 分钟`
    }

    /** A window / duration written from pnpm minutes: 1440 -> "24 小时". */
    function hoursText(minutes) {
      if (typeof minutes !== 'number' || !Number.isFinite(minutes)) return ''
      if (minutes < 60) return `${Math.max(0, Math.round(minutes))} 分钟`
      const hours = minutes / 60
      return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} 小时`
    }

    function dayTime(iso) {
      if (!iso) return ''
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return ''
      const pad = value => String(value).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function pill(text, tone, title) {
      return h(
        'span',
        {
          key: text,
          title: title || undefined,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '1px 7px',
            borderRadius: 999,
            border: `1px solid ${tone.border}`,
            background: tone.background,
            color: tone.text,
            fontSize: 11,
            lineHeight: '18px',
            fontWeight: 500,
            whiteSpace: 'nowrap',
          },
        },
        text,
      )
    }

    const tone = {
      good: { text: color.good, border: color.good, background: 'transparent' },
      muted: { text: color.muted, border: color.border, background: 'transparent' },
      warn: { text: color.warn, border: color.warn, background: 'transparent' },
      bad: { text: color.error, border: color.error, background: 'transparent' },
    }

    /* --------------------------------------------------------------- badge */

    function Badge(props) {
      const { state } = useReleaseAge(props.subject)
      if (!state) return null
      const versions = Array.isArray(state.versions) ? state.versions : []
      const pending = Array.isArray(state.pending) ? state.pending : []
      if (versions.length === 0 || pending.length === 0) return null

      const items = []
      if (state.newestMature && pending[0].version !== state.newestMature) {
        items.push(
          pill(
            `可装 ${state.newestMature}`,
            tone.good,
            `${state.newestMature} 已过 ${hoursText(state.threshold)}发布观察期，现在就能装`,
          ),
        )
      }
      for (const entry of pending.slice(0, 2)) {
        items.push(
          pill(
            `${entry.version} ${waitText(entry.remainingMinutes) || '观察期内'}`,
            tone.muted,
            `${entry.version} 发布于 ${dayTime(entry.publishedLocal)}，未满 ${hoursText(state.threshold)}观察期，装了会被打回`,
          ),
        )
      }
      return h('span', { style: { display: 'inline-flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } }, items)
    }

    /* ------------------------------------------------------------- section */

    function statusOf(version, state) {
      if (state.installed && version.version === state.installed) return { text: '当前版本', tone: tone.muted }
      if (!version.installable) return { text: '与本机 DSH 不兼容', tone: tone.bad }
      if (version.deprecated) return { text: '已弃用', tone: tone.muted }
      if (!version.mature) {
        return { text: waitText(version.remainingMinutes) || '观察期内', tone: tone.warn }
      }
      if (version.prerelease) return { text: '预发布但可装', tone: tone.muted }
      return { text: '可装', tone: tone.good }
    }

    function Section(props) {
      const { name, state, error, reload } = useReleaseAge(props.subject)
      const [busy, setBusy] = useState(null)
      const [outcome, setOutcome] = useState(null)

      const run = useCallback(
        version => {
          if (name === null) return
          setBusy(version)
          setOutcome(null)
          requestUpdate(name, version)
            .then(() => {
              setOutcome({ ok: true, text: `已更新到 ${version}，界面可能需要刷新或重启 DSH 才能看到` })
              reload()
            })
            .catch(cause => {
              setOutcome({ ok: false, text: String((cause && cause.message) || cause) })
            })
            .finally(() => setBusy(null))
        },
        [name, reload],
      )

      const rows = useMemo(() => {
        if (!state || !Array.isArray(state.versions)) return []
        return state.versions.slice().reverse()
      }, [state])

      if (name === null) return null
      if (error) {
        return h('div', { style: { padding: '10px 12px', fontSize: 12, color: color.muted } }, `发布观察期读取失败：${error}`)
      }
      if (!state) return null

      return h(
        'div',
        {
          style: {
            marginTop: 16,
            paddingTop: 14,
            borderTop: `1px solid ${color.border}`,
            color: color.text,
          },
        },
        h(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 } },
          h('div', { style: { fontSize: 13, fontWeight: 600 } }, '可安装的版本（按发布观察期）'),
          state.threshold > 0
            ? pill(`观察期 ${hoursText(state.threshold)}`, tone.muted, `配置来源：${state.policySource}（pnpm minimumReleaseAge）`)
            : pill('无观察期', tone.good, 'pnpm 没有设置 minimumReleaseAge'),
          state.newestMature
            ? pill(`现在最高可装 ${state.newestMature}`, tone.good, '这个版本已经过了观察期')
            : pill('暂时没有可装版本', tone.warn, '最新的版本都还没过观察期'),
          h(
            'button',
            {
              type: 'button',
              onClick: reload,
              style: {
                marginLeft: 'auto',
                padding: '2px 8px',
                fontSize: 11,
                color: color.muted,
                background: 'transparent',
                border: `1px solid ${color.border}`,
                borderRadius: 6,
                cursor: 'pointer',
              },
            },
            '刷新',
          ),
        ),
        h(
          'div',
          { style: { fontSize: 11, color: color.muted, marginBottom: 8, lineHeight: '18px' } },
          '带“更新到此版本”的版本现在装一定成功；标“还需 …”的版本已发布但未过观察期，官方页面点更新会被打回。',
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          rows.map(version => {
            const status = statusOf(version, state)
            const isInstalled = state.installed === version.version
            const canUpdate = version.installable && version.mature && !isInstalled && !version.deprecated
            const label = busy === version.version ? '更新中…' : '更新到此版本'
            return h(
              'div',
              {
                key: version.version,
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '5px 8px',
                  borderRadius: 8,
                  background: isInstalled ? color.layer : 'transparent',
                  border: `1px solid ${isInstalled ? color.border : 'transparent'}`,
                },
              },
              h(
                'code',
                {
                  style: {
                    fontFamily: 'var(--dsw-alias-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
                    fontSize: 12,
                    color: isInstalled ? color.text : version.mature ? color.text : color.muted,
                    opacity: version.mature ? 1 : 0.62,
                    minWidth: 64,
                  },
                },
                version.version,
              ),
              h('span', { style: { fontSize: 11, color: status.tone.text, minWidth: 92 } }, status.text),
              h('span', { style: { fontSize: 11, color: color.muted, flex: 1, textAlign: 'right' } }, dayTime(version.publishedLocal)),
              canUpdate
                ? h(
                    'button',
                    {
                      type: 'button',
                      disabled: busy !== null,
                      onClick: () => run(version.version),
                      style: {
                        padding: '2px 9px',
                        fontSize: 11,
                        borderRadius: 6,
                        border: `1px solid ${color.brand}`,
                        background: 'transparent',
                        color: color.brand,
                        cursor: busy === null ? 'pointer' : 'default',
                        opacity: busy === null ? 1 : 0.5,
                      },
                    },
                    label,
                  )
                : h('span', { style: { fontSize: 11, color: color.muted, minWidth: 76, textAlign: 'center' } }, isInstalled ? '已安装' : ''),
            )
          }),
        ),
        outcome
          ? h(
              'div',
              {
                style: {
                  marginTop: 8,
                  fontSize: 11,
                  lineHeight: '18px',
                  color: outcome.ok ? color.good : color.error,
                },
              },
              outcome.text,
            )
          : null,
      )
    }

    /* ----------------------------------------------------------- list page */

    /*
     * The installed list is built by the official plugin manager and exposes no
     * slot per row, so this is a small DOM enhancement: whenever a row shows
     * the official "可更新" tag, append our observation-window pill at the end
     * of that row's title line (after name and official tags). Rows without a
     * known update are left alone.
     *
     * The official "可更新" tag comes from the page's own update check and
     * names the same candidate this plugin evaluates: the newest installable,
     * non-deprecated, non-prerelease version. Our pill only answers whether
     * that candidate has passed pnpm's minimumReleaseAge: green "已过观察期",
     * or amber "还需 …".
     */

    const READY_TEXT = '已过观察期'
    const PILL_CLASS = 'dsh-release-age-list-pill'
    const LIST_CONCURRENCY = 4
    // Re-read a visible update's state about once a minute, so a re-run of the
    // official check (which may name a different candidate) is picked up
    // without reloading the page. The Host's 60s cache keeps this cheap.
    const LIST_STALE_MS = 60_000
    const LIST_RETRY_MS = 8_000
    /** Official `statusUpdateAvailable` copy, in the locales this plugin may run under. */
    const UPDATE_LABELS = new Set([
      '可更新',
      'Update available',
      'アップデートあり',
      'Actualización disponible',
      'Mise à jour disponible',
      'Update verfügbar',
      'Доступно обновление',
      'Atualização disponível',
    ])

    function listStyle() {
      // Same capsule geometry as the official status tag (Tag + .statusTag):
      // 18px tall, 10px text, tight padding, tinted palette.
      return [
        `.${PILL_CLASS}{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;font-size:10px;line-height:1;font-weight:500;white-space:nowrap;font-variant-numeric:tabular-nums;}`,
        `.${PILL_CLASS}[data-tone="success"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);color:var(--dsw-alias-state-success-primary);}`,
        `.${PILL_CLASS}[data-tone="warning"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent);color:var(--dsw-alias-state-warn-primary);}`,
        `.${PILL_CLASS}[data-tone="outline"]{border:0.5px solid var(--dsw-alias-border-l4);color:var(--dsw-alias-label-tertiary);}`,
      ].join('\n')
    }

    /** The title line of one installed plugin card: li > cardHead > cardMain > titleRow. */
    function listTitleRow(card) {
      const head = card.firstElementChild
      if (!head) return null
      const main = head.children[1]
      const row = main && main.firstElementChild
      if (!row || row.tagName !== 'DIV') return null
      for (const child of Array.from(row.children)) {
        if (child.tagName === 'BUTTON') return row
      }
      return null
    }

    function showsOfficialUpdate(row, ownBadge) {
      for (const child of Array.from(row.children)) {
        if (child === ownBadge || child.tagName === 'BUTTON') continue
        const text = (child.textContent || '').trim()
        if (UPDATE_LABELS.has(text)) return true
      }
      return false
    }

    /** Same choice the official page makes: newest installable, non-deprecated, non-prerelease. */
    function updateCandidate(state) {
      const versions = state && Array.isArray(state.versions) ? state.versions : []
      return (
        versions.find(version => version && version.installable && !version.prerelease && !version.deprecated) ||
        null
      )
    }

    /** Minutes left, recomputed from when the Host answered so the countdown stays live. */
    function remainingNow(state, candidate) {
      if (!candidate || candidate.mature) return 0
      const base = typeof candidate.remainingMinutes === 'number' ? candidate.remainingMinutes : 0
      const checkedAt = Date.parse(state.checkedAt || '')
      if (!Number.isFinite(checkedAt)) return Math.max(0, base)
      return Math.max(0, base - (Date.now() - checkedAt) / 60_000)
    }

    function startListBadges() {
      if (typeof document === 'undefined') return () => {}
      if (!document.body) {
        let stop = () => {}
        const onReady = () => {
          stop = startListBadges()
        }
        document.addEventListener('DOMContentLoaded', onReady, { once: true })
        return () => {
          document.removeEventListener('DOMContentLoaded', onReady)
          stop()
        }
      }

      const style = document.createElement('style')
      style.setAttribute('data-dsh-release-age', 'style')
      style.textContent = listStyle()
      document.head.appendChild(style)

      const entries = new Map()
      const queue = []
      let active = 0
      let scheduled = null

      function drop(entry) {
        entry.dropped = true
        if (entries.get(entry.card) === entry) entries.delete(entry.card)
        if (entry.retryTimer) {
          clearTimeout(entry.retryTimer)
          entry.retryTimer = null
        }
        if (entry.badge.parentNode) entry.badge.remove()
      }

      function render(entry) {
        const badge = entry.badge
        if (entry.dropped) return
        if (entry.error) {
          if (badge.getAttribute('data-tone') !== 'outline') badge.setAttribute('data-tone', 'outline')
          if (badge.textContent !== '观察期读取失败') badge.textContent = '观察期读取失败'
          badge.title = `${entry.error}（稍后自动重试）`
          badge.setAttribute('aria-label', badge.title)
          badge.style.display = ''
          return
        }
        if (!entry.state) {
          badge.style.display = 'none'
          return
        }
        const candidate = updateCandidate(entry.state)
        if (!candidate) {
          // Git / link installs (or a DSH-incompatible newer version) have no
          // observation window to add; keep the node hidden so React updates
          // do not fight us over a removed child.
          badge.style.display = 'none'
          return
        }
        const remaining = remainingNow(entry.state, candidate)
        if (remaining > 0.05) {
          badge.setAttribute('data-tone', 'warning')
          const text = waitText(remaining)
          if (badge.textContent !== text) badge.textContent = text
          badge.title = `${candidate.version} 发布于 ${dayTime(candidate.publishedLocal)}，未满 ${hoursText(entry.state.threshold)}发布观察期，还需约 ${hoursText(remaining)}。`
          badge.setAttribute('aria-label', badge.title)
        } else {
          badge.setAttribute('data-tone', 'success')
          if (badge.textContent !== READY_TEXT) badge.textContent = READY_TEXT
          badge.title = `${candidate.version} 已过 ${hoursText(entry.state.threshold)}发布观察期，现在可以更新。`
          badge.setAttribute('aria-label', badge.title)
        }
        badge.style.display = ''
      }

      function pump() {
        while (active < LIST_CONCURRENCY && queue.length > 0) {
          const entry = queue.shift()
          entry.queued = false
          if (entry.dropped || entries.get(entry.card) !== entry) continue
          active += 1
          load(entry).finally(() => {
            active -= 1
            pump()
          })
        }
      }

      function scheduleRetry(entry, ms) {
        if (entry.dropped || entry.retryTimer) return
        entry.retryTimer = setTimeout(() => {
          entry.retryTimer = null
          if (!entry.dropped && entries.get(entry.card) === entry) enqueue(entry, true)
        }, ms)
      }

      function enqueue(entry, force) {
        if (entry.dropped || entry.loading || entry.queued) return
        if (force) entry.force = true
        entry.queued = true
        queue.push(entry)
        pump()
      }

      function load(entry) {
        entry.loading = true
        const force = entry.force === true
        entry.force = false
        if (entry.retryTimer) {
          clearTimeout(entry.retryTimer)
          entry.retryTimer = null
        }
        return fetchState(entry.name, force)
          .then(state => {
            if (entry.dropped || entries.get(entry.card) !== entry) return
            entry.state = state
            entry.error = null
            entry.loadedAt = Date.now()
            render(entry)
            // A refusal (or a listing with nothing to compare) can be a
            // transient answer while the Host is busy; retry instead of
            // staying blank for the whole stale window.
            if (!updateCandidate(state)) scheduleRetry(entry, state && state.status === 'refused' ? LIST_RETRY_MS : 30_000)
          })
          .catch(cause => {
            if (entry.dropped || entries.get(entry.card) !== entry) return
            entry.error = String((cause && cause.message) || cause)
            entry.loadedAt = Date.now()
            render(entry)
            scheduleRetry(entry, LIST_RETRY_MS)
          })
          .finally(() => {
            entry.loading = false
          })
      }

      function reconcile() {
        if (!document.body) return
        for (const card of Array.from(document.querySelectorAll('[data-plugin-package]'))) {
          const row = listTitleRow(card)
          if (!row) continue
          let entry = entries.get(card)
          if (!showsOfficialUpdate(row, entry ? entry.badge : null)) {
            if (entry) drop(entry)
            continue
          }
          const name = card.getAttribute('data-plugin-package')
          if (!name) continue
          if (entry && entry.name !== name) {
            drop(entry)
            entry = undefined
          }
          if (!entry) {
            const badge = document.createElement('span')
            badge.className = PILL_CLASS
            badge.setAttribute('data-dsh-release-age', 'pill')
            badge.setAttribute('data-tone', 'outline')
            badge.style.display = 'none'
            entry = {
              card,
              name,
              badge,
              state: null,
              error: null,
              loadedAt: 0,
              loading: false,
              queued: false,
              dropped: false,
              retryTimer: null,
            }
            entries.set(card, entry)
          }
          // React owns this row; whenever it rewrites the row, put our pill
          // back as the last title-line child (after name and official tags).
          if (entry.badge.parentNode !== row || row.lastElementChild !== entry.badge) row.appendChild(entry.badge)
          render(entry)
          if (!entry.state && !entry.error && !entry.loading && !entry.queued) enqueue(entry)
        }
        for (const [card, entry] of Array.from(entries)) {
          if (!card.isConnected) drop(entry)
        }
      }

      const schedule = () => {
        if (scheduled !== null) return
        scheduled = setTimeout(() => {
          scheduled = null
          reconcile()
        }, 80)
      }
      const observer = new MutationObserver(schedule)
      observer.observe(document.body, { childList: true, subtree: true })

      const tick = setInterval(() => {
        const now = Date.now()
        for (const entry of Array.from(entries.values())) {
          render(entry)
          if (
            entry.state &&
            !entry.loading &&
            !entry.queued &&
            now - entry.loadedAt > LIST_STALE_MS
          ) {
            enqueue(entry, true)
          }
        }
      }, 15_000)

      reconcile()

      return () => {
        if (scheduled !== null) {
          clearTimeout(scheduled)
          scheduled = null
        }
        observer.disconnect()
        clearInterval(tick)
        for (const entry of Array.from(entries.values())) drop(entry)
        queue.length = 0
        if (style.parentNode) style.remove()
      }
    }

    /* ------------------------------------------------------------- register */

    function apply(ctx) {
      const register = (slot, id, order, label, component) => {
        try {
          ctx.slots.inject(slot, () =>
            ctx.slots.register({ name: slot, id, order, label: () => label }, props => h(component, props)),
          )
        } catch (cause) {
          console.warn('[release-age] 槽位注册失败', slot, cause)
        }
      }
      register('plugins.detail.badge', 'release-age-badge', 60, '发布观察期', Badge)
      register('plugins.detail.section', 'release-age-section', 40, '可安装版本', Section)

      // The installed list rows are official React nodes; append the pill via
      // a DOM enhancer, owned by this plugin and removed with it.
      const stopList = startListBadges()
      if (typeof ctx.effect === 'function') ctx.effect(() => stopList)
      else if (typeof ctx.on === 'function') ctx.on('dispose', stopList)
    }

    module.exports = { apply, inject: ['slots'], name: 'dsh-release-age' }
    return module.exports
  },
})
