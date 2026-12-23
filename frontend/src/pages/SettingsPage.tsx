import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Link } from 'react-router-dom'
import { api } from '../api'
import type { Provider, ProviderTestResult } from '../api'
import HealthPage from './HealthPage'

type SettingsTab = 'general' | 'editor' | 'storage' | 'performance' | 'camera' | 'providers' | 'health' | 'advanced'

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'editor', label: 'Editor Defaults' },
  { id: 'storage', label: 'Storage & Cache' },
  { id: 'performance', label: 'Performance' },
  { id: 'camera', label: 'Camera & Media' },
  { id: 'providers', label: 'AI Providers' },
  { id: 'health', label: 'System Health' },
  { id: 'advanced', label: 'Advanced' },
]

const ASPECT_KEY = 'studio.editor.aspect'

const ADVANCED_LINKS: { to: string; label: string; desc: string; planned?: boolean }[] = [
  { to: '/renders', label: 'Production jobs', desc: 'Queued, running and completed render / QC jobs across projects.' },
  { to: '/agent-activity', label: 'Agent Activity', desc: 'Recent task runs from real job records.' },
  { to: '/agent-logs', label: 'Agent Logs', desc: 'Per-job execution logs (raw diagnostics).' },
  { to: '/publishing', label: 'Publishing', desc: 'Publish requests and per-platform state through n8n (stub workflow).' },
  { to: '/timelines', label: 'Timelines', desc: 'Timeline editing — not implemented.', planned: true },
  { to: '/assets', label: 'Assets / Templates', desc: 'Reusable assets and templates — not implemented.', planned: true },
]

interface Draft {
  base_url: string
  model: string
  enabled: boolean
  api_key: string
  timeout_s: number
  max_retries: number
  supports_vision: boolean
}

interface HealthLite {
  timezone: string
  n8n_webhook_configured: boolean
}

