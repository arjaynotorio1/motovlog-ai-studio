import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api } from '../api'

const STORAGE_KEY = 'studio.sidebar.collapsed'

interface HealthSnapshot {
  status: string
  active_jobs: number
  n8n_webhook_configured: boolean
}

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const p = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    width: size,
    height: size,
    viewBox: '0 0 20 20',
    'aria-hidden': true as const,
  }
  switch (name) {
    case 'overview':
      return (
        <svg {...p}>
          <rect x="2" y="2.5" width="7.5" height="7.5" rx="1.5" />
          <rect x="10.5" y="2.5" width="7.5" height="4.5" rx="1.5" />
          <rect x="10.5" y="8" width="7.5" height="9.5" rx="1.5" />
          <rect x="2" y="11" width="7.5" height="6.5" rx="1.5" />
        </svg>
      )
    case 'projects':
      return (
        <svg {...p}>
          <rect x="2.5" y="3" width="6.5" height="7" rx="1.4" />
          <rect x="11" y="3" width="6.5" height="4.5" rx="1.4" />
          <rect x="11" y="9.5" width="6.5" height="7.5" rx="1.4" />
          <rect x="2.5" y="12" width="6.5" height="5" rx="1.4" />
        </svg>
      )
    case 'health':
      return (
        <svg {...p}>
          <path d="M10 2v3M10 15v3M2 10h3M15 10h3" />
          <path d="M5 7l2 2 3-4 2 3 3-3" strokeLinejoin="round" strokeLinecap="round" />
          <path d="M5 13h3l2-3 2 3h3" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      )
    case 'providers':
      return (
        <svg {...p}>
          <circle cx="10" cy="10" r="2.4" />
          <path d="M10 1.8v2.2M10 16v2.2M1.8 10H4M16 10h2.2M4.5 4.5l1.5 1.5M14 14l1.5 1.5M15.5 4.5L14 6M6 14l-1.5 1.5" />
        </svg>
      )
    case 'settings':
      return (
        <svg {...p}>
          <circle cx="10" cy="10" r="2.6" />
          <path d="M10 1.8v2.4M10 15.8v2.4M1.8 10h2.4M15.8 10h2.4M4.2 4.2l1.7 1.7M14.1 14.1l1.7 1.7M15.8 4.2l-1.7 1.7M5.9 14.1l-1.7 1.7" />
        </svg>
      )
    case 'external':
      return (
        <svg {...p} width={15} height={15}>
          <path d="M8 4H4v12h12v-4" />
          <path d="M11 4h5v5M16 4l-7 7" />
        </svg>
      )
    case 'chevron':
      return (
        <svg {...p} strokeWidth={1.8}>
          <path d="M12 4l-6 6 6 6" />
        </svg>
      )
    default:
      return null
  }
}

export function Chevron({ collapsed }: { collapsed: boolean }) {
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
  if (pathname.startsWith('/health')) return 'System Health'
  if (pathname.startsWith('/overview')) return 'Dashboard'
  return 'Projects'
}

function BrandMark() {
  return (
    <svg viewBox="0 0 32 32" width="28" height="28" fill="currentColor" aria-hidden="true">
      <path d="M12.4 6h7.4l-3.1 8.1h5.1L10.2 27l2.8-8.4H7.6L12.4 6Z" />
    </svg>
  )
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

  const navItem = (to: string, icon: string, label: string) => {
    const active =
      to === '/'
        ? location.pathname === '/' || location.pathname.startsWith('/projects/')
        : location.pathname.startsWith(to)
    return (
      <Link
        to={to}
        className={`sidebar-item ${active ? 'active' : ''}`}
        title={label}
        aria-current={active ? 'page' : undefined}
      >
        <Icon name={icon} />
        <span className="sidebar-label">{label}</span>
      </Link>
    )
  }

  return (
    <div className={`shell ${collapsed ? 'shell-collapsed' : ''}`}>
      <aside className="sidebar" aria-label="Main navigation">
        <Link to="/overview" className="sidebar-brand" title="AI-VID Production Suite">
          <span className="sidebar-brand-mark" aria-hidden="true"><BrandMark /></span>
          <span className="sidebar-label sidebar-brand-text">
            <span className="sidebar-brand-name">AI-VID</span>
            <span className="sidebar-brand-sub">PRODUCTION SUITE</span>
          </span>
        </Link>

        <nav className="sidebar-nav" role="navigation">
          <div className="sidebar-group-label">
            <span className="sidebar-label">Main</span>
          </div>
          {navItem('/overview', 'overview', 'Dashboard')}
          {navItem('/', 'projects', 'Projects')}
          <div className="sidebar-group-label">
            <span className="sidebar-label">System</span>
          </div>
          {navItem('/health', 'health', 'System Health')}
          {navItem('/settings', 'settings', 'Settings')}
        </nav>

        <div className="sidebar-footer">
          <a href="http://127.0.0.1:5678" target="_blank" rel="noreferrer" className="sidebar-item" title="Open n8n editor">
            <Icon name="external" />
            <span className="sidebar-label">n8n editor</span>
          </a>
          <button
            className="sidebar-item sidebar-toggle"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <Chevron collapsed={collapsed} />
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
                  <span className="badge badge-succeeded" title="Publishing enabled for this session">publishing on</span>
                ) : (
                  <span className="badge" title="Publishing disabled">publishing off</span>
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
