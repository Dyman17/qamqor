Status: implemented and verified locally

# Small server fixes · 2026-11-25

- Telemetry order: NOT changed. The owner decision of 2026-11-09 (open acceptance: any well-formed 8-digit code is accepted, the first ping creates an unclaimed device, see docs/architecture/device-code-protocol.md) stays. The first draft of this change required a pre-registered code; it was reverted by the main session because it contradicts that decision. Probing of body validation by an unknown code is therefore not closed; a real fix needs an owner decision (HMAC or per-device secret, already flagged as the code's weakness).
- `main.ts` already calls `configureApp` before mounting the site or listening. The shared middleware applies security headers to `/health`, and Express has `x-powered-by` disabled. Regression tests cover `/health`, `/api/info`, HTTP errors and static responses.
- The current server already serves API metadata at `/api/info` and uses `/` for the built site when present. The API-only root returns `404`. Tests cover the root behavior and the metadata fields. The API exposes no `qamqor-web` link.

## Verification

- `tsc --noEmit --incremental false` passed. The server has no configured lint command.
- All 28 Jest suites passed (510 tests, rerun by the main session after the revert), including the loopback HTTP tests with mocked Prisma. Jest ran from a temporary directory with dummy configuration so the repository `.env` was never read.
- Production and live database behavior were outside this verification run.