export default function SettingsPage() {
  const [params] = useSearchParams()
  const initialTab = (params.get('tab') || 'general') as SettingsTab
  const [tab, setTab] = useState<SettingsTab>(TABS.some((x) => x.id === initialTab) ? initialTab : 'general')
  const [appSettings, setAppSettings] = useState<Record<string, any> | null>(null)
  const [cacheInfo, setCacheInfo] = useState<any | null>(null)
  const [cacheBusy, setCacheBusy] = useState(false)
  const [appNotice, setAppNotice] = useState('')
  const [providers, setProviders] = useState<Provider[]>([])
  const [secretBackend, setSecretBackend] = useState('')
  const [health, setHealth] = useState<HealthLite | null>(null)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [results, setResults] = useState<Record<string, ProviderTestResult | { error: string }>>({})
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [defaultAspect, setDefaultAspect] = useState<string>(() => {
    try {
      const saved = window.localStorage.getItem(ASPECT_KEY)
      return saved || '9:16'
    } catch {
      return '9:16'
    }
  })

  async function refresh() {
    try {
      const body = await api.listProviders()
      setProviders(body.providers)
      setSecretBackend(body.secret_backend)
      setDrafts((prev) => {
        const next: Record<string, Draft> = { ...prev }
        for (const p of body.providers) {
          if (!next[p.id]) next[p.id] = { base_url: p.base_url, model: p.model, enabled: p.enabled, api_key: '', timeout_s: p.timeout_s ?? 60, max_retries: p.max_retries ?? 1, supports_vision: p.supports_vision !== false }
        }
        return next
      })
    } catch (e: any) {
      setError(e.message)
    }
  }

  useEffect(() => {
    refresh()
    api.getAppSettings().then(setAppSettings).catch(() => {})
    api.getCacheInfo().then(setCacheInfo).catch(() => {})
    api
      .health()
      .then((h: any) => setHealth({ timezone: h.timezone, n8n_webhook_configured: h.n8n_webhook_configured }))
      .catch(() => {})
  }, [])

  function setAspect(v: string) {
    setDefaultAspect(v)
    try {
      window.localStorage.setItem(ASPECT_KEY, v)
    } catch {
      /* storage unavailable */
    }
  }

  function setDraft(id: string, patch: Partial<Draft>) {
    setDrafts((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))
  }

  async function save(p: Provider) {
    const d = drafts[p.id]
    if (!d) return
    setBusy(p.id)
    setError('')
    setNotice('')
    try {
      const body: Record<string, unknown> = {
        base_url: d.base_url,
        model: d.model,
        enabled: d.enabled,
        timeout_s: d.timeout_s,
        max_retries: d.max_retries,
        supports_vision: d.supports_vision,
      } as Record<string, unknown>
      if (d.api_key.trim()) body.api_key = d.api_key.trim()
      await api.saveProvider(p.id, body as any)
      setDraft(p.id, { api_key: '' })
      setNotice(`${p.display} saved${d.api_key.trim() ? ' (key stored in Windows Credential Manager)' : ''}`)
      await refresh()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  async function removeKey(p: Provider) {
    setBusy(p.id)
    setError('')
    try {
      await api.deleteProviderKey(p.id)
      setNotice(`${p.display}: stored key removed`)
      await refresh()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  async function test(p: Provider, withDraftKey: boolean) {
    const d = drafts[p.id]
    setBusy(p.id)
    setError('')
    try {
      const body: Record<string, unknown> = {}
      if (withDraftKey && d.api_key.trim()) body.api_key = d.api_key.trim()
      const result = await api.testProvider(p.id, body)
      setResults((prev) => ({ ...prev, [p.id]: result }))
      if (withDraftKey && d.api_key.trim()) setDraft(p.id, { api_key: '' })
    } catch (e: any) {
      setResults((prev) => ({ ...prev, [p.id]: { error: e.message } }))
    } finally {
      setBusy('')
    }
  }

  async function saveAppSection(section: string, patch: Record<string, unknown>) {
    if (!appSettings) return
    const next = { ...appSettings, [section]: { ...(appSettings[section] || {}), ...patch } }
    setAppSettings(next)
    try {
      const saved = await api.saveAppSettings({ [section]: patch })
      setAppSettings(saved)
      setAppNotice('Settings saved.')
      window.setTimeout(() => setAppNotice(''), 2500)
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function clearCache(scope: string) {
    setCacheBusy(true)
    try {
      const res = await api.clearCache(scope)
      setCacheInfo(await api.getCacheInfo())
      setAppNotice(`Cleared ${scope} cache (${Math.round((res.freed_bytes || 0) / 1024)} KB freed).`)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setCacheBusy(false)
    }
  }

  const fmtMB = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`

  const activeProvider = providers.find((p) => p.enabled && p.api_key_set) ?? null

  const settingGroups: { label: string; items: { label: string; value: string }[] }[] = [
    {
      label: 'Appearance',
      items: [
        { label: 'Theme', value: 'Dark cinematic' },
        { label: 'Accent', value: 'Purple' },
      ],
    },
    {
      label: 'Workspace',
      items: [
        { label: 'Studio name', value: 'AI-VID Production Suite' },
        { label: 'Default export', value: '9:16 vertical (current pipeline)' },
      ],
    },
    {
      label: 'Local AI',
      items: [
        { label: 'Provider', value: activeProvider ? activeProvider.display : 'Not configured' },
        { label: 'Model', value: activeProvider ? activeProvider.model : '—' },
      ],
    },
    {
      label: 'Production',
      items: [
        { label: 'Approval mode', value: 'Review before final export' },
        { label: 'Original media', value: 'Read-only to agents' },
      ],
    },
    {
      label: 'Security',
      items: [
        { label: 'Secret storage', value: secretBackend || '…' },
        { label: 'Timezone', value: health?.timezone ?? '—' },
      ],
    },
  ]

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="page-sub muted">Application preferences, AI providers, and system health.</p>
        </div>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status" aria-live="polite">{notice}</p>}
      {appNotice && <p className="notice" role="status" aria-live="polite">{appNotice}</p>}

      <div className="settings-tabs" role="tablist" aria-label="Settings sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`settings-tab ${tab === t.id ? 'active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'general' && (
        <div className="ws-two settings-top">
          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">General settings</span>
            </div>
            <p className="muted small" style={{ marginTop: 0 }}>
              Preferences supported by the current app
            </p>
            {settingGroups.map((g) => (
              <div key={g.label} className="set-group">
                <div className="set-group-label">{g.label}</div>
                <div className="set-grid">
                  {g.items.map((it) => (
                    <div key={it.label} className="set-item">
                      <span className="set-item-label">{it.label}</span>
                      <span className="set-item-value">{it.value}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </section>

          <div className="ws-col">
            <section className="panel">
              <div className="panel-head"><span className="panel-title">Preferences</span></div>
              {appSettings && (
                <div className="set-grid">
                  <label className="editor-field">Theme
                    <select value={appSettings.general?.theme || 'Dark cinematic'} onChange={(e) => void saveAppSection('general', { theme: e.target.value })}>
                      <option value="Dark cinematic">Dark cinematic</option>
                      <option value="Midnight blue">Midnight blue</option>
                      <option value="High contrast">High contrast</option>
                    </select>
                  </label>
                  <label className="editor-field">Accent
                    <select value={appSettings.general?.accent || 'Purple'} onChange={(e) => void saveAppSection('general', { accent: e.target.value })}>
                      <option value="Purple">Purple</option>
                      <option value="Teal">Teal</option>
                      <option value="Amber">Amber</option>
                    </select>
                  </label>
                  <label className="check"><input type="checkbox" checked={appSettings.general?.autosave !== false} onChange={(e) => void saveAppSection('general', { autosave: e.target.checked })} /> Autosave timeline edits</label>
                  <label className="check"><input type="checkbox" checked={appSettings.general?.confirm_destructive !== false} onChange={(e) => void saveAppSection('general', { confirm_destructive: e.target.checked })} /> Confirm destructive actions</label>
                  <label className="editor-field">Startup behavior
                    <select value={appSettings.general?.startup_behavior || 'home'} onChange={(e) => void saveAppSection('general', { startup_behavior: e.target.value })}>
                      <option value="home">Open Home / Production Overview</option>
                      <option value="projects">Open Projects</option>
                      <option value="last">Reopen last project</option>
                    </select>
                  </label>
                  <label className="editor-field">Default project-data folder
                    <input value={appSettings.general?.default_projects_root || ''} onChange={(e) => void saveAppSection('general', { default_projects_root: e.target.value })} />
                  </label>
                </div>
              )}
            </section>
            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">Editor defaults</span>
              </div>
              <label className="editor-field">
                Default preview aspect
                <select value={defaultAspect} onChange={(e) => { setAspect(e.target.value); void saveAppSection('editor', { default_aspect: e.target.value }) }}>
                  <option value="9:16">9:16 (Vertical)</option>
                  <option value="16:9">16:9 (Landscape)</option>
                  <option value="1:1">1:1 (Square)</option>
                </select>
              </label>
              <p className="muted small" style={{ marginTop: 8 }}>
                Used as the starting preview frame when a project editor opens. The frame toggle stays display-only —
                the rendered file keeps its own aspect.
              </p>
            </section>
            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">Review before export</span>
              </div>
              <p className="muted small" style={{ margin: 0 }}>
                Always on. Rendering previews runs autonomously, but an artifact must be explicitly approved before it
                can be published — enforced by the approval API.
              </p>
            </section>
          </div>
        </div>
      )}

      {appSettings && tab === 'editor' && (
        <div className="ws-two settings-top">
          <section className="panel">
            <div className="panel-head"><span className="panel-title">Editor defaults</span></div>
            <div className="set-grid">
              <label className="editor-field">Default aspect
                <select value={appSettings.editor?.default_aspect || '9:16'} onChange={(e) => void saveAppSection('editor', { default_aspect: e.target.value })}>
                  <option value="9:16">9:16 Vertical</option><option value="16:9">16:9 Landscape</option><option value="1:1">1:1 Square</option>
                </select>
              </label>
              <label className="editor-field">Default FPS
                <select value={appSettings.editor?.default_fps || 30} onChange={(e) => void saveAppSection('editor', { default_fps: Number(e.target.value) })}>
                  {[24, 25, 30, 50, 60].map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </label>
              <label className="editor-field">Preview quality
                <select value={appSettings.editor?.preview_quality || 'proxy-auto'} onChange={(e) => void saveAppSection('editor', { preview_quality: e.target.value })}>
                  <option value="proxy-auto">Auto (original if compatible, proxy for heavy codecs)</option>
                  <option value="proxy-always">Always proxy when available</option>
                  <option value="original">Prefer original stream</option>
                </select>
              </label>
              <label className="check"><input type="checkbox" checked={appSettings.editor?.snapping !== false} onChange={(e) => void saveAppSection('editor', { snapping: e.target.checked })} /> Snapping enabled by default</label>
              <label className="editor-field">Timeline zoom (px/sec)
                <input type="number" min={6} max={200} value={appSettings.editor?.timeline_zoom ?? 32} onChange={(e) => void saveAppSection('editor', { timeline_zoom: Number(e.target.value) })} />
              </label>
              <label className="editor-field">Track height
                <select value={appSettings.editor?.track_height || 'normal'} onChange={(e) => void saveAppSection('editor', { track_height: e.target.value })}>
                  <option value="compact">Compact</option><option value="normal">Normal</option><option value="tall">Tall</option>
                </select>
              </label>
              <label className="editor-field">Title default size (px)
                <input type="number" min={12} max={240} value={appSettings.editor?.title_size_px ?? 72} onChange={(e) => void saveAppSection('editor', { title_size_px: Number(e.target.value) })} />
              </label>
              <label className="editor-field">Title default color
                <input type="color" value={appSettings.editor?.title_color || '#ffffff'} onChange={(e) => void saveAppSection('editor', { title_color: e.target.value })} />
              </label>
            </div>
          </section>
        </div>
      )}

      {appSettings && tab === 'storage' && (
        <div className="ws-two settings-top">
          <section className="panel">
            <div className="panel-head"><span className="panel-title">Storage &amp; Cache</span></div>
            <div className="health-list">
              <div className="health-row"><span>Cache root</span><span className="mono small">{cacheInfo?.root || appSettings.storage?.cache_dir}</span></div>
              <div className="health-row"><span>Total cache size</span><span>{cacheInfo ? `${fmtMB(cacheInfo.total_size_bytes)} ? ${cacheInfo.total_files} files` : '?'}</span></div>
              {(Object.entries(cacheInfo?.entries || {}) as [string, any][]).map(([name, e]) => (
                <div key={name} className="health-row"><span>{name}</span><span>{fmtMB(e.size_bytes)} ? {e.files} files</span></div>
              ))}
              <div className="health-row"><span>Disk free</span><span>{cacheInfo ? fmtMB(cacheInfo.disk_free_bytes) : '?'}</span></div>
            </div>
            <p className="muted small">Clearing cache only removes regenerable thumbnails, waveforms, proxies and analysis. Source media is never touched.</p>
            <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
              {['all', 'thumbs', 'waveforms', 'proxies', 'analysis'].map((scope) => (
                <button key={scope} type="button" className="secondary btn-xs" disabled={cacheBusy} onClick={() => void clearCache(scope)}>Clear {scope}</button>
              ))}
            </div>
          </section>
          <section className="panel">
            <div className="panel-head"><span className="panel-title">Proxy policy</span></div>
            <label className="editor-field">Heavy codec proxy generation
              <select value={appSettings.storage?.proxy_policy || 'auto'} onChange={(e) => void saveAppSection('storage', { proxy_policy: e.target.value })}>
                <option value="auto">Auto (HEVC / 10-bit only)</option>
                <option value="always">Always create proxy</option>
                <option value="never">Never create proxy</option>
              </select>
            </label>
            <label className="editor-field">Cache root folder
              <input
                key={cacheInfo?.root || appSettings.storage?.cache_dir || ''}
                defaultValue={appSettings.storage?.cache_dir || cacheInfo?.root || ''}
                onBlur={(e) => {
                  const value = e.target.value.trim()
                  if (!value) return
                  if (value === (appSettings.storage?.cache_dir || cacheInfo?.root)) return
                  void saveAppSection('storage', { cache_dir: value }).then(() => api.getCacheInfo().then(setCacheInfo).catch(() => {}))
                }}
                aria-label="Cache root folder"
              />
            </label>
            <p className="muted small">Changing cache root only affects newly generated thumbnails, waveforms, proxies and analysis; source media is never touched.</p>
          </section>
        </div>
      )}

      {appSettings && tab === 'performance' && (
        <div className="ws-two settings-top">
          <section className="panel">
            <div className="panel-head"><span className="panel-title">Performance</span></div>
            <div className="set-grid">
              <label className="editor-field">Proxy encoder
                <select value={appSettings.performance?.encoder || 'auto'} onChange={(e) => void saveAppSection('performance', { encoder: e.target.value })}>
                  <option value="auto">Auto (NVENC/CUVID when available, CPU fallback)</option>
                  <option value="nvenc">NVENC / CUVID</option>
                  <option value="cpu">CPU libx264</option>
                </select>
              </label>
              <label className="editor-field">Proxy preview height (px)
                <input type="number" min={240} max={1080} step={120} value={appSettings.performance?.proxy_height ?? 480} onChange={(e) => void saveAppSection('performance', { proxy_height: Number(e.target.value) })} />
              </label>
              <label className="editor-field">Max parallel jobs
                <input type="number" min={1} max={4} value={appSettings.performance?.max_parallel_jobs ?? 1} onChange={(e) => void saveAppSection('performance', { max_parallel_jobs: Number(e.target.value) })} />
              </label>
              <label className="editor-field">Max parallel proxy jobs
                <input type="number" min={1} max={4} value={appSettings.performance?.max_proxy_jobs ?? 1} onChange={(e) => void saveAppSection('performance', { max_proxy_jobs: Number(e.target.value) })} />
              </label>
            </div>
            <p className="muted small">Encoder preference, proxy height and proxy concurrency are applied to media_cache proxy generation. Max parallel jobs controls the render worker pool after backend restart (1-4); one active job per project remains enforced.</p>
          </section>
        </div>
      )}

      {appSettings && tab === 'camera' && (
        <div className="ws-two settings-top">
          <section className="panel">
            <div className="panel-head"><span className="panel-title">Camera &amp; Media</span></div>
            <div className="set-grid">
              <label className="editor-field">Insta360 X2 / raw .insv handling
                <select value={appSettings.camera?.insv_policy || 'reframe-in-insta360-studio'} onChange={(e) => void saveAppSection('camera', { insv_policy: e.target.value })}>
                  <option value="reframe-in-insta360-studio">Require reframe to flat MP4 in Insta360 Studio (current)</option>
                </select>
              </label>
              <label className="editor-field">Preferred audio stream
                <select value={appSettings.camera?.audio_stream || 'first'} onChange={(e) => void saveAppSection('camera', { audio_stream: e.target.value })}>
                  <option value="first">First audio stream</option>
                </select>
              </label>
              <label className="editor-field">Relink behavior
                <select value={appSettings.camera?.relink_mode || 'manual-validate'} onChange={(e) => void saveAppSection('camera', { relink_mode: e.target.value })}>
                  <option value="manual-validate">Manual relink with metadata validation (current)</option>
                </select>
              </label>
            </div>
            <p className="muted small">Supported import codecs/extensions follow VIDEO_EXTS (.mp4 .mov .m4v .mkv .webm). Adjacent paired .insv files are detected as metadata (shown in probe/analysis warnings); raw .insv is rejected with explicit Insta360 Studio reframe guidance. Full in-app 360 reframing/SDK is not claimed. Ace Pro profile/bitrate/rotation/audio-stream metadata is probed and shown in analysis.</p>
          </section>
        </div>
      )}

      {tab === 'providers' && (
        <>
          <div className="ws-two settings-top">
            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">AI providers</span>
              </div>
              <p className="muted small" style={{ marginTop: 0 }}>
                Connection state comes from real provider health checks
              </p>
              <div className="prov-list">
                {providers.map((p) => {
                  const on = p.enabled && p.api_key_set
                  const state = on ? 'Active' : p.api_key_set ? 'Key stored · disabled' : 'Not configured'
                  return (
                    <a key={p.id} href={`#prov-${p.id}`} className="prov-row" title="Jump to configuration">
                      <span className={`dot ${on ? 'dot-ok' : ''}`} />
                      <span className="prov-row-main">
                        <span className="prov-row-name">{p.display}</span>
                        <span className="prov-row-sub muted small">
                          {p.protocol === 'anthropic' ? 'Anthropic Messages protocol' : 'OpenAI-compatible'}
                        </span>
                      </span>
                      <span className={`prov-row-state ${on ? 'st-ok' : 'st-muted'}`}>{state}</span>
                    </a>
                  )
                })}
                <div className="prov-row">
                  <span className={`dot ${health?.n8n_webhook_configured ? 'dot-ok' : ''}`} />
                  <span className="prov-row-main">
                    <span className="prov-row-name">n8n publishing</span>
                    <span className="prov-row-sub muted small">Opt-in workflow integration</span>
                  </span>
                  <span className={`prov-row-state ${health?.n8n_webhook_configured ? 'st-warn' : 'st-muted'}`}>
                    {health?.n8n_webhook_configured ? 'Stub workflow enabled' : 'Not configured'}
                  </span>
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">Secret storage</span>
              </div>
              <p className="muted small" style={{ marginTop: 0 }}>
                Keys live only in the OS credential store (<span className="mono">{secretBackend || '…'}</span>). They
                are never sent to the browser, never logged, and never written to disk by this app.
              </p>
              <p className="muted small" style={{ marginBottom: 0 }}>
                The Director chat in each project editor uses the first active provider, or the one you pick in the
                chat panel&apos;s Provider selector.
              </p>
            </section>
          </div>

          <div className="section-head">
            <h2>Provider configuration</h2>
            <p className="page-sub muted">Edit endpoints, models, and keys per provider.</p>
          </div>

          {providers.map((p) => {
            const d = drafts[p.id]
            const r = results[p.id]
            const reachable = r && 'ok' in r ? (r.ok ? 'reachable' : 'unreachable') : 'untested'
            return (
              <section key={p.id} id={`prov-${p.id}`} className="panel provider-card">
                <div className="provider-head">
                  <div className="provider-head-main">
                    <span className="provider-name">{p.display}</span>
                    <span className="muted mono small">{p.protocol}</span>
                  </div>
                  <div className="provider-chips">
                    <span className={`chip ${p.enabled ? 'chip-green' : ''}`}>{p.enabled ? 'Enabled' : 'Disabled'}</span>
                    <span className={`chip ${p.api_key_set ? 'chip-green' : ''}`}>
                      {p.api_key_set ? 'Key stored' : 'No key'}
                    </span>
                    <span className={`chip ${p === activeProvider ? 'chip-purple' : ''}`}>
                      {p === activeProvider ? 'Active' : 'Inactive'}
                    </span>
                    <span className="chip" title="Whether this provider/model supports image input for footage vision">
                      {p.supports_vision === false ? 'No vision' : 'Vision capable'}
                    </span>
                    <span
                      className={`chip ${
                        reachable === 'reachable' ? 'chip-green' : reachable === 'unreachable' ? 'chip-red' : ''
                      }`}
                      title="Result of the last Test in this page session"
                    >
                      {reachable === 'reachable' ? 'Reachable' : reachable === 'unreachable' ? 'Unreachable' : 'Untested'}
                    </span>
                  </div>
                </div>

                {d && (
                  <div className="provider-form">
                    <label>
                      base URL
                      <input value={d.base_url} onChange={(e) => setDraft(p.id, { base_url: e.target.value })} />
                    </label>
                    <label>
                      model
                      <input value={d.model} onChange={(e) => setDraft(p.id, { model: e.target.value })} />
                    </label>
                    <label>
                      timeout (seconds)
                      <input type="number" min={5} max={300} value={d.timeout_s} onChange={(e) => setDraft(p.id, { timeout_s: Number(e.target.value) })} />
                    </label>
                    <label>
                      max retries
                      <input type="number" min={0} max={5} value={d.max_retries} onChange={(e) => setDraft(p.id, { max_retries: Number(e.target.value) })} />
                    </label>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={d.supports_vision}
                        onChange={(e) => setDraft(p.id, { supports_vision: e.target.checked })}
                      />
                      supports vision (image input)
                    </label>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={d.enabled}
                        onChange={(e) => setDraft(p.id, { enabled: e.target.checked })}
                      />
                      enabled
                    </label>
                    <label>
                      API key {p.api_key_set && <span className="muted">(a key is stored — type to replace)</span>}
                      <input
                        type="password"
                        placeholder={p.api_key_set ? '••••••••••••' : 'paste key…'}
                        value={d.api_key}
                        onChange={(e) => setDraft(p.id, { api_key: e.target.value })}
                      />
                    </label>
                    <div className="row">
                      <button className="btn-primary" disabled={busy === p.id} onClick={() => save(p)}>
                        Save
                      </button>
                      <button className="secondary" disabled={busy === p.id} onClick={() => test(p, true)}>
                        Test with typed key
                      </button>
                      {p.api_key_set && (
                        <>
                          <button className="secondary" disabled={busy === p.id} onClick={() => test(p, false)}>
                            Test stored key
                          </button>
                          <button className="secondary" disabled={busy === p.id} onClick={() => removeKey(p)}>
                            Remove key
                          </button>
                        </>
                      )}
                      <a className="muted" href={p.key_url} target="_blank" rel="noreferrer">
                        get a key ↗
                      </a>
                    </div>
                  </div>
                )}

                <ul className="muted small notes">
                  {p.notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>

                {r && !('ok' in r) ? (
                  <p className="error" role="alert">{r.error}</p>
                ) : r ? (
                  r.ok ? (
                    <p className="notice" role="status" aria-live="polite">
                      Reachable: {r.protocol} · {r.latency_ms} ms · model {r.model}
                      {r.reply_preview ? ` · replied “${r.reply_preview}”` : ''}
                    </p>
                  ) : (
                    <p className="error" role="alert">
                      Failed ({r.error?.code}){r.http_status ? ` HTTP ${r.http_status}` : ''}: {r.error?.message}
                    </p>
                  )
                ) : null}
              </section>
            )
          })}

          <p className="muted small" style={{ marginTop: 12 }}>
            Note: a GLM <b>Coding Plan</b> key (the kind used by OpenCode / Claude Code) is only accepted on Z.ai&apos;s
            coding endpoint. Use a Standard API key for the general endpoint, or point the base URL at the coding
            endpoint explicitly.
          </p>
        </>
      )}

      {tab === 'health' && <HealthPage embedded />}

      {tab === 'advanced' && (
        <>
          <div className="section-head" style={{ marginTop: 0 }}>
            <h2>Advanced</h2>
            <p className="page-sub muted">
              Technical pages consolidated from the old navigation — nothing was removed, these remain fully available.
            </p>
          </div>
          <div className="adv-grid">
            {ADVANCED_LINKS.map((l) => (
              <Link key={l.to} to={l.to} className="adv-link panel">
                <div className="adv-link-head">
                  <span className="adv-link-name">{l.label}</span>
                  {l.planned && <span className="chip">Planned</span>}
                </div>
                <span className="muted small">{l.desc}</span>
              </Link>
            ))}
          </div>
          <section className="panel" style={{ marginTop: 10 }}>
            <div className="panel-head"><span className="panel-title">API diagnostics &amp; migrations</span></div>
            <p className="muted small">Download a JSON snapshot with health, GPU encoder checks, provider state, cache usage, recent job errors, migration version and feature flags.</p>
            <div className="row" style={{ gap: 8 }}>
              <a className="secondary btn-xs" href="/api/health/diagnostics" target="_blank" rel="noreferrer">Open diagnostics JSON</a>
              <a className="secondary btn-xs" href="/api/settings/app" target="_blank" rel="noreferrer">Open app settings JSON</a>
            </div>
            {appSettings && (
              <div style={{ marginTop: 12 }}>
                <div className="set-grid">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={appSettings.advanced?.debug_mode === true}
                      onChange={(e) => void saveAppSection('advanced', { debug_mode: e.target.checked })}
                    /> Debug mode (show raw job/AI diagnostics)
                  </label>
                  {['export', 'linked_media', 'sse_progress', 'settings_cache', 'music_link', 'new_aspects'].map((flag) => (
                    <label key={flag} className="check">
                      <input
                        type="checkbox"
                        checked={appSettings.advanced?.feature_flags?.[flag] !== false}
                        onChange={(e) => void saveAppSection('advanced', { feature_flags: { ...(appSettings.advanced?.feature_flags || {}), [flag]: e.target.checked } })}
                      /> Feature flag: {flag}
                    </label>
                  ))}
                </div>
                <p className="muted small">Feature flags and debug mode are persisted in app settings and exposed in the diagnostics JSON.</p>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
