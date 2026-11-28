
# Security hardening review

## Scope
- Review secrets and environment exposure, auth and admin routing, edge functions, database policies and function grants, input handling, dependencies, debug output, CORS, and deployment headers.
- Preserve current authentication, shop/staff permissions, calculations, and customer workflows.

## Changes
- Upgrade dependencies to scanner-recommended fixed versions and validate compatibility.
- Keep admin screens behind an explicit admin-only route guard; retain database-side authorization as the real security boundary.
- Restrict callable security-definer helpers to the authenticated identity and remove anonymous execution where no public use is needed.
- Harden edge-function request validation, CORS responses, safe errors, and trusted client-IP handling; retain best-effort limits as approved.
- Add security headers to the Docker/Nginx deployment path. Lovable-hosted `*.lovable.app` response headers cannot be configured from this repository, so report that platform limitation clearly.
- Verify using focused tests, dependency scan, database linter, and project build; report the deep scan separately if it remains in progress.

## Technical details
- Do not move secrets into frontend variables. Keep the publishable client key public by design and keep privileged values in the server-side secret store.
- Apply database function ACL changes through the Lovable Database migration tool, preserving RLS-required authenticated execution and existing service-role operations.
- New rate limits are best-effort in-memory safeguards only; they are not distributed or production-wide enforcement.

