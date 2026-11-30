import { useEffect, useMemo, useState } from 'react';
import type { RatingsHistoryResponse, StatsOverviewResponse } from '@hma/shared';
import { BarChart3 } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../api';

const SERIES_COLORS = ['#818cf8', '#34d399', '#f59e0b', '#f472b6', '#38bdf8', '#a78bfa'];

export function StatsPage() {
  const [overview, setOverview] = useState<StatsOverviewResponse | null>(null);
  const [history, setHistory] = useState<RatingsHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([api.getStatsOverview(), api.getRatingsHistory()])
      .then(([ov, hist]) => {
        if (active) {
          setOverview(ov);
          setHistory(hist);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load statistics.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const distData = useMemo(() => {
    if (!overview) return [];
    return [
      { name: 'A Win', count: overview.distribution.A_WIN },
      { name: 'B Win', count: overview.distribution.B_WIN },
      { name: 'Tie', count: overview.distribution.TIE },
      { name: 'Both Bad', count: overview.distribution.BOTH_BAD },
    ];
  }, [overview]);

  const timelineData = useMemo(() => {
    if (!history) return [];
    const byVote = new Map<string, Record<string, string | number>>();
    for (const s of history.series) {
      s.points.forEach((pt, idx) => {
        const key = `${pt.timestamp}_${idx}`;
        const existing = byVote.get(key) ?? {
          label: new Date(pt.timestamp).toLocaleDateString(),
          timestamp: pt.timestamp,
        };
        existing[s.displayName] = pt.rating;
        byVote.set(key, existing);
      });
    }
    return Array.from(byVote.values()).sort((a, b) =>
      String(a.timestamp).localeCompare(String(b.timestamp)),
    );
  }, [history]);

  if (loading) {
    return <div className="h-72 animate-pulse rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]" />;
  }

  if (error) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-400">
        {error}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <BarChart3 className="h-5 w-5 text-indigo-400" />
          Statistics
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Live vote distributions and Elo rating trajectories from the SQLite database.
        </p>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Total Votes" value={overview?.totalVotes ?? 0} />
        <StatCard label="Scored Votes" value={overview?.scoredVotes ?? 0} />
        <StatCard label="Active Models" value={overview?.activeModels ?? 0} />
        <StatCard label="Eligible Videos" value={overview?.eligibleVideos ?? 0} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Outcome Distribution */}
        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
          <h2 className="text-sm font-semibold">Vote Outcome Distribution</h2>
          <p className="mb-4 text-xs text-[var(--text-muted)]">
            BOTH_BAD is tracked separately and excluded from Elo updates.
          </p>
          {overview && overview.totalVotes === 0 ? (
            <div className="flex h-60 items-center justify-center text-sm text-[var(--text-muted)]">
              No votes recorded yet.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={distData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" />
                  <XAxis dataKey="name" stroke="#94a3b8" fontSize={12} />
                  <YAxis stroke="#94a3b8" fontSize={12} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#11141d',
                      border: '1px solid rgba(255,255,255,0.12)',
                      borderRadius: '10px',
                      color: '#f1f5f9',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="count" name="Votes" fill="#818cf8" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Elo History */}
        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
          <h2 className="text-sm font-semibold">Elo Rating Over Time</h2>
          <p className="mb-4 text-xs text-[var(--text-muted)]">
            Trajectory per model across scored battles (K = 32, initial = 1000).
          </p>
          {timelineData.length === 0 ? (
            <div className="flex h-60 items-center justify-center text-sm text-[var(--text-muted)]">
              Not enough scored battles to plot rating history.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={timelineData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" />
                  <XAxis dataKey="label" stroke="#94a3b8" fontSize={11} />
                  <YAxis stroke="#94a3b8" fontSize={12} domain={['auto', 'auto']} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#11141d',
                      border: '1px solid rgba(255,255,255,0.12)',
                      borderRadius: '10px',
                      color: '#f1f5f9',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  {history?.series.map((s, idx) => (
                    <Line
                      key={s.modelId}
                      type="monotone"
                      dataKey={s.displayName}
                      stroke={SERIES_COLORS[idx % SERIES_COLORS.length]}
                      strokeWidth={2}
                      dot={{ r: 3 }}
                      connectNulls
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
      <div className="text-xs uppercase tracking-wider text-[var(--text-muted)]">{label}</div>
      <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}
