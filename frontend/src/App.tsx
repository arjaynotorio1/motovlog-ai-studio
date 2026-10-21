import { Route, Routes } from 'react-router-dom'
import { Link } from 'react-router-dom'
import ProjectPage from './pages/ProjectPage'
import ProjectsPage from './pages/ProjectsPage'
import SettingsPage from './pages/SettingsPage'

export default function App() {
  return (
    <div className="app">
      <header>
        <span className="logo">Motovlog AI Studio</span>
        <span className="muted">local production console</span>
        <nav className="row">
          <Link to="/">Projects</Link>
          <Link to="/settings">Settings</Link>
        </nav>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<ProjectsPage />} />
          <Route path="/projects/:id" element={<ProjectPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Routes>
      </main>
    </div>
  )
}
