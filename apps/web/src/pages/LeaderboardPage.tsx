import { useEffect, useState } from 'react';
import type { LeaderboardResponse } from '@hma/shared';
import { AlertTriangle, Info, Trophy } from 'lucide-react';
import { api } from '../api';

export function LeaderboardPage() {
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [promptFilter, setPromptFilter] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getLeaderboard(promptFilter || undefined)
      .then((res) => {
        if (active) {
          setData(res);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load leaderboard.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [promptFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Trophy className="h-5 w-5 text-amber-400" />
            Leaderboard
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Elo rankings computed from anonymous A/B human preference votes. Win rate is{' '}
            <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-xs">wins / (wins + losses)</code>.
          </p>
        </div>

        {data && data.availablePrompts.length > 0 && (
          <div className="flex items-center gap-2">
            <label htmlFor="prompt-filter" className="text-xs text-[var(--text-muted)]">
              Prompt:
            </label>
            <select
              id="prompt-filter"
              value={promptFilter}
              onChange={(e) => setPromptFilter(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-mono text-[var(--text-primary)]"
            >
              {data.availablePrompts.map((p) => (
                <option key={p.id} value={p.version}>
                  {p.version} — {p.title}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {data?.hasDemoData && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-400">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <strong>Demo Data Active:</strong> Currently displaying placeholder demo models and synthetic votes. Real
            model evaluations will replace this automatically once imported.
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-400">
          {error}
        </div>
      )}

      {loading ? (
        <div className="h-64 animate-pulse rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]" />
      ) : data && data.entries.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-12 text-center text-sm text-[var(--text-muted)]">
          No active models found in the database yet.
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 text-xs uppercase tracking-wider text-[var(--text-muted)]">
                  <th className="px-4 py-3 font-medium">Rank</th>
                  <th className="px-4 py-3 font-medium">Model</th>
                  <th className="px-4 py-3 font-medium text-right">Elo</th>
                  <th className="px-4 py-3 font-medium text-right">Scored</th>
                  <th className="px-4 py-3 font-medium text-right">W / L / T</th>
                  <th className="px-4 py-3 font-medium text-right">Win Rate</th>
                  <th className="px-4 py-3 font-medium text-right">Both Bad</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {data?.entries.map((entry) => (
                  <tr key={entry.modelId} className="hover:bg-[var(--bg-subtle)]/40 transition-colors">
                    <td className="px-4 py-3.5 font-mono text-xs font-semibold text-[var(--text-secondary)]">
                      #{entry.rank}
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="font-medium text-[var(--text-primary)]">{entry.displayName}</div>
                      <div className="font-mono text-xs text-[var(--text-muted)]">
                        {entry.provider} · {entry.providerModelId}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-base font-semibold tabular-nums">
                      {entry.rating}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                      {entry.scoredMatches}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                      {entry.wins} / {entry.losses} / {entry.ties}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                      {entry.winRate !== null ? `${(entry.winRate * 100).toFixed(1)}%` : '—'}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[var(--text-muted)]">
                      {entry.bothBadCount}
                    </td>
                    <td className="px-4 py-3.5">
                      {entry.isLowSample ? (
                        <span
                          title={`Fewer than ${data.minSampleThreshold} scored matches`}
                          className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-400 border border-amber-500/25"
                        >
                          <Info className="h-3 w-3" />
                          Low sample
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-400 border border-emerald-500/25">
                          Active
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
