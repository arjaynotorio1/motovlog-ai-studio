import { Route, Routes } from 'react-router-dom'
import AppShell from './components/AppShell'
import AgentActivityPage from './pages/AgentActivityPage'
import AgentLogsPage from './pages/AgentLogsPage'
import ApprovalsPage from './pages/ApprovalsPage'
import FootageLibraryPage from './pages/FootageLibraryPage'
import HealthPage from './pages/HealthPage'
import OverviewPage from './pages/OverviewPage'
import PlannedPage from './pages/PlannedPage'
import ProductionJobsPage from './pages/ProductionJobsPage'
import ProjectPage from './pages/ProjectPage'
import ProjectsPage from './pages/ProjectsPage'
import PublishingPage from './pages/PublishingPage'
import SettingsPage from './pages/SettingsPage'

export default function App() {
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<ProjectsPage />} />
        <Route path="/overview" element={<OverviewPage />} />
        <Route path="/projects/:id" element={<ProjectPage />} />
        <Route path="/footage" element={<FootageLibraryPage />} />
        <Route
          path="/timelines"
          element={
            <PlannedPage
              title="Timelines"
              note="Timeline editing lives inside each project workspace."
              detail="Open a project to edit its multitrack timeline (video, overlay, titles, audio, music), preview it, and render the active aspect version. Global list views for timelines are not part of this build."
            />
          }
        />
        <Route path="/renders" element={<ProductionJobsPage />} />
        <Route path="/approvals" element={<ApprovalsPage />} />
        <Route path="/agent-activity" element={<AgentActivityPage />} />
        <Route path="/agent-logs" element={<AgentLogsPage />} />
        <Route
          path="/assets"
          element={
            <PlannedPage
              title="Assets / Templates"
              note="Reusable assets and production templates."
              detail="There is no asset or template storage API in this build, so this area is shown as planned rather than simulated."
            />
          }
        />
        <Route path="/publishing" element={<PublishingPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/health" element={<HealthPage />} />
      </Routes>
    </AppShell>
  )
}
