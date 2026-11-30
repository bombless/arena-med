import { useEffect, useState } from 'react';
import type { BattleHistoryResponse } from '@hma/shared';
import { History } from 'lucide-react';
import { api } from '../api';

export function HistoryPage() {
  const [data, setData] = useState<BattleHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getHistory(50)
      .then((res) => {
        if (active) {
          setData(res);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load battle history.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <History className="h-5 w-5 text-indigo-400" />
          Battle History
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Recent completed battles. Voter identifiers and IP addresses are never exposed.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-400">
          {error}
        </div>
      )}

      {loading ? (
        <div className="h-64 animate-pulse rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]" />
      ) : data && data.items.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-12 text-center text-sm text-[var(--text-muted)]">
          No completed battles yet.
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 text-xs uppercase tracking-wider text-[var(--text-muted)]">
                  <th className="px-4 py-3 font-medium">Time</th>
                  <th className="px-4 py-3 font-medium">Prompt</th>
                  <th className="px-4 py-3 font-medium">Model A</th>
                  <th className="px-4 py-3 font-medium">Model B</th>
                  <th className="px-4 py-3 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {data?.items.map((item) => (
                  <tr key={item.battleId} className="hover:bg-[var(--bg-subtle)]/40">
                    <td className="px-4 py-3 font-mono text-xs text-[var(--text-muted)]">
                      {new Date(item.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{item.promptVersion}</td>
                    <td className="px-4 py-3 text-sm">
                      {item.modelA ? item.modelA.displayName : <span className="text-[var(--text-muted)]">Hidden</span>}
                    </td>
                    <td className="px-4 py-3 text-sm">
                      {item.modelB ? item.modelB.displayName : <span className="text-[var(--text-muted)]">Hidden</span>}
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-xs">
                        {item.choice}
                      </span>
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
