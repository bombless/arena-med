import { BookOpen, ExternalLink, ShieldAlert } from 'lucide-react';

export function AboutPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <BookOpen className="h-5 w-5 text-indigo-400" />
          Methodology &amp; About
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          An open, reproducible human preference benchmark for animated mathematical explanations.
        </p>
      </div>

      <Section title="1. Fixed Benchmark Task">
        <p>
          Every evaluated language model receives the exact same versioned prompt and output specification to generate
          a HyperFrames project explaining the geometric meaning of the harmonic mean of two positive numbers:
        </p>
        <div className="my-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 px-4 py-3 font-mono text-sm">
          H(a, b) = 2ab / (a + b)
        </div>
        <p>
          Standardized output spec: <strong>1920 × 1080 (16:9)</strong>, <strong>30 fps</strong>,{' '}
          <strong>~15 seconds</strong> (12–18s), MP4 (H.264), no audio, rendered in an isolated environment using
          HyperFrames CLI.
        </p>
      </Section>

      <Section title="2. Blind A/B Protocol">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Two distinct models from the same prompt version are paired per battle.</li>
          <li>Left/right placement (A vs. B) is randomized server-side to prevent positional bias.</li>
          <li>Model identities, providers, and original filenames are stripped from the voting API and video URLs.</li>
          <li>
            <strong>BOTH_BAD</strong> is tracked separately as a quality failure signal and does <em>not</em> update
            Elo as a tie.
          </li>
        </ul>
      </Section>

      <Section title="3. Elo Rating System">
        <p>
          Models start at <strong>1000</strong> with <strong>K = 32</strong>. Expected score is{' '}
          <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-xs">
            E_A = 1 / (1 + 10^((R_B - R_A) / 400))
          </code>
          , updated synchronously inside SQLite transactions alongside an immutable{' '}
          <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-xs">rating_events</code> audit log.
        </p>
      </Section>

      <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5 text-sm text-[var(--text-secondary)]">
        <div className="mb-2 flex items-center gap-2 font-semibold text-amber-400">
          <ShieldAlert className="h-4 w-4" />
          Limitations &amp; Disclosures
        </div>
        <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed">
          <li>
            <strong>Small Sample Size:</strong> This is a personal, long-running experiment. Early Elo scores have high
            variance and do not represent universal human preference or objective model capability.
          </li>
          <li>
            <strong>Anonymous Tokens:</strong> Voters are identified only by a random browser localStorage token
            (stored server-side as a SHA-256 hash). Clearing browser data allows re-voting; this is not strong identity
            verification.
          </li>
          <li>
            <strong>Independence:</strong> Inspired by the Code2Video Arena format, Harmonic Mean Arena is an
            independent project and has no official affiliation with Kaggle, HeyGen, or model providers.
          </li>
        </ul>
      </div>

      <Section title="4. Open Source Attribution">
        <p>
          Video rendering pipelines are built with{' '}
          <a
            href="https://github.com/heygen-com/hyperframes"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
          >
            HyperFrames <ExternalLink className="h-3 w-3" />
          </a>{' '}
          (Apache-2.0 License).
        </p>
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 text-sm leading-relaxed text-[var(--text-secondary)] space-y-2">
      <h2 className="text-base font-semibold text-[var(--text-primary)]">{title}</h2>
      {children}
    </section>
  );
}
