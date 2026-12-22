import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api } from '../api'
import type { Provider } from '../api'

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
    case 'footage':
      return (
        <svg {...p}>
          <rect x="2" y="3.5" width="16" height="13" rx="2" />
          <path d="M2 7.5h16M7 3.5L5.5 7.5M12 3.5l-1.5 4M16.5 3.5l-1.5 4" />
        </svg>
      )
    case 'timeline':
      return (
        <svg {...p}>
          <path d="M2 5h16M2 10h16M2 15h16" />
          <rect x="4" y="3.5" width="4" height="3" rx="0.8" fill="currentColor" stroke="none" />
          <rect x="10" y="8.5" width="5" height="3" rx="0.8" fill="currentColor" stroke="none" />
          <rect x="6" y="13.5" width="4" height="3" rx="0.8" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'renders':
      return (
        <svg {...p}>
          <rect x="2.5" y="4" width="15" height="10" rx="2" />
          <path d="M7 17h6M10 14v3" />
          <path d="M8.5 7.2l4 1.8-4 1.8z" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'approvals':
      return (
        <svg {...p}>
          <path d="M10 2.2l6.5 2.4v4.6c0 3.8-2.6 6.8-6.5 8.6-3.9-1.8-6.5-4.8-6.5-8.6V4.6L10 2.2Z" />
          <path d="M7 9.8l2.1 2.2L13.2 7.8" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      )
    case 'activity':
      return (
        <svg {...p}>
          <path d="M2 11h3l2-5 3 9 2.5-6 1.5 2H18" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      )
    case 'logs':
      return (
        <svg {...p}>
          <rect x="3.5" y="2.5" width="13" height="15" rx="2" />
          <path d="M6.5 6.5h7M6.5 10h7M6.5 13.5h4.5" strokeLinecap="round" />
        </svg>
      )
    case 'assets':
      return (
        <svg {...p}>
          <path d="M10 2.5l7 3.7-7 3.7-7-3.7 7-3.7Z" strokeLinejoin="round" />
          <path d="M3 10l7 3.7 7-3.7M3 13.6L10 17.3l7-3.7" strokeLinejoin="round" />
        </svg>
      )
    case 'publishing':
      return (
        <svg {...p}>
          <path d="M10 14V3.5M6.2 7L10 3.2 13.8 7" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M3 13.5v2A1.5 1.5 0 0 0 4.5 17h11a1.5 1.5 0 0 0 1.5-1.5v-2" strokeLinecap="round" />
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
  if (pathname.startsWith('/footage')) return 'Footage Library'
  if (pathname.startsWith('/timelines')) return 'Timelines'
  if (pathname.startsWith('/renders')) return 'Production Jobs'
  if (pathname.startsWith('/approvals')) return 'Approvals'
  if (pathname.startsWith('/agent-activity')) return 'Agent Activity'
  if (pathname.startsWith('/agent-logs')) return 'Agent Logs'
  if (pathname.startsWith('/assets')) return 'Assets / Templates'
  if (pathname.startsWith('/publishing')) return 'Publishing'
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

interface NavItem {
  to: string
  icon: string
  label: string
}

const NAV_GROUPS: { group: string; items: NavItem[] }[] = [
  {
    group: 'Main',
    items: [
      { to: '/overview', icon: 'overview', label: 'Dashboard' },
      { to: '/', icon: 'projects', label: 'Projects' },
      { to: '/footage', icon: 'footage', label: 'Footage Library' },
      { to: '/timelines', icon: 'timeline', label: 'Timelines' },
      { to: '/renders', icon: 'renders', label: 'Renders' },
      { to: '/approvals', icon: 'approvals', label: 'Approvals' },
    ],
  },
  {
    group: 'Agents',
    items: [
      { to: '/agent-activity', icon: 'activity', label: 'Agent Activity' },
      { to: '/agent-logs', icon: 'logs', label: 'Agent Logs' },
    ],
  },
  {
    group: 'Manage',
    items: [
      { to: '/assets', icon: 'assets', label: 'Assets / Templates' },
      { to: '/publishing', icon: 'publishing', label: 'Publishing' },
      { to: '/settings', icon: 'settings', label: 'Settings' },
    ],
  },
  {
    group: 'System',
    items: [{ to: '/health', icon: 'health', label: 'System Health' }],
  },
]

export default function AppShell({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  const [health, setHealth] = useState<HealthSnapshot | null>(null)
  const [activeProvider, setActiveProvider] = useState<Provider | null | undefined>(undefined)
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
      try {
        const b = await api.listProviders()
        if (!cancelled) {
          setActiveProvider(b.providers.find((p) => p.enabled && p.api_key_set) ?? null)
        }
      } catch {
        if (!cancelled) setActiveProvider(null)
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
      } catch {
        /* storage unavailable */
      }
      return next
    })
  }

  const healthy = health?.status === 'ok'
  const isActive = (to: string) =>
    to === '/' ? location.pathname === '/' || location.pathname.startsWith('/projects/') : location.pathname.startsWith(to)

  const navItem = (item: NavItem) => {
    const active = isActive(item.to)
    return (
      <Link
        key={item.to}
        to={item.to}
        className={`sidebar-item ${active ? 'active' : ''}`}
        title={item.label}
        aria-current={active ? 'page' : undefined}
      >
        <Icon name={item.icon} />
        <span className="sidebar-label">{item.label}</span>
      </Link>
    )
  }

  return (
    <div className={`shell ${collapsed ? 'shell-collapsed' : ''}`}>
      <aside className="sidebar" aria-label="Main navigation">
        <Link to="/overview" className="sidebar-brand" title="AI-VID Production Suite">
          <span className="sidebar-brand-mark" aria-hidden="true">
            <BrandMark />
          </span>
          <span className="sidebar-label sidebar-brand-text">
            <span className="sidebar-brand-name">AI-VID</span>
            <span className="sidebar-brand-sub">PRODUCTION SUITE</span>
          </span>
        </Link>

        <nav className="sidebar-nav" role="navigation">
          {NAV_GROUPS.map((g) => (
            <div key={g.group}>
              <div className="sidebar-group-label">
                <span className="sidebar-label">{g.group}</span>
              </div>
              {g.items.map(navItem)}
            </div>
          ))}
        </nav>

        <div className="sidebar-status" aria-label="System status">
          <div className="sidebar-status-head">
            <span className="sidebar-label">System status</span>
            <span className={`dot ${healthy ? 'dot-ok' : 'dot-bad'}`} />
            <span className="sidebar-label sidebar-status-state">{health ? (healthy ? 'Online' : 'Degraded') : 'Offline'}</span>
          </div>
          <div className="sidebar-status-row">
            <span className="sidebar-label">Active jobs</span>
            <span className="sidebar-label mono">{health ? health.active_jobs : '—'}</span>
          </div>
          <div className="sidebar-status-row">
            <span className="sidebar-label">Publishing</span>
            <span className="sidebar-label">{health ? (health.n8n_webhook_configured ? 'on' : 'off') : '—'}</span>
          </div>
          <div className="sidebar-status-row">
            <span className="sidebar-label">Telemetry</span>
            <span className="sidebar-label muted">unavailable</span>
          </div>
        </div>

        <div className="sidebar-footer">
          <a
            href="http://127.0.0.1:5678"
            target="_blank"
            rel="noreferrer"
            className="sidebar-item"
            title="Open n8n editor"
          >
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
            {activeProvider !== undefined && (
              <>
                <span className="toolbar-pill" title="Provider used by the Director chat">
                  <span className={`dot ${activeProvider ? 'dot-ok' : ''}`} />
                  {activeProvider ? `AI Provider: ${activeProvider.display}` : 'AI Provider: not configured'}
                </span>
                {activeProvider && <span className="toolbar-pill">Model: {activeProvider.model}</span>}
              </>
            )}
            {health === null ? (
              <span className="badge" title="Backend unreachable">
                offline
              </span>
            ) : (
              <>
                <span className={`dot ${healthy ? 'dot-ok' : 'dot-bad'}`} title={`Platform ${health.status}`} />
                {healthy ? (
                  <span className="toolbar-status-text">healthy</span>
                ) : (
                  <span className="toolbar-status-text">degraded</span>
                )}
                {health.active_jobs > 0 && (
                  <span className="badge badge-running" title="Render jobs queued or running">
                    {health.active_jobs} {health.active_jobs === 1 ? 'job' : 'jobs'}
                  </span>
                )}
                {health.n8n_webhook_configured ? (
                  <span className="badge badge-succeeded" title="Publishing enabled for this session">
                    publishing on
                  </span>
                ) : (
                  <span className="badge" title="Publishing disabled">
                    publishing off
                  </span>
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
