/**
 * dsh-release-age — client half (hand-written, no build step).
 *
 * What it shows:
 *   plugins.detail.badge    one conclusion beside the title (which update is
 *                           installable now, which still has to wait)
 *   DOM enhancer            DSH 0.4 sidebar rows (a compact pill after the
 *                           official update dot), DSH 0.4 version rows inside
 *                           the version information panel, and the legacy
 *                           installed-list cards of older DSH releases
 *   plugins.detail.section  legacy only: the older version list, replaced in
 *                           DSH 0.4 by the per-row tags above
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
    const { useState, useEffect, useCallback, useMemo, useRef } = React

    const API = '/api/dsh-release-age'
    const CACHE_TTL_MS = 15_000
    const CACHE_STALE_MS = 60_000
    const RETRY_MS = 8_000
    const cache = new Map()
    const inflight = new Map()

    const PILL_CLASS = 'dsh-release-age-pill'
    const BADGE_WRAP_CLASS = 'dsh-release-age-badge'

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
      const flying = inflight.get(name)
      if (flying) return flying
      const task = (async () => {
        const url = `${API}/state?name=${encodeURIComponent(name)}`
        // The Host mounts this route only once its web server exists, which a
        // cold start can beat by a few hundred milliseconds — one quiet retry covers it.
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
          const hint = (payload && payload.error) || bodyText.replace(/\s+/g, ' ').slice(0, 120) || '空响应'
          throw new Error(`HTTP ${response.status} · ${url} · ${hint}`)
        }
        cache.set(name, { at: Date.now(), value: payload })
        return payload
      })().finally(() => {
        if (inflight.get(name) === task) inflight.delete(name)
      })
      inflight.set(name, task)
      return task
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

    function useReleaseAge(subject, active = true) {
      const isBundle = Boolean(subject && subject.kind === 'bundle' && subject.pkg)
      const name = isBundle ? subject.pkg.name : null
      const installed = isBundle ? subject.pkg.version : null
      const [generation, setGeneration] = useState(0)
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)

      useEffect(() => {
        if (!active || name === null) return undefined
        let live = true
        let retryTimer = null
        setState(prev => (prev && prev.name === name ? prev : null))
        setError(null)
        const load = force => {
          fetchState(name, force)
            .then(value => {
              if (!live) return
              setState(value)
              setError(null)
            })
            .catch(cause => {
              if (!live) return
              setError({ name, message: String((cause && cause.message) || cause) })
              if (retryTimer) clearTimeout(retryTimer)
              retryTimer = setTimeout(() => {
                retryTimer = null
                if (live) load(true)
              }, RETRY_MS)
            })
        }
        load(generation > 0)
        const refresh = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') load(true)
        }, CACHE_STALE_MS)
        return () => {
          live = false
          clearInterval(refresh)
          if (retryTimer) clearTimeout(retryTimer)
        }
      }, [name, generation, active])

      const reload = useCallback(() => {
        if (name !== null) cache.delete(name)
        setGeneration(value => value + 1)
      }, [name])

      const current = state && state.name === name ? state : null
      const currentError = error && error.name === name ? error.message : null
      return { name, installed, state: current, error: currentError, reload }
    }

    /** Re-render periodically so countdowns tick on their own. */
    function useTick(ms) {
      const [, setTick] = useState(0)
      useEffect(() => {
        const timer = setInterval(() => setTick(value => value + 1), ms)
        return () => clearInterval(timer)
      }, [ms])
    }

    /* ----------------------------------------------------------- formatting */

    /** A duration from pnpm minutes: 1440 -> "24 小时", 45 -> "45 分钟". */
    function durationText(minutes) {
      if (typeof minutes !== 'number' || !Number.isFinite(minutes)) return ''
      const left = Math.max(0, minutes)
      if (left >= 60) {
        const hours = left / 60
        const shown = hours >= 10 || Number.isInteger(hours) ? hours.toFixed(0) : hours.toFixed(1)
        return `${shown} 小时`
      }
      return `${Math.max(1, Math.round(left))} 分钟`
    }

    function waitText(minutes) {
      const text = durationText(minutes)
      return text ? `还需等 ${text}` : ''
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

    /* --------------------------------------------------------------- badge */

    function Pill({ text, tone, title }) {
      return h(
        'span',
        {
          className: PILL_CLASS,
          'data-tone': tone,
          title: title || undefined,
          'aria-label': title || undefined,
        },
        text,
      )
    }

    function Badge(props) {
      const { name, state, error } = useReleaseAge(props.subject, true)
      useTick(15_000)
      if (name === null) return null
      if (error && !state) {
        return h(
          'span',
          { className: BADGE_WRAP_CLASS },
          h(Pill, { text: '观察期读取失败', tone: 'outline', title: `读取失败：${error}（稍后自动重试）` }),
        )
      }
      if (!state) return null
      const candidate = updateCandidate(state)
      if (!candidate) return null
      const remaining = remainingNow(state, candidate)
      const items = []
      if (remaining > 0.05) {
        items.push(
          h(Pill, {
            key: 'candidate',
            text: `${candidate.version} ${waitText(remaining) || '观察期内'}`,
            tone: 'warning',
            title: `${candidate.version} 发布于 ${dayTime(candidate.publishedLocal)}，未满 ${hoursText(state.threshold)}发布观察期，还需约 ${hoursText(remaining)}。`,
          }),
        )
        if (state.newestMature && state.newestMature !== state.installed && state.newestMature !== candidate.version) {
          items.push(
            h(Pill, {
              key: 'mature',
              text: `可装 ${state.newestMature}`,
              tone: 'success',
              title: `${state.newestMature} 已过 ${hoursText(state.threshold)}发布观察期，现在就能装`,
            }),
          )
        }
      } else {
        items.push(
          h(Pill, {
            key: 'candidate',
            text: '已过观察期',
            tone: 'success',
            title: `${candidate.version} 已过 ${hoursText(state.threshold)}发布观察期，现在可以更新。`,
          }),
        )
      }
      return h('span', { className: BADGE_WRAP_CLASS }, items)
    }

    /* ------------------------------------------------------------- section */

    function statusOf(version, state) {
      if (state.installed && version.version === state.installed) return { text: '当前版本', color: color.muted }
      if (!version.installable) return { text: '与本机 DSH 不兼容', color: color.error }
      if (version.deprecated) return { text: '已弃用', color: color.muted }
      if (!version.mature) return { text: waitText(version.remainingMinutes) || '观察期内', color: color.warn }
      if (version.prerelease) return { text: '预发布但可装', color: color.muted }
      return { text: '可装', color: color.good }
    }

    function legacyPill(text, tone, title) {
      return h(
        'span',
        {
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

    const legacyTone = {
      good: { text: color.good, border: color.good, background: 'transparent' },
      muted: { text: color.muted, border: color.border, background: 'transparent' },
      warn: { text: color.warn, border: color.warn, background: 'transparent' },
      bad: { text: color.error, border: color.error, background: 'transparent' },
    }

    function Section(props) {
      const probeRef = useRef(null)
      const [legacy, setLegacy] = useState(null)
      useEffect(() => {
        const node = probeRef.current
        if (!node) return
        const detail = node.closest('[data-plugin-detail]')
        // DSH 0.4 renders the version list itself inside [data-plugin-detail];
        // the old bottom section must not repeat it there.
        setLegacy(!(detail && detail.querySelector('[data-plugin-versions]')))
      }, [])

      const { name, state, error, reload } = useReleaseAge(props.subject, legacy === true)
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

      if (legacy === null) return h('span', { ref: probeRef, hidden: true, 'data-dsh-release-age': 'probe' })
      if (legacy === false) return null
      if (name === null) return null
      if (error && !state) {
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
            ? legacyPill(`观察期 ${hoursText(state.threshold)}`, legacyTone.muted, `配置来源：${state.policySource}（pnpm minimumReleaseAge）`)
            : legacyPill('无观察期', legacyTone.good, 'pnpm 没有设置 minimumReleaseAge'),
          state.newestMature
            ? legacyPill(`现在最高可装 ${state.newestMature}`, legacyTone.good, '这个版本已经过了观察期')
            : legacyPill('暂时没有可装版本', legacyTone.warn, '最新的版本都还没过观察期'),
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
              h('span', { style: { fontSize: 11, color: status.color, minWidth: 92 } }, status.text),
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

    /* ------------------------------------------------------ DOM enhancer */

    /*
     * Official plugin pages expose no per-row or per-version slot, so this is a
     * small DOM enhancement. It attaches to three kinds of official nodes and
     * always sits beside the official signal, never replaces it:
     *
     *   legacy  old installed-list card that shows the official "可更新" tag
     *   nav     DSH 0.4 sidebar entry whose official update dot is visible
     *   version DSH 0.4 version row inside the version information panel
     *
     * Every node is owned by the official page; whenever React rewrites it the
     * enhancer places our pill again. Nothing else in the page is touched.
     */

    const READY_TEXT = '已过观察期'
    const LIST_CONCURRENCY = 4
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

    function pillStyleText() {
      return [
        `.${PILL_CLASS}{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;font-size:10px;line-height:1;font-weight:500;white-space:nowrap;font-variant-numeric:tabular-nums;flex:none;}`,
        `.${PILL_CLASS}[data-tone="success"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2ea36b) 10%,transparent);color:var(--dsw-alias-state-success-primary,#2ea36b);}`,
        `.${PILL_CLASS}[data-tone="warning"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#c9822a) 12%,transparent);color:var(--dsw-alias-state-warn-primary,#c9822a);}`,
        `.${PILL_CLASS}[data-tone="outline"]{background:color-mix(in srgb,var(--dsw-alias-label-tertiary,#6b7280) 8%,transparent);color:var(--dsw-alias-label-tertiary,#6b7280);}`,
        `.${BADGE_WRAP_CLASS}{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;}`,
      ].join('\n')
    }

    /** Old installed-list card title line: li > cardHead > cardMain > titleRow. */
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

    /** DSH 0.4 sidebar row: div[data-plugin-package] > button, with the official update dot inside. */
    function navRowAnchor(card) {
      if (card.tagName !== 'DIV') return null
      let button = null
      for (const child of Array.from(card.children)) {
        if (child.tagName === 'BUTTON') {
          button = child
          break
        }
      }
      if (!button) return null
      for (const node of Array.from(button.querySelectorAll('[role="img"]'))) {
        const label = (node.getAttribute('aria-label') || '').trim()
        if (UPDATE_LABELS.has(label)) return { button, dot: node }
      }
      return null
    }

    /** DSH 0.4 version row: li > versionMain > versionTitle. */
    function versionRowTitle(row) {
      const main = row.firstElementChild
      if (!main || main.tagName !== 'DIV') return null
      const title = main.firstElementChild
      if (!title || title.tagName !== 'DIV') return null
      return title
    }

    function startDomEnhancements() {
      if (typeof document === 'undefined') return () => {}
      if (!document.body) {
        let stop = () => {}
        const onReady = () => {
          stop = startDomEnhancements()
        }
        document.addEventListener('DOMContentLoaded', onReady, { once: true })
        return () => {
          document.removeEventListener('DOMContentLoaded', onReady)
          stop()
        }
      }

      const style = document.createElement('style')
      style.setAttribute('data-dsh-release-age', 'style')
      style.textContent = pillStyleText()
      document.head.appendChild(style)

      const entries = new Map()
      const queue = []
      let active = 0
      let scheduled = null

      function drop(entry) {
        entry.dropped = true
        if (entries.get(entry.anchor) === entry) entries.delete(entry.anchor)
        if (entry.retryTimer) {
          clearTimeout(entry.retryTimer)
          entry.retryTimer = null
        }
        if (entry.badge.parentNode) entry.badge.remove()
      }

      function setBadge(badge, text, tone, title) {
        if (badge.textContent !== text) badge.textContent = text
        if (badge.getAttribute('data-tone') !== tone) badge.setAttribute('data-tone', tone)
        badge.title = title || ''
        if (title) badge.setAttribute('aria-label', title)
        else badge.removeAttribute('aria-label')
        if (badge.style.display === 'none') badge.style.display = ''
      }

      function hideBadge(badge) {
        if (badge.style.display !== 'none') badge.style.display = 'none'
      }

      function render(entry) {
        const badge = entry.badge
        if (entry.dropped) return
        if (entry.error && !entry.state) {
          setBadge(
            badge,
            entry.kind === 'legacy' ? '观察期读取失败' : '读取失败',
            'outline',
            `${entry.error}（稍后自动重试）`,
          )
          return
        }
        if (!entry.state) {
          hideBadge(badge)
          return
        }

        if (entry.kind === 'version') {
          const version = entry.version
          if (!version || entry.state.installed === version) {
            hideBadge(badge)
            return
          }
          const list = Array.isArray(entry.state.versions) ? entry.state.versions : []
          const item = list.find(value => value && value.version === version)
          if (!item || !item.installable || item.deprecated) {
            hideBadge(badge)
            return
          }
          const remaining = remainingNow(entry.state, item)
          if (remaining > 0.05) {
            setBadge(
              badge,
              waitText(remaining) || '观察期内',
              'warning',
              `${item.version} 发布于 ${dayTime(item.publishedLocal)}，未满 ${hoursText(entry.state.threshold)}发布观察期，还需约 ${hoursText(remaining)}。`,
            )
          } else {
            setBadge(
              badge,
              READY_TEXT,
              'success',
              `${item.version} 已过 ${hoursText(entry.state.threshold)}发布观察期，现在可以更新。`,
            )
          }
          return
        }

        const candidate = updateCandidate(entry.state)
        if (!candidate) {
          hideBadge(badge)
          return
        }
        const remaining = remainingNow(entry.state, candidate)
        if (remaining > 0.05) {
          const text = entry.kind === 'nav' ? durationText(remaining) || '观察期内' : waitText(remaining) || '观察期内'
          setBadge(
            badge,
            text,
            'warning',
            `${candidate.version} 发布于 ${dayTime(candidate.publishedLocal)}，未满 ${hoursText(entry.state.threshold)}发布观察期，还需约 ${hoursText(remaining)}。`,
          )
        } else {
          setBadge(
            badge,
            entry.kind === 'nav' ? '可装' : READY_TEXT,
            'success',
            `${candidate.version} 已过 ${hoursText(entry.state.threshold)}发布观察期，现在可以更新。`,
          )
        }
      }

      function pump() {
        while (active < LIST_CONCURRENCY && queue.length > 0) {
          const entry = queue.shift()
          entry.queued = false
          if (entry.dropped || entries.get(entry.anchor) !== entry) continue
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
          if (!entry.dropped && entries.get(entry.anchor) === entry) enqueue(entry, true)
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
            if (entry.dropped || entries.get(entry.anchor) !== entry) return
            entry.state = state
            entry.error = null
            entry.loadedAt = Date.now()
            render(entry)
            if (!updateCandidate(state)) scheduleRetry(entry, state && state.status === 'refused' ? LIST_RETRY_MS : 30_000)
          })
          .catch(cause => {
            if (entry.dropped || entries.get(entry.anchor) !== entry) return
            entry.error = String((cause && cause.message) || cause)
            entry.loadedAt = Date.now()
            render(entry)
            scheduleRetry(entry, LIST_RETRY_MS)
          })
          .finally(() => {
            entry.loading = false
          })
      }

      function ensureEntry(anchor, kind, name, version) {
        let entry = entries.get(anchor)
        if (entry && (entry.kind !== kind || entry.name !== name || entry.version !== (version ?? null))) {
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
            anchor,
            kind,
            name,
            version: version ?? null,
            badge,
            state: null,
            error: null,
            loadedAt: 0,
            loading: false,
            queued: false,
            dropped: false,
            retryTimer: null,
          }
          entries.set(anchor, entry)
        }
        return entry
      }

      function placeBadge(entry, parent, beforeNode) {
        const badge = entry.badge
        if (beforeNode) {
          if (badge.parentNode !== parent || badge.nextSibling !== beforeNode) parent.insertBefore(badge, beforeNode)
        } else if (badge.parentNode !== parent || badge !== parent.lastElementChild) {
          parent.appendChild(badge)
        }
      }

      function use(entry) {
        render(entry)
        if (!entry.state && !entry.error && !entry.loading && !entry.queued) enqueue(entry)
      }

      function reconcile() {
        if (!document.body) return
        for (const detail of Array.from(document.querySelectorAll('[data-plugin-detail]'))) {
          const name = detail.getAttribute('data-plugin-detail')
          if (!name) continue
          const box = detail.querySelector('[data-plugin-versions]')
          if (!box) continue
          for (const row of Array.from(box.querySelectorAll('li[data-plugin-version]'))) {
            const version = row.getAttribute('data-plugin-version')
            const title = versionRowTitle(row)
            if (!version || !title) continue
            const entry = ensureEntry(row, 'version', name, version)
            placeBadge(entry, title, null)
            use(entry)
          }
        }
        for (const card of Array.from(document.querySelectorAll('[data-plugin-package]'))) {
          const name = card.getAttribute('data-plugin-package')
          if (!name) continue
          const nav = navRowAnchor(card)
          if (nav) {
            const entry = ensureEntry(card, 'nav', name, null)
            placeBadge(entry, nav.button, nav.dot.nextSibling)
            use(entry)
            continue
          }
          const row = listTitleRow(card)
          const existing = entries.get(card)
          if (row && showsOfficialUpdate(row, existing ? existing.badge : null)) {
            const entry = ensureEntry(card, 'legacy', name, null)
            placeBadge(entry, row, null)
            use(entry)
          } else if (existing) {
            drop(existing)
          }
        }
        for (const [anchor, entry] of Array.from(entries)) {
          if (!anchor.isConnected) drop(entry)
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
          if (entry.state && !entry.loading && !entry.queued && now - entry.loadedAt > LIST_STALE_MS) {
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

      const stopDom = startDomEnhancements()
      if (typeof ctx.effect === 'function') ctx.effect(() => stopDom)
      else if (typeof ctx.on === 'function') ctx.on('dispose', stopDom)
    }

    module.exports = { apply, inject: ['slots'], name: 'dsh-release-age' }
    return module.exports
  },
})
