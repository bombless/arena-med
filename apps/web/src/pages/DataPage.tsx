import { Database, Download, FileJson, FileSpreadsheet } from 'lucide-react';
import { api } from '../api';

export function DataPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <Database className="h-5 w-5 text-indigo-400" />
          Open Data &amp; Exports
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Download de-identified vote records and full rating snapshots for independent analysis.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <a
          href={api.votesCsvUrl}
          download
          className="flex flex-col justify-between rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 hover:border-indigo-500/50 transition-colors"
        >
          <div className="space-y-2">
            <div className="inline-flex rounded-lg bg-emerald-500/15 p-2 text-emerald-400">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <h2 className="text-base font-semibold">Votes CSV</h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Chronological de-identified votes with prompt version, choice, model A/B names, and timestamps.
            </p>
          </div>
          <div className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent)]">
            <Download className="h-3.5 w-3.5" />
            Download votes.csv
          </div>
        </a>

        <a
          href={api.exportJsonUrl}
          download
          className="flex flex-col justify-between rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 hover:border-indigo-500/50 transition-colors"
        >
          <div className="space-y-2">
            <div className="inline-flex rounded-lg bg-indigo-500/15 p-2 text-indigo-400">
              <FileJson className="h-5 w-5" />
            </div>
            <h2 className="text-base font-semibold">Full Snapshot JSON</h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Includes overview stats, leaderboard, prompt specs, model metadata, and de-identified votes.
            </p>
          </div>
          <div className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent)]">
            <Download className="h-3.5 w-3.5" />
            Download export.json
          </div>
        </a>

        <a
          href={api.samplingAuditUrl}
          download
          className="flex flex-col justify-between rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 hover:border-indigo-500/50 transition-colors"
        >
          <div className="space-y-2">
            <div className="inline-flex rounded-lg bg-amber-500/15 p-2 text-amber-400">
              <FileJson className="h-5 w-5" />
            </div>
            <h2 className="text-base font-semibold">Sampling Audit JSON</h2>
            <p className="text-xs text-[var(--text-secondary)]">
              De-identified sampling policy weights, pair repeat counts, PRNG seeds, and model sync runs.
            </p>
          </div>
          <div className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent)]">
            <Download className="h-3.5 w-3.5" />
            Download sampling-audit.json
          </div>
        </a>
      </div>

      <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 text-xs text-[var(--text-secondary)] space-y-2">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Privacy &amp; Schema Notes</h3>
        <p>
          Public exports strictly exclude <code className="font-mono">voter_token_hash</code>, IP addresses, and
          internal admin fields. Demo records are explicitly flagged with <code className="font-mono">is_demo=true</code>.
        </p>
      </div>
    </div>
  );
}
