Status: implemented

# Environments

| | Production | Staging |
|---|---|---|
| Render service | `qamqor-api` | `qamqor-api-staging` |
| URL | https://qamqor-api.onrender.com | https://qamqor-api-staging.onrender.com |
| Git branch (auto-deploy) | `master` | `android-app-v2` |
| Database | Neon project `qamqor`, default branch | Neon project `qamqor`, branch `staging` (copied from production on 2026-12-15) |
| Build / start | same commands (`render.yaml`): site built into `server/site-dist`, `prisma migrate deploy` at start | same |
| Plan | free (sleeps when idle) | free (sleeps when idle) |

- Staging was created on 2026-12-15 with the owner's permission, so a new version can be deployed and checked before it reaches `master`.
- Staging has its own `JWT_SECRET`; tokens from production do not work there and the other way round.
- Staging has no mail (`RESEND_API_KEY` unset) and no push (`FCM_*` unset).
- The staging database is a copy of production data at the moment of branching. It is not refreshed automatically. To start over, reset the Neon branch `staging` from its parent.
- Staging deploys only on changes under `server/` (the service's root directory). The production service also redeploys on `site/**` and `render.yaml` (its build filter in `render.yaml`).
- Secrets live only in the Render and Neon dashboards, never in the repository.
- Merging into `master` deploys production and runs its migrations. It needs the owner's explicit yes each time.
