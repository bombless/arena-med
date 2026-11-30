# Deployment Guide

## 1. Frontend (GitHub Pages)

The workflow `.github/workflows/deploy-web.yml` builds `@hma/shared` and `@hma/web` and deploys `apps/web/dist` to GitHub Pages.
Set repository variables:
- `VITE_API_BASE_URL`: e.g. `https://api.yourdomain.com/api/v1`
- `VITE_BASE_PATH`: `/<repo-name>/` (or `/` for custom domain)

## 2. Backend & SQLite (VPS)

1. Build workspace: `pnpm install && pnpm build`
2. Configure environment variables (see `.env.example`), placing `DATABASE_PATH` on persistent storage (e.g. `/var/lib/harmonic-mean-arena/arena.sqlite`) and `VIDEOS_DIR` on persistent storage (e.g. `/var/lib/harmonic-mean-arena/videos`).
3. Run API with `node apps/api/dist/index.js` under `systemd` or Docker.
4. Put Caddy or Nginx in front for HTTPS and set `CORS_ORIGINS` to your GitHub Pages origin.
5. Back up SQLite safely using `sqlite3 arena.sqlite ".backup 'arena-backup.sqlite'"` rather than copying live `-wal`/`-shm` files mid-write.
