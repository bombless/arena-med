import { useEffect, useState } from 'react';
import { BarChart3, BookOpen, Database, History, Moon, Scale, Sun, Swords, Trophy } from 'lucide-react';
import { AboutPage } from './pages/AboutPage';
import { ArenaPage } from './pages/ArenaPage';
import { DataPage } from './pages/DataPage';
import { HistoryPage } from './pages/HistoryPage';
import { LeaderboardPage } from './pages/LeaderboardPage';
import { StatsPage } from './pages/StatsPage';

type TabKey = 'arena' | 'leaderboard' | 'stats' | 'history' | 'about' | 'data';

const TABS: Array<{ key: TabKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'arena', label: 'Arena', icon: Swords },
  { key: 'leaderboard', label: 'Leaderboard', icon: Trophy },
  { key: 'stats', label: 'Statistics', icon: BarChart3 },
  { key: 'history', label: 'History', icon: History },
  { key: 'about', label: 'Methodology', icon: BookOpen },
  { key: 'data', label: 'Data', icon: Database },
];

export function App() {
  const [tab, setTab] = useState<TabKey>('arena');
  const [dark, setDark] = useState(true);

  useEffect(() => {
    const root = document.documentElement;
    if (dark) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [dark]);

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <button
            type="button"
            onClick={() => setTab('arena')}
            className="flex items-center gap-2.5 text-left cursor-pointer"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
              <Scale className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold tracking-tight leading-none">Harmonic Mean Arena</div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">HyperFrames Preference Lab</div>
            </div>
          </button>

          <nav className="hidden md:flex items-center gap-1">
            {TABS.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  tab === key
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            aria-label="Toggle theme"
            onClick={() => setDark((d) => !d)}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>

        {/* Mobile Nav */}
        <div className="flex md:hidden overflow-x-auto border-t border-[var(--border-hairline)] px-3 py-1.5 gap-1">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                tab === key
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        {tab === 'arena' && <ArenaPage />}
        {tab === 'leaderboard' && <LeaderboardPage />}
        {tab === 'stats' && <StatsPage />}
        {tab === 'history' && <HistoryPage />}
        {tab === 'about' && <AboutPage />}
        {tab === 'data' && <DataPage />}
      </main>

      <footer className="border-t border-[var(--border-hairline)] py-5 text-center text-xs text-[var(--text-muted)]">
        Harmonic Mean Arena · Independent Open-Source Benchmark · Powered by HyperFrames &amp; SQLite
      </footer>
    </div>
  );
}
export default App;
