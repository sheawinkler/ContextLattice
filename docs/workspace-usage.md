# Workspace usage limits

Owners and admins can check **Settings → Usage budgets** when accounts are enabled. Usage resets at the start of each UTC calendar month. Saving a lower limit keeps recorded usage. If the workspace is already over a limit, checks can reject new events until the limit changes or the next month starts.

The dashboard checks its memory writes and reported usage. Direct gateway or model calls have their own controls. These limits do not restrict a provider bill. `ENFORCE_BUDGETS=false` keeps recording usage but turns off rejection for overages.

## Change one limit

1. Read `GET /api/workspace/budget` in the current account session. Confirm `workspaceId`, `canEdit`, `enforced`, `usage` and `budget`. If the read fails, reload before editing.
2. For a first limit use `expectedBudgetId: null`. For an edit use the latest `budget.id`. Preserve the other value, including zero.
3. Send both fields as JSON to `POST /api/workspace/budget`. For example, lowering a token allowance to 85,000 while keeping the current $75 limit uses this shape.

```json
{
  "workspaceId": "example-workspace",
  "expectedBudgetId": "example-revision",
  "tokenLimit": 85000,
  "costLimitUsd": 75,
  "confirmRemoval": false
}
```

Replace the example identifiers with the values from the read. Use a whole token limit from 0 through 2,147,483,647 and a nonnegative USD amount. Zero blocks positive usage in its dimension. To remove an existing cap, submit `null` for that dimension and set `confirmRemoval` to true only after the user confirms. Old forms without both identifiers must reload.

A successful change replaces the active revision and records an audit event in one transaction. A repeated unchanged edit with the current identifier creates no revision. An invalid edit returns 400. On 409, reload the workspace and compare the new limits with your draft before editing again. After an interrupted save, read the current revision before retrying.

## Read the usage record

- `POST /api/usage/events` accepts `tokens`, `costUsd` or both. Use nonnegative numbers. Ordinary decimal strings remain supported. A token count must be a whole number. For example, `{"tokens":3200,"costUsd":0.025}` reports one event. Each accepted request counts. Check your own delivery record before resending after a lost response.
- The dashboard estimates tokens for `POST /api/memory/write` from the trimmed content length in UTF-16 code units divided by four, rounded up. The estimate is independent of the byte count. Count estimated usage for each accepted request, even when the destination already has the same content.
- An in-flight write reserves tokens while the gateway responds. Reporters cannot use the reserved source `memory.write.pending`. A successful response settles the estimate. After a failed or unconfirmed write the dashboard attempts to release the reservation. On an uncertain result, inspect the destination before retrying. The remote write and local accounting cannot share one database transaction.
- The gateway request has a 60-second timeout. Unsettled reservations older than two minutes stop counting, including after an interrupted process. The record can remain visible in an export. Historical negative amounts do not offset usage.
- A rejected overage returns 402 without recording the attempted usage. Concurrent admissions share the same SQLite database. This does not coordinate independent deployments with separate databases.

## Reproduce locally

From `contextlattice-dashboard`, with dependencies installed and the Prisma client generated, run `node scripts/rehearse_usage_limits.mjs`. It creates a disposable SQLite file, simulates a gateway response, exercises the route handlers, and removes the temporary directory. The check includes competing edits, an audit failure, in-flight writes and concurrent usage reports. It prints a single JSON summary.

After a production build, `AUTH_REQUIRED=false node scripts/check_workspace_settings.mjs` checks the settings UI using synthetic responses and a loopback browser. Use an installed Playwright Chromium or set `CHROMIUM_PATH` to a local browser executable.
