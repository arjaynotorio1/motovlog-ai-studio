import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../api'

interface RailItem {
  to: string
  label: string
  icon: string
}

const RAIL_ITEMS: RailItem[] = [
  { to: '/overview', label: 'Home', icon: 'home' },
  { to: '/', label: 'Projects', icon: 'folder' },
  { to: '/footage', label: 'Media', icon: 'media' },
  { to: '/approvals', label: 'Review & Export', icon: 'review' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
]

function RailIcon({ name }: { name: string }) {
  const p = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    width: 20,
    height: 20,
    viewBox: '0 0 20 20',
    'aria-hidden': true as const,
  }
  switch (name) {
    case 'home':
      return (
        <svg {...p}>
          <path d="M3 8.6L10 3l7 5.6V16a1 1 0 0 1-1 1h-4v-4.6H8V17H4a1 1 0 0 1-1-1V8.6Z" strokeLinejoin="round" />
        </svg>
      )
    case 'folder':
      return (
        <svg {...p}>
          <path d="M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h4l1.6 2h6.4a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 14.5v-9Z" strokeLinejoin="round" />
        </svg>
      )
    case 'media':
      return (
        <svg {...p}>
          <rect x="2.5" y="4" width="15" height="12" rx="2" />
          <path d="M8.4 7.2l4.4 2.8-4.4 2.8V7.2Z" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'review':
      return (
        <svg {...p}>
          <circle cx="10" cy="10" r="7.4" />
          <path d="M6.6 10.2l2.2 2.3 4.6-4.7" strokeLinecap="round" strokeLinejoin="round" />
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
        <svg {...p} width={17} height={17}>
          <path d="M8 4H4v12h12v-4" />
          <path d="M11 4h5v5M16 4l-7 7" />
        </svg>
      )
    default:
      return null
  }
}

function BrandMark() {
  return (
    <svg viewBox="0 0 32 32" width="26" height="26" fill="currentColor" aria-hidden="true">
      <path d="M12.4 6h7.4l-3.1 8.1h5.1L10.2 27l2.8-8.4H7.6L12.4 6Z" />
    </svg>
  )
}

function isActive(pathname: string, to: string): boolean {
  if (to === '/') return pathname === '/' || pathname.startsWith('/projects/')
  if (to === '/settings') {
    return (
      pathname.startsWith('/settings') ||
      pathname.startsWith('/health') ||
      pathname.startsWith('/renders') ||
      pathname.startsWith('/agent-') ||
      pathname.startsWith('/publishing') ||
      pathname.startsWith('/timelines') ||
      pathname.startsWith('/assets')
    )
  }
  return pathname.startsWith(to)
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  const inEditor = location.pathname.startsWith('/projects/')
  const [booted, setBooted] = useState(false)

  useEffect(() => {
    let alive = true
    api.getAppSettings().then((s: any) => {
      if (!alive) return
      const theme = String(s?.general?.theme || 'Dark cinematic')
      const accent = String(s?.general?.accent || 'Purple')
      document.documentElement.dataset.theme = theme.toLowerCase().replace(/\s+/g, '-')
      document.documentElement.dataset.accent = accent.toLowerCase()
      if (!window.sessionStorage.getItem('studio.booted')) {
        window.sessionStorage.setItem('studio.booted', '1')
        const startup = s?.general?.startup_behavior || 'home'
        if (location.pathname === '/') {
          if (startup === 'projects') navigate('/', { replace: true })
          else if (startup === 'last') {
            const last = window.localStorage.getItem('studio.lastProject')
            if (last) navigate(`/projects/${last}`, { replace: true })
            else navigate('/overview', { replace: true })
          } else navigate('/overview', { replace: true })
        }
      }
    }).catch(() => {}).finally(() => { if (alive) setBooted(true) })
    return () => { alive = false }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (inEditor && location.pathname.startsWith('/projects/')) {
      const pid = location.pathname.split('/')[2]
      if (pid) window.localStorage.setItem('studio.lastProject', pid)
    }
  }, [inEditor, location.pathname])

  return (
    <div className={`shell ${booted ? 'shell-ready' : ''}`}>
      <aside className="rail" aria-label="Main navigation">
        <Link to="/overview" className="rail-brand" title="AI-VID Production Suite" aria-label="AI-VID Production Suite — Home">
          <BrandMark />
        </Link>
        <nav className="rail-nav" role="navigation">
          {RAIL_ITEMS.map((item) => {
            const active = isActive(location.pathname, item.to)
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`rail-item ${active ? 'active' : ''}`}
                title={item.label}
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
              >
                <RailIcon name={item.icon} />
              </Link>
            )
          })}
        </nav>
        <div className="rail-foot">
          <a
            href="http://127.0.0.1:5678"
            target="_blank"
            rel="noreferrer"
            className="rail-item"
            title="Open n8n editor"
            aria-label="Open n8n editor"
          >
            <RailIcon name="external" />
          </a>
        </div>
      </aside>

      <div className="shell-main">
        <main className={inEditor ? 'shell-content shell-content-editor' : 'shell-content'}>{children}</main>
      </div>
    </div>
  )
}
