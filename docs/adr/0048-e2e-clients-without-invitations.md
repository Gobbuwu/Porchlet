# 0048. E2E tests add clients to a workspace directly, not through invitations

- Status: Accepted (2026-12-02). Issue #62 (found in its full E2E run).

## Context

Only the instance admin creates workspaces (decision D4, ADR 0025), so every E2E workspace is the one E2E admin's, and every client a test needed came through `create_invitation` and `accept_invitation` (`joinAsClient`). `create_invitation` allows 20 invitations an hour per account (ADR 0024), and `invite-cap.spec.ts` must use up whatever is left, so the whole non-cap suite of one browser shares one budget of 20. Measured on #62's branch: with its two new tests the chromium run needed more than 20, and three `workspaces.spec.ts` tests failed with `create_invitation` answering 400 (`hourly_invitation_limit`); `private.invitation_sends` held 20 rows for the admin. Each new spec that needs a client brings the next ticket closer to the same failure.

## Decision

`joinAsClient` (`e2e/support/workspaces.ts`) adds the `workspace_members` row (role `client`) with the local stack's secret key, the row `accept_invitation` adds. It is test setup: the invitation RPCs stay pinned by pgTAP (`040_workspaces`, the race checks), and inviting through the app by `invites.spec.ts` and `invite-cap.spec.ts`, which are the only E2E tests that spend the admin's budget.

## Options

- Keep the RPCs and make a fresh admin per spec: one admin per instance and specs run in one stack, so specs would replace each other's admin.
- Clear the admin's `private.invitation_sends` rows before each join: needs a database connection from the Playwright image and reaches into a private table to defeat a limit; no simpler than a row insert.
- Raise the limit for tests: changes the product to suit tests.

## Consequences

The secret key is read by test code in one more place (it already was, for Storage, issue #61); it is the local stack's key from `.env.local`, never a real project's. Tests that need a client no longer show that `accept_invitation` works for that test's case; the invitation tests and pgTAP do.
