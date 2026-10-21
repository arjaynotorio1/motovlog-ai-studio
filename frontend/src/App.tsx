import { Route, Routes } from 'react-router-dom'
import ProjectPage from './pages/ProjectPage'
import ProjectsPage from './pages/ProjectsPage'

export default function App() {
  return (
    <div className="app">
      <header>
        <span className="logo">Motovlog AI Studio</span>
        <span className="muted">local production console</span>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<ProjectsPage />} />
          <Route path="/projects/:id" element={<ProjectPage />} />
        </Routes>
      </main>
    </div>
  )
}
