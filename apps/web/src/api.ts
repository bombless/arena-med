import type {
  BattleDetailResponse,
  BattleHistoryResponse,
  LeaderboardResponse,
  NextBattleResponse,
  RatingsHistoryResponse,
  StatsOverviewResponse,
  VoteChoice,
  VoteResponse,
} from '@hma/shared';

export class PoolNotReadyClientError extends Error {
  constructor(
    public readonly retryAfterSeconds: number,
    message: string,
  ) {
    super(message);
  }
}

const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api/v1').replace(/\/$/, '');

const VOTER_TOKEN_KEY = 'hma_voter_token_v1';

export function getOrCreateVoterToken(): string {
  try {
    const existing = localStorage.getItem(VOTER_TOKEN_KEY);
    if (existing && existing.length >= 8) return existing;
    const generated =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `hma-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    localStorage.setItem(VOTER_TOKEN_KEY, generated);
    return generated;
  } catch {
    return `ephemeral-${Date.now()}`;
  }
}

export function createIdempotencyKey(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `idem-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = await res.json();
      if (res.status === 503 && errBody?.error === 'pool_not_ready') {
        throw new PoolNotReadyClientError(
          Number(errBody.retryAfterSeconds ?? 15),
          String(errBody.message ?? 'A new battle is not available yet.'),
        );
      }
      if (errBody?.error?.message) message = errBody.error.message;
    } catch (e) {
      if (e instanceof PoolNotReadyClientError) throw e;
      // ignore parse error
    }
    throw new Error(message);
  }

  return res.json() as Promise<T>;
}

export const api = {
  createBattle: (idempotencyKey: string, promptVersion?: string) =>
    fetchJson<BattleDetailResponse>('/battles', {
      method: 'POST',
      body: JSON.stringify({ idempotencyKey, ...(promptVersion ? { promptVersion } : {}) }),
    }),

  getBattle: (battleId: string) =>
    fetchJson<BattleDetailResponse>(`/battles/${encodeURIComponent(battleId)}`),

  getNextBattle: (promptVersion?: string) => {
    const q = promptVersion ? `?promptVersion=${encodeURIComponent(promptVersion)}` : '';
    return fetchJson<NextBattleResponse>(`/battles/next${q}`);
  },

  submitVote: (battleId: string, choice: VoteChoice, idempotencyKey: string) =>
    fetchJson<VoteResponse>(`/battles/${encodeURIComponent(battleId)}/vote`, {
      method: 'POST',
      body: JSON.stringify({
        choice,
        voterToken: getOrCreateVoterToken(),
        idempotencyKey,
      }),
    }),

  skipBattle: (battleId: string) =>
    fetchJson<{ status: 'skipped'; battleId: string }>(`/battles/${encodeURIComponent(battleId)}/skip`, {
      method: 'POST',
      body: JSON.stringify({
        voterToken: getOrCreateVoterToken(),
      }),
    }),

  getLeaderboard: (promptVersion?: string) => {
    const q = promptVersion ? `?promptVersion=${encodeURIComponent(promptVersion)}` : '';
    return fetchJson<LeaderboardResponse>(`/leaderboard${q}`);
  },

  getStatsOverview: () => fetchJson<StatsOverviewResponse>('/stats/overview'),

  getRatingsHistory: (promptVersion?: string) => {
    const q = promptVersion ? `?promptVersion=${encodeURIComponent(promptVersion)}` : '';
    return fetchJson<RatingsHistoryResponse>(`/stats/ratings-history${q}`);
  },

  getHistory: (limit = 50) => fetchJson<BattleHistoryResponse>(`/history?limit=${limit}`),

  votesCsvUrl: `${API_BASE}/data/votes.csv`,
  exportJsonUrl: `${API_BASE}/data/export.json`,
  samplingAuditUrl: `${API_BASE}/data/sampling-audit.json`,
};
