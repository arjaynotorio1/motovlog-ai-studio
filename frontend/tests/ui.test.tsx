import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const apiMock = vi.hoisted(() => ({
  getAppSettings: vi.fn(),
  listProjects: vi.fn(),
  createProject: vi.fn(),
  deleteProject: vi.fn(),
  archiveProject: vi.fn(),
  restoreProject: vi.fn(),
  duplicateProject: vi.fn(),
  updateProject: vi.fn(),
  mediaLibrary: vi.fn(),
  scanMediaAvailability: vi.fn(),
  revealMedia: vi.fn(),
  validateRelink: vi.fn(),
  relinkMedia: vi.fn(),
  deleteMedia: vi.fn(),
  importMedia: vi.fn(),
  mediaThumbUrl: (pid: string, aid: string) => `/api/projects/${pid}/media/${aid}/thumb`,
}))

vi.mock('../src/api', () => ({ api: apiMock }))

import AppShell from '../src/components/AppShell'
import ProjectsPage from '../src/pages/ProjectsPage'
import FootageLibraryPage from '../src/pages/FootageLibraryPage'

function strNow() {
  return new Date().toISOString()
}

beforeEach(() => {
  vi.clearAllMocks()
  window.sessionStorage.clear()
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-accent')
})

afterEach(() => cleanup())

describe('AppShell startup and theme preferences', () => {
  it('applies saved theme/accent and opens Home by default', async () => {
    apiMock.getAppSettings.mockResolvedValue({
      general: { theme: 'Midnight blue', accent: 'Teal', startup_behavior: 'home' },
    })
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<AppShell><div>root</div></AppShell>} />
          <Route path="/overview" element={<div>overview-page</div>} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => expect(screen.getByText('overview-page')).toBeTruthy())
    expect(document.documentElement.dataset.theme).toBe('midnight-blue')
    expect(document.documentElement.dataset.accent).toBe('teal')
  })
})

describe('ProjectsPage new project modal', () => {
  it('uses editor defaults and submits a custom aspect ratio', async () => {
    apiMock.listProjects.mockResolvedValue({ projects: [] })
    apiMock.getAppSettings.mockResolvedValue({
      editor: { default_aspect: '1:1', default_fps: 60 },
      general: { confirm_destructive: true, default_projects_root: 'E:/Reels' },
    })
    apiMock.createProject.mockResolvedValue({
      id: 'p1', name: 'Test', slug: 'test', status: 'ready', platform: 'instagram_reels',
      duration_s: 45, root_path: 'E:/Reels/test', created_at: strNow(), updated_at: strNow(),
    })
    render(
      <MemoryRouter initialEntries={['/?new=1']}>
        <ProjectsPage />
      </MemoryRouter>,
    )
    const dialog = await screen.findByRole('dialog', { name: 'New project' })
    expect(dialog).toBeTruthy()
    const aspectSelect = screen.getByLabelText('Aspect ratio') as HTMLSelectElement
    await waitFor(() => expect(aspectSelect.value).toBe('1:1'))
    fireEvent.change(aspectSelect, { target: { value: 'custom' } })
    const customInput = screen.getByLabelText('Custom aspect ratio') as HTMLInputElement
    fireEvent.change(customInput, { target: { value: '4:5' } })
    const nameInput = screen.getByLabelText('Project name') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: 'Custom Aspect Ride' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(apiMock.createProject).toHaveBeenCalled())
    const payload = apiMock.createProject.mock.calls[0][0]
    expect(payload.name).toBe('Custom Aspect Ride')
    expect(payload.aspect).toBe('4:5')
    expect(payload.fps).toBe(60)
  })
})

describe('FootageLibraryPage paginated library and filters', () => {
  it('requests pages, applies resolution/source filters and loads more', async () => {
    const item = (id: string, name: string) => ({
      asset: {
        id, filename: name, managed_path: `D:/Footage/${name}`, storage_mode: 'linked', linked: true,
        missing: false, kind: 'footage', size_bytes: 1000, fingerprint: '1-1',
        probe: { width: 1920, height: 1080, duration: 10, vcodec: 'h264', fps: 30 },
        has_audio: true, warnings: [], created_at: strNow(),
      },
      project: { id: 'p1', name: 'Project One', platform: 'instagram_reels' },
    })
    apiMock.mediaLibrary.mockImplementation(async (params: any) => ({
      items: params.offset ? [item('a2', 'second.mp4')] : [item('a1', 'first.mp4')],
      total: 2, limit: 24, offset: params.offset || 0, next_offset: (params.offset || 0) + 1,
      facets: {
        codecs: ['h264'], resolutions: ['1920x1080'],
        projects: [{ id: 'p1', name: 'Project One' }],
        missing: 0, linked: 2, copy: 0,
      },
    }))
    apiMock.scanMediaAvailability.mockResolvedValue({ scanned: 2, missing: 0, restored: 0 })
    render(
      <MemoryRouter>
        <FootageLibraryPage />
      </MemoryRouter>,
    )
    await screen.findByText('first.mp4')
    expect(screen.getByText(/Showing 1 of 2 clips/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Filter by resolution'), { target: { value: '1920x1080' } })
    fireEvent.change(screen.getByLabelText('Filter by source mode'), { target: { value: 'linked' } })
    await waitFor(() => {
      const last = apiMock.mediaLibrary.mock.calls.at(-1)?.[0]
      expect(last.resolution).toBe('1920x1080')
      expect(last.source).toBe('linked')
      expect(last.limit).toBe(24)
    })
    fireEvent.click(await screen.findByRole('button', { name: /Load more/ }))
    await screen.findByText('second.mp4')
    const last = apiMock.mediaLibrary.mock.calls.at(-1)?.[0]
    expect(last.offset).toBe(1)
  })
})
