import { useEffect, useRef, useState } from 'react';
import type { AnonymousVideoDTO } from '@hma/shared';
import { Film, Play, RotateCcw } from 'lucide-react';

interface VideoCardProps {
  label: 'A' | 'B';
  video: AnonymousVideoDTO;
  isSelected?: boolean;
  syncPlayTrigger?: number;
}

/**
 * Displays an anonymous candidate video in a 16:9 frame.
 * If the video is a synthetic demo placeholder that cannot be decoded as MP4,
 * renders an interactive geometric Harmonic Mean preview instead of a broken player.
 */
export function VideoCard({ label, video, isSelected, syncPlayTrigger }: VideoCardProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [fallbackMode, setFallbackMode] = useState(false);

  useEffect(() => {
    setFallbackMode(false);
  }, [video.id]);

  useEffect(() => {
    if (!syncPlayTrigger || !videoRef.current || fallbackMode) return;
    videoRef.current.currentTime = 0;
    videoRef.current.play().catch(() => {
      // Autoplay may be blocked by browser policy
    });
  }, [syncPlayTrigger, fallbackMode]);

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
          <span className={`inline-flex items-center rounded-lg border px-2.5 py-0.5 font-mono text-xs font-semibold ${badgeColors}`}>
            Model {label}
          </span>
          <span className="font-mono text-xs text-[var(--text-muted)]">
            {video.id.slice(0, 8)}
          </span>
          {video.isDemo && (
            <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-400 border border-amber-500/25">
              DEMO
            </span>
          )}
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
        {!fallbackMode ? (
          <video
            ref={videoRef}
            key={video.id}
            src={video.url}
            controls
            playsInline
            loop
            preload="metadata"
            onError={() => setFallbackMode(true)}
            className="h-full w-full object-contain"
          />
        ) : (
          <DemoGeometricPreview label={label} seed={video.id} />
        )}
      </div>

      {/* Footer Controls */}
      <div className="flex items-center justify-between px-4 py-2.5 text-xs text-[var(--text-muted)] bg-[var(--bg-subtle)]/50">
        <span className="flex items-center gap-1.5">
          <Film className="h-3.5 w-3.5" />
          Anonymous Candidate {label}
        </span>
        {!fallbackMode && (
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

function DemoGeometricPreview({ label, seed }: { label: 'A' | 'B'; seed: string }) {
  // Deterministic subtle variation per video ID so A and B look distinct in demo mode
  const hashNum = seed.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const aHeight = 55 + (hashNum % 30);
  const bHeight = 110 + ((hashNum * 7) % 35);
  const harmonic = (2 * aHeight * bHeight) / (aHeight + bHeight);
  const accent = label === 'A' ? '#818cf8' : '#34d399';

  return (
    <div className="flex h-full w-full flex-col items-center justify-center p-4 text-slate-200 math-grid-bg">
      <svg viewBox="0 0 400 200" className="h-full max-h-[175px] w-full">
        {/* Baseline */}
        <line x1="50" y1="170" x2="350" y2="170" stroke="#475569" strokeWidth="1.5" />
        {/* Left pole a */}
        <line x1="80" y1="170" x2="80" y2={170 - aHeight} stroke="#94a3b8" strokeWidth="3" />
        <text x="68" y={170 - aHeight / 2} fill="#cbd5e1" fontSize="11" fontFamily="JetBrains Mono">
          a
        </text>
        {/* Right pole b */}
        <line x1="320" y1="170" x2="320" y2={170 - bHeight} stroke="#94a3b8" strokeWidth="3" />
        <text x="328" y={170 - bHeight / 2} fill="#cbd5e1" fontSize="11" fontFamily="JetBrains Mono">
          b
        </text>
        {/* Crossed ladders */}
        <line x1="80" y1={170 - aHeight} x2="320" y2="170" stroke={accent} strokeWidth="2" strokeOpacity="0.85" />
        <line x1="320" y1={170 - bHeight} x2="80" y2="170" stroke={accent} strokeWidth="2" strokeOpacity="0.85" />
        {/* Intersection height H/2 */}
        {(() => {
          const xInt = 80 + (240 * aHeight) / (aHeight + bHeight);
          const hHalf = harmonic / 2;
          return (
            <>
              <line
                x1={xInt}
                y1="170"
                x2={xInt}
                y2={170 - hHalf}
                stroke="#f59e0b"
                strokeWidth="2.5"
                strokeDasharray="4 3"
              />
              <circle cx={xInt} cy={170 - hHalf} r="4" fill="#f59e0b" />
              <text x={xInt + 6} y={170 - hHalf / 2} fill="#fbbf24" fontSize="11" fontFamily="JetBrains Mono">
                H/2
              </text>
            </>
          );
        })()}
      </svg>
      <p className="mt-1 font-mono text-[11px] text-slate-400">
        Demo Placeholder ({label}) · H(a,b) = 2ab/(a+b)
      </p>
    </div>
  );
}
