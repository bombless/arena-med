# Harmonic Mean Arena

An open, reproducible human preference benchmark comparing language models on animated mathematical explanations rendered via **HyperFrames**.

## Architecture

- `packages/shared` — Shared Zod schemas, TypeScript DTOs, constants, and Elo engine.
- `apps/api` — Fastify + TypeScript + `better-sqlite3` (WAL mode) REST API & CLI tools.
- `apps/web` — React + Vite + TypeScript + Tailwind CSS + Recharts frontend.
- `docs/` — Prompt specifications (`PROMPT_V1.md`), methodology, and deployment guide.

## Quick Start (Local Development)

```bash
pnpm install
pnpm --filter @hma/shared build
pnpm seed:demo
```

In two terminals:

```bash
pnpm dev:api
pnpm dev:web
```

## Scripts

- `pnpm test` — Run unit and API integration tests (Vitest).
- `pnpm typecheck` — Typecheck all workspace packages.
- `pnpm build` — Build shared, API, and web packages.
- `pnpm seed:demo` — Seed demo prompt, 4 demo models, 8 demo videos, and sample votes.
- `pnpm rebuild:ratings` — Recompute `model_ratings` and `rating_events` from `votes`.
- `pnpm --filter @hma/api import:data <manifest.json>` — Import real models and rendered MP4s.
