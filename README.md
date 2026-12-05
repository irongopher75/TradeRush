# Trade Rush

Live stock market simulator for a college techfest. See `CLAUDE.md` for the full spec.

## Stack

pnpm workspaces + Turborepo monorepo. See `CLAUDE.md` section 1 for the locked stack.

## Local setup

```bash
pnpm install
cp apps/server/.env.example apps/server/.env
cp apps/web/.env.example apps/web/.env
pnpm dev
```

- Server: http://localhost:4000 (health check at `/health`)
- Web: http://localhost:5173

## Environment variables

| App | Var | Purpose |
| --- | --- | --- |
| server | `NODE_ENV` | `development` / `production` |
| server | `PORT` | HTTP + Socket.IO port, default 4000 |
| server | `CORS_ORIGIN` | Allowed origin for the web app |
| server | `DATABASE_URL` | Postgres connection string (used from Phase 3) |
| server | `JWT_SECRET` | Signs team-code JWTs (used from Phase 4) |
| web | `VITE_SERVER_URL` | Server origin the client connects to |

Each app's `.env.example` is the source of truth; copy it to `.env` and fill in real values. `.env*` is gitignored except the examples.

## Deployment target

**Railway** — single Node process (Express + Socket.IO) plus a managed Postgres add-on, both supporting long-lived WebSocket connections. Chosen over Fly.io for the simpler one-click Postgres attach and dashboard-based env var management, which suits a single-run event with no dedicated ops time.
