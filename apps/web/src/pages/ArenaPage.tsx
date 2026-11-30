import { useCallback, useEffect, useState } from 'react';
import type { BattleDetailResponse, VoteChoice, VoteResponse } from '@hma/shared';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Equal,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Sparkles,
  ThumbsDown,
} from 'lucide-react';
import { api, createIdempotencyKey, PoolNotReadyClientError } from '../api';
import { VideoCard } from '../components/VideoCard';

const ACTIVE_BATTLE_STORAGE_KEY = 'hma_active_battle_id_v1';

export function ArenaPage() {
  const [battle, setBattle] = useState<BattleDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [poolNotReady, setPoolNotReady] = useState<{ message: string; retryAfterSeconds: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [voteResult, setVoteResult] = useState<VoteResponse | null>(null);
  const [selectedChoice, setSelectedChoice] = useState<VoteChoice | null>(null);
  const [syncPlayTrigger, setSyncPlayTrigger] = useState(0);

  const loadBattle = useCallback(async (forceNew = false) => {
    setLoading(true);
    setError(null);
    setPoolNotReady(null);
    setVoteResult(null);
    setSelectedChoice(null);

    try {
      const savedId = !forceNew ? sessionStorage.getItem(ACTIVE_BATTLE_STORAGE_KEY) : null;
      if (savedId) {
        try {
          const existing = await api.getBattle(savedId);
          setBattle(existing);
          if (existing.status === 'voted' && existing.choice) {
            setSelectedChoice(existing.choice);
            setVoteResult({
              status: 'recorded',
              battleId: existing.battleId,
              choice: existing.choice,
              totalVotes: existing.totalVotes,
              revealedModels: existing.revealedModels,
            });
          }
          return;
        } catch {
          sessionStorage.removeItem(ACTIVE_BATTLE_STORAGE_KEY);
        }
      }

      const created = await api.createBattle(createIdempotencyKey());
      sessionStorage.setItem(ACTIVE_BATTLE_STORAGE_KEY, created.battleId);
      setBattle(created);
    } catch (err) {
      if (err instanceof PoolNotReadyClientError) {
        setBattle(null);
        setPoolNotReady({ message: err.message, retryAfterSeconds: err.retryAfterSeconds });
      } else {
        setError(err instanceof Error ? err.message : 'Failed to load battle.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBattle(false);
  }, [loadBattle]);

  const handleVote = useCallback(
    async (choice: VoteChoice) => {
      if (!battle || submitting || voteResult) return;
      setSubmitting(true);
      setSelectedChoice(choice);
      setError(null);
      try {
        const res = await api.submitVote(battle.battleId, choice, createIdempotencyKey());
        setVoteResult(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to submit vote.');
        setSelectedChoice(null);
      } finally {
        setSubmitting(false);
      }
    },
    [battle, submitting, voteResult],
  );

  const handleSkip = useCallback(async () => {
    if (!battle || submitting) return;
    setSubmitting(true);
    try {
      await api.skipBattle(battle.battleId);
      sessionStorage.removeItem(ACTIVE_BATTLE_STORAGE_KEY);
      await loadBattle(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to skip battle.');
    } finally {
      setSubmitting(false);
    }
  }, [battle, submitting, loadBattle]);

  // Keyboard shortcuts: 1=A, 2=B, 3=Tie, 4=Both Bad, S=Skip, N/Enter=Next after vote
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const key = e.key.toLowerCase();
      if (voteResult) {
        if (key === 'n' || key === 'enter') {
          e.preventDefault();
          sessionStorage.removeItem(ACTIVE_BATTLE_STORAGE_KEY);
          void loadBattle(true);
        }
        return;
      }
      if (key === '1') void handleVote('A_WIN');
      else if (key === '2') void handleVote('B_WIN');
      else if (key === '3') void handleVote('TIE');
      else if (key === '4') void handleVote('BOTH_BAD');
      else if (key === 's') void handleSkip();
      else if (key === 'r') setSyncPlayTrigger((n) => n + 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [voteResult, handleVote, handleSkip, loadBattle]);

  return (
    <div className="space-y-6">
      {/* Task & Status Header */}
      <div className="flex flex-col gap-4 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-xs font-medium text-[var(--accent)]">
              <Sparkles className="h-3 w-3" />
              Prompt {battle?.prompt.version ?? 'v1.0'}
            </span>
          </div>
          <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
            Geometric Explanation of the Harmonic Mean{' '}
            <span className="font-mono text-sm font-normal text-[var(--text-secondary)]">
              H(a,b) = 2ab / (a + b)
            </span>
          </h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Compare both anonymous HyperFrames animations for mathematical accuracy, visual clarity, and step-by-step intuition.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 px-4 py-2 text-right">
            <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)]">Recorded Votes</div>
            <div className="font-mono text-xl font-semibold tabular-nums">
              {voteResult ? voteResult.totalVotes : battle?.totalVotes ?? '—'}
            </div>
          </div>
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-400">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadBattle(false)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs font-medium hover:bg-rose-500/30 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* Pool Not Ready Waiting State */}
      {!loading && poolNotReady && (
        <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-6 py-14 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
            <Clock className="h-6 w-6" />
          </div>
          <div className="max-w-md space-y-1.5">
            <h2 className="text-base font-semibold tracking-tight">Video Pool Warming Up</h2>
            <p className="text-sm text-[var(--text-secondary)]">
              {poolNotReady.message} HyperFrames animations are being generated and rendered asynchronously on the server.
            </p>
            <p className="font-mono text-xs text-[var(--text-muted)]">
              Suggested retry in {poolNotReady.retryAfterSeconds}s
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadBattle(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-500 transition-colors cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Check Pool Again
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && (
        <div className="grid gap-5 lg:grid-cols-2">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="aspect-video animate-pulse rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
            />
          ))}
        </div>
      )}

      {/* Side-by-Side Videos */}
      {!loading && battle && (
        <>
          <div className="grid gap-5 lg:grid-cols-2">
            <VideoCard
              label="A"
              video={battle.videos.A}
              isSelected={selectedChoice === 'A_WIN'}
              syncPlayTrigger={syncPlayTrigger}
            />
            <VideoCard
              label="B"
              video={battle.videos.B}
              isSelected={selectedChoice === 'B_WIN'}
              syncPlayTrigger={syncPlayTrigger}
            />
          </div>

          {/* Post-vote feedback banner */}
          {voteResult && (
            <div className="flex flex-col gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  Vote recorded ({voteResult.choice.replace('_', ' ')})
                </div>
                {voteResult.revealedModels && (
                  <p className="text-xs text-[var(--text-secondary)]">
                    Model A: <span className="font-medium text-[var(--text-primary)]">{voteResult.revealedModels.modelA.displayName}</span>
                    {' · '}
                    Model B: <span className="font-medium text-[var(--text-primary)]">{voteResult.revealedModels.modelB.displayName}</span>
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  sessionStorage.removeItem(ACTIVE_BATTLE_STORAGE_KEY);
                  void loadBattle(true);
                }}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 transition-colors cursor-pointer"
              >
                Next Battle
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Voting Controls */}
          <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:p-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <VoteButton
                shortcut="1"
                label="A is Better"
                sublabel="Clearer math & animation"
                active={selectedChoice === 'A_WIN'}
                disabled={submitting || !!voteResult}
                tone="indigo"
                onClick={() => void handleVote('A_WIN')}
              />
              <VoteButton
                shortcut="2"
                label="B is Better"
                sublabel="Clearer math & animation"
                active={selectedChoice === 'B_WIN'}
                disabled={submitting || !!voteResult}
                tone="emerald"
                onClick={() => void handleVote('B_WIN')}
              />
              <VoteButton
                shortcut="3"
                label="Tie"
                sublabel="Both explain well"
                icon={<Equal className="h-4 w-4" />}
                active={selectedChoice === 'TIE'}
                disabled={submitting || !!voteResult}
                tone="neutral"
                onClick={() => void handleVote('TIE')}
              />
              <VoteButton
                shortcut="4"
                label="Both Bad"
                sublabel="Incorrect or unclear"
                icon={<ThumbsDown className="h-4 w-4" />}
                active={selectedChoice === 'BOTH_BAD'}
                disabled={submitting || !!voteResult}
                tone="rose"
                onClick={() => void handleVote('BOTH_BAD')}
              />
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3 text-xs text-[var(--text-muted)]">
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => setSyncPlayTrigger((n) => n + 1)}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Sync Replay (R)
                </button>
                <button
                  type="button"
                  disabled={submitting || !!voteResult}
                  onClick={() => void handleSkip()}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                  Skip Battle (S)
                </button>
              </div>
              <span className="font-mono">Keys: 1 A · 2 B · 3 Tie · 4 Both Bad · S Skip</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

interface VoteButtonProps {
  shortcut: string;
  label: string;
  sublabel: string;
  icon?: React.ReactNode;
  active: boolean;
  disabled: boolean;
  tone: 'indigo' | 'emerald' | 'neutral' | 'rose';
  onClick: () => void;
}

function VoteButton({ shortcut, label, sublabel, icon, active, disabled, tone, onClick }: VoteButtonProps) {
  const toneClasses = {
    indigo: 'hover:border-indigo-500/60 hover:bg-indigo-500/10 focus-visible:ring-indigo-500',
    emerald: 'hover:border-emerald-500/60 hover:bg-emerald-500/10 focus-visible:ring-emerald-500',
    neutral: 'hover:border-slate-400/60 hover:bg-[var(--bg-subtle)] focus-visible:ring-slate-400',
    rose: 'hover:border-rose-500/60 hover:bg-rose-500/10 focus-visible:ring-rose-500',
  }[tone];

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex items-center justify-between rounded-xl border px-4 py-3.5 text-left transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 ${
        active
          ? 'border-indigo-500 bg-indigo-500/15 ring-2 ring-indigo-500/30'
          : `border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 ${toneClasses}`
      }`}
    >
      <div>
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          {icon}
          <span>{label}</span>
        </div>
        <div className="mt-0.5 text-xs text-[var(--text-muted)]">{sublabel}</div>
      </div>
      <kbd className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-xs text-[var(--text-secondary)]">
        {shortcut}
      </kbd>
    </button>
  );
}
