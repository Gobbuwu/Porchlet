# 0031. `clear_unconfirmed_signup` stays as a second layer after ADR 0027

- Status: Accepted (2026-11-26, Gobbu chose it at 01:37 UTC after full project check 1's F5 measurement). Keeps the delete before the invite email of [ADR 0024](0024-invite-delivery.md) section 7.

## Context

ADR 0024 section 7 added `public.clear_unconfirmed_signup(invitation_id)`: before the invite email, it deletes the address's unconfirmed, never-signed-in account that has a password, so a password someone else chose at sign-up can't open the invited person's account. [ADR 0027](0027-password-chosen-after-confirmation.md) then made sign-up passwords random and added the trigger `clear_password_on_confirm`, which drops a stored password when any account is confirmed through an emailed link. Full project check 1 (F5) asked whether the delete is still needed.

Measured on the local stack on 2026-11-26 (`main` df7df7c, Linux amd64, Docker 29.9.3, Supabase CLI 3.4.0, GoTrue v2.198.0, Chromium only), with the action's call to the function removed:

- The earlier sign-up's password never signed in: before the confirm it got `email_not_confirmed`, after it `invalid_credentials` (the trigger dropped it). The invited person's own password worked.
- E2E `invites.spec.ts` and `signup-confirm.spec.ts`: 12 of 13 passed; only the check that the invited account has a new user id failed. pgTAP 080 without the 14 tests that call the function: 14 of 14 passed.
- The invited person's account kept the earlier sign-up's user id and its user metadata (`raw_user_meta_data`, keys the other person chose). Porchlet reads no user metadata today (`grep -rn user_metadata src`: 0 hits), and `profiles.display_name` stayed empty.

## Options

| Option | Cost | Coverage |
|---|---|---|
| **Keep it (chosen)** | One extra RPC per invite (time not measured); the function and its 14 pgTAP tests stay | The invited person always gets a fresh account: new user id, empty metadata, no password. The password is covered twice |
| Remove it | A migration dropping the function (a permission change), about 15 lines in `src/app/w/actions.ts`, 14 pgTAP tests, one E2E check, docs and a rollout file for `porchlet-test` | The password stays covered by the ADR 0027 trigger, but the account keeps the earlier sign-up's id and metadata, so later code that reads user metadata would show the other person's text |

Not measured: hosted `porchlet-test` without the function, and Firefox and WebKit (the measurement is at the API and database level).

## Decision

Keep `clear_unconfirmed_signup` and its call before the invite email. It no longer guards the password alone: it keeps the invited person's account free of anything the earlier sign-up set.

## Consequences

- No code change. The Supabase advisor's warning that `authenticated` can execute this security definer function stays, as intended (M2.md section 18).
- If Porchlet ever drops the function, the account-id E2E check and user metadata reads must be revisited first.
