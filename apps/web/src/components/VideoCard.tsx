import { useEffect, useRef, useState } from 'react';
import type { OpaqueBattleVideoDTO } from '@hma/shared';
import { AlertTriangle, Film, Play, RefreshCw, RotateCcw } from 'lucide-react';

interface VideoCardProps {
  label: 'A' | 'B';
  video: OpaqueBattleVideoDTO;
  isSelected?: boolean;
  syncPlayTrigger?: number;
}

/**
 * Displays an anonymous candidate video in a 16:9 frame.
 * Never exposes filenames, model metadata, or source code.
 */
export function VideoCard({ label, video, isSelected, syncPlayTrigger }: VideoCardProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    setLoadError(false);
  }, [video.videoUrl]);

  useEffect(() => {
    if (!syncPlayTrigger || !videoRef.current || loadError) return;
    videoRef.current.currentTime = 0;
    videoRef.current.play().catch(() => {
      // Autoplay may be blocked by browser policy
    });
  }, [syncPlayTrigger, loadError]);

  const badgeColors =
    label === 'A'
      ? 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30'
      : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';

  const durationSec = (video.durationMs / 1000).toFixed(1);

  return (
    <div
      className={`group relative flex flex-col overflow-hidden rounded-2xl border transition-all duration-200 bg-[var(--bg-surface)] ${
        isSelected
          ? 'border-indigo-500 ring-2 ring-indigo-500/30 shadow-lg shadow-indigo-500/10'
          : 'border-[var(--border-hairline)] hover:border-slate-400/40 dark:hover:border-white/20 shadow-sm'
      }`}
    >
      {/* Header Bar */}
      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
        <div className="flex items-center gap-2.5">
          <span
            className={`inline-flex items-center rounded-lg border px-2.5 py-0.5 font-mono text-xs font-semibold ${badgeColors}`}
          >
            Candidate {label}
          </span>
        </div>
        <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--text-muted)]">
          <span>
            {video.width}×{video.height}
          </span>
          <span>·</span>
          <span>{video.fps}fps</span>
          <span>·</span>
          <span>{durationSec}s</span>
        </div>
      </div>

      {/* 16:9 Stage */}
      <div className="relative aspect-video w-full bg-slate-950">
        {!loadError ? (
          <video
            ref={videoRef}
            key={video.videoUrl}
            src={video.videoUrl}
            controls
            playsInline
            loop
            preload="metadata"
            onError={() => setLoadError(true)}
            className="h-full w-full object-contain"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center text-slate-300">
            <AlertTriangle className="h-7 w-7 text-amber-400" />
            <div className="space-y-1">
              <p className="text-sm font-medium">Video failed to load</p>
              <p className="text-xs text-slate-400">
                The media stream could not be decoded. You can retry loading or skip this battle.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLoadError(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-medium hover:bg-white/15 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Stream
            </button>
          </div>
        )}
      </div>

      {/* Footer Controls */}
      <div className="flex items-center justify-between px-4 py-2.5 text-xs text-[var(--text-muted)] bg-[var(--bg-subtle)]/50">
        <span className="flex items-center gap-1.5">
          <Film className="h-3.5 w-3.5" />
          Anonymous Candidate {label}
        </span>
        {!loadError && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (!videoRef.current) return;
                videoRef.current.currentTime = 0;
                videoRef.current.play().catch(() => {});
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Replay
            </button>
            <button
              type="button"
              onClick={() => videoRef.current?.play().catch(() => {})}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors cursor-pointer"
            >
              <Play className="h-3 w-3" />
              Play
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
