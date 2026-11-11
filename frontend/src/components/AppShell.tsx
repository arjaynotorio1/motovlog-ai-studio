import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api } from '../api'

const STORAGE_KEY = 'studio.sidebar.collapsed'

interface HealthSnapshot {
  status: string
  active_jobs: number
  n8n_webhook_configured: boolean
  db_ok: boolean
}

function IconProjects() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="2.5" y="3" width="6.5" height="7" rx="1.4" />
      <rect x="11" y="3" width="6.5" height="4.5" rx="1.4" />
      <rect x="11" y="9.5" width="6.5" height="7.5" rx="1.4" />
      <rect x="2.5" y="12" width="6.5" height="5" rx="1.4" />
    </svg>
  )
}

function IconSettings() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="10" cy="10" r="2.6" />
      <path d="M10 1.8v2.4M10 15.8v2.4M1.8 10h2.4M15.8 10h2.4M4.2 4.2l1.7 1.7M14.1 14.1l1.7 1.7M15.8 4.2l-1.7 1.7M5.9 14.1l-1.7 1.7" />
    </svg>
  )
}

function IconExternal() {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M8 4H4v12h12v-4" />
      <path d="M11 4h5v5M16 4l-7 7" />
    </svg>
  )
}

function IconChevron({ collapsed }: { collapsed: boolean }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      style={{ transform: collapsed ? 'rotate(180deg)' : 'none', transition: 'transform 0.18s ease' }}
      aria-hidden="true"
    >
      <path d="M12 4l-6 6 6 6" />
    </svg>
  )
}

function sectionTitle(pathname: string): string {
  if (pathname.startsWith('/projects/')) return 'Project'
  if (pathname.startsWith('/settings')) return 'Settings'
  return 'Projects'
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  const [health, setHealth] = useState<HealthSnapshot | null>(null)
  const location = useLocation()

  useEffect(() => {
    let cancelled = false
    const poll = async () => {
      try {
        const h = (await api.health()) as unknown as HealthSnapshot
        if (!cancelled) setHealth(h)
      } catch {
        if (!cancelled) setHealth(null)
      }
    }
    poll()
    const timer = setInterval(poll, 10000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0')
      } catch {}
      return next
    })
  }

  const healthy = health?.status === 'ok'

  return (
    <div className={`shell ${collapsed ? 'shell-collapsed' : ''}`}>
      <aside className="sidebar" aria-label="Main navigation">
        <Link to="/" className="sidebar-brand" title="Motovlog AI Studio">
          <span className="sidebar-brand-mark" aria-hidden="true">M</span>
          <span className="sidebar-label sidebar-brand-name">Motovlog AI Studio</span>
        </Link>

        <nav className="sidebar-nav">
          <Link to="/" className={`sidebar-item ${location.pathname === '/' ? 'active' : ''}`} title="Projects">
            <IconProjects />
            <span className="sidebar-label">Projects</span>
          </Link>
          <Link
            to="/settings"
            className={`sidebar-item ${location.pathname.startsWith('/settings') ? 'active' : ''}`}
            title="Settings"
          >
            <IconSettings />
            <span className="sidebar-label">Settings</span>
          </Link>
        </nav>

        <div className="sidebar-footer">
          <a
            href="http://127.0.0.1:5678"
            target="_blank"
            rel="noreferrer"
            className="sidebar-item"
            title="Open n8n editor"
          >
            <IconExternal />
            <span className="sidebar-label">n8n editor</span>
          </a>
          <button className="sidebar-item sidebar-toggle" onClick={toggleCollapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
            <IconChevron collapsed={collapsed} />
            <span className="sidebar-label">Collapse</span>
          </button>
        </div>
      </aside>

      <div className="shell-main">
        <header className="toolbar" role="banner">
          <span className="toolbar-title">{sectionTitle(location.pathname)}</span>
          <div className="toolbar-status">
            {health === null ? (
              <span className="badge" title="Backend unreachable">offline</span>
            ) : (
              <>
                <span className={`dot ${healthy ? 'dot-ok' : 'dot-bad'}`} title={`Platform ${health.status}`} />
                {healthy ? <span className="toolbar-status-text">healthy</span> : <span className="toolbar-status-text">degraded</span>}
                {health.active_jobs > 0 && (
                  <span className="badge badge-running" title="Render jobs queued or running">
                    {health.active_jobs} {health.active_jobs === 1 ? 'job' : 'jobs'}
                  </span>
                )}
                {health.n8n_webhook_configured ? (
                  <span className="badge badge-succeeded" title="Publishing is enabled for this session">publishing on</span>
                ) : (
                  <span className="badge" title="Publishing disabled (start with -EnablePublishing)">publishing off</span>
                )}
              </>
            )}
          </div>
        </header>
        <main className="shell-content">{children}</main>
      </div>
    </div>
  )
}
