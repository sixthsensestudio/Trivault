import { Link, Route, Routes } from 'react-router-dom'
import { DISCLAIMER } from './app/disclaimer'
import { SoundToggle } from './app/fx'
import { DEPLOYED, client } from './app/session'
import Home from './pages/Home'
import Host from './pages/Host'
import HostNew from './pages/HostNew'
import Play from './pages/Play'

export default function App() {
  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand">
          <span className="brand-mark" aria-hidden />
          Trivault
        </Link>
        <div className="topbar-right">
          <SoundToggle />
          {DEPLOYED && (
            <span className="wallet" title={client().address}>
              Your wallet {client().address.slice(0, 6)}…{client().address.slice(-4)}
              <br />
              Gas is on us
            </span>
          )}
        </div>
      </header>
      {DEPLOYED ? (
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/host/new" element={<HostNew />} />
          <Route path="/host/:id" element={<Host />} />
          <Route path="/play/:id" element={<Play />} />
          <Route path="*" element={<Home />} />
        </Routes>
      ) : (
        <main className="narrow">
          <div className="card stack">
            <h2>Not deployed yet</h2>
            <p>The Trivault contracts have not been deployed to this network. Run the deploy script, then rebuild the app.</p>
          </div>
        </main>
      )}
      <footer className="disclaimer">
        <strong>Disclaimer.</strong> {DISCLAIMER}
      </footer>
    </div>
  )
}
