# Set up a Porchlet instance

From nothing to a running instance: a Supabase project, a Vercel project, and the setup wizard. Allow about an hour. Everything runs on free plans. Follow the steps in order and do not skip one; the [settings reference](settings.md) says what each variable and Supabase setting means.

A new instance is set up once, at `/setup` ([ADR 0056](adr/0056-setup-wizard.md)): Check, Configure, then Claim. After Claim, `/setup` answers 404 to everyone.

## 1. What you need

- **Node.js 22 or later** and **git** on your computer (the Supabase CLI runs from this repository through `npx`, so nothing else is installed globally). Check with `node --version`.
- A **GitHub** account, to fork this repository.
- A **Supabase** account on the free plan (supabase.com).
- A **Vercel** account on the Hobby plan (vercel.com), signed in with your GitHub account. Or a **Netlify** account (netlify.com) instead: step 6b.
- An **SMTP provider** that can send email from an address you control, for example Brevo's free plan (brevo.com). Porchlet does not use Supabase's shared mailer. You need the provider's SMTP host, port, user, password, a sender email address the provider allows you to send from, and a sender name.
- `openssl` on your computer (to make a key). Any other way to make 64 random characters works too.

## 2. Get the code

Fork the repository on GitHub (Fork button on the Porchlet repository page), then:

```sh
git clone https://github.com/<your-github-name>/porchlet
cd porchlet
npm ci
```

## 3. Create the Supabase project

1. In the Supabase dashboard choose New project. Pick an organization, a name, a region near your users, and a database password. Save the password in your password manager; you will not need it in this guide, but you will if you ever connect to the database yourself.
2. Wait until the project is ready. Open it and note its **project reference**: the part of its dashboard URL after `/project/` (20 lowercase letters).
3. Open Project Settings, then API (the page may call the values "API Keys"). Note three values for step 6:
   - the **Project URL** (`https://<reference>.supabase.co`),
   - the **publishable key** (`sb_publishable_...`),
   - the **secret key** (`sb_secret_...`). It is a secret: never put it in the repository, a chat or the browser.

## 4. Apply the database migrations

Log the Supabase CLI in, link it to your project, and push the migrations. Log in with an access token from `supabase.com/dashboard/account/tokens` (any token works for this step), or run `npx supabase login` and follow the browser flow.

```sh
npx supabase login
npx supabase link --project-ref <reference>
npx supabase db push --remote
```

`link` asks for the database password from step 3. `db push --remote` (the CLI this repository pins, 3.7.0, pushes to the local stack unless you pass `--remote`) lists the migrations in `supabase/migrations` and asks you to confirm; answer `y`. The wizard does not apply migrations: it only checks that they are there.

## 5. Make the rate-limit key

```sh
openssl rand -base64 48
```

Copy the output (64 characters). This is `RATE_LIMIT_KEY`. Keep it in your password manager. The wizard stores only its hash in the database; if you lose it, make a new one: before Claim (step 7), set it on your host, redeploy and run Configure again; after Claim the wizard is gone, so follow [operations.md](operations.md), "Replace the rate-limit key".

## 6. Create the Vercel project and set the variables

1. In Vercel choose Add New, then Project, and import your fork of the repository. Vercel detects Next.js; leave the build and output settings as they are. The project name sets the default address `https://<project-name>.vercel.app`. Choose the name now.
2. Before you deploy, open Environment Variables and add these for **Production** (names and meanings are in [settings.md](settings.md)):

   | Name | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | the Project URL from step 3 |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | the publishable key from step 3 |
   | `SUPABASE_SECRET_KEY` | the secret key from step 3 (mark it Sensitive if Vercel offers it) |
   | `RATE_LIMIT_KEY` | the key from step 5 |
   | `SITE_URL` | `https://<project-name>.vercel.app`, or your own domain: an `https://` origin such as `https://example.com`, with no path |

   Leave `TRUSTED_PROXY_HOPS` unset: Vercel needs the default of 1.
3. Choose Deploy and wait until it finishes. Open the deployment's address.
4. If the address Vercel gave you is not the `SITE_URL` you set (for example the name was taken and Vercel added letters, or you add your own domain), change `SITE_URL` to the real address and redeploy: environment variable changes apply only to new deployments (Deployments, the three dots on the latest one, Redeploy). `SITE_URL` must be the address visitors use, because Supabase Auth's links and the invite emails are built from it.

The app answers on `/` and `/login` now, but sign-up does not work until step 7.

## 6b. Or create the Netlify project

Use this instead of step 6 to host on Netlify. Do steps 1 to 5 first, then come back to step 7.

1. In Netlify, on your team's Projects page, open **Add new project** and choose **Import an existing project**, then GitHub and your fork ([Add new project](https://docs.netlify.com/manage/projects/add-new-project/)). Netlify detects Next.js and sets up its Next.js adapter (`@netlify/plugin-nextjs`) itself ([Next.js on Netlify](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/)); leave the build settings as they are and do not pin the adapter. The Node version comes from the repository's `.nvmrc` ([ADR 0012](adr/0012-ci-pipeline.md)). The build settings are under Project configuration, Developer settings, Continuous deployment ([Build configuration](https://docs.netlify.com/build/configure-builds/overview/)). Deploy the project.
2. Choose the name: it sets the address `https://<name>.netlify.app` ([Customize project name](https://docs.netlify.com/manage/projects/customize-project-name-and-cover-image/)).
3. Open Project configuration, Environment variables, and add the same five variables as in the table in step 6 ([environment variables](https://docs.netlify.com/build/environment-variables/get-started/)), with `SITE_URL` set to `https://<name>.netlify.app` or your own domain. Mark `SUPABASE_SECRET_KEY` and `RATE_LIMIT_KEY` as **Contains secret values**. Leave `TRUSTED_PROXY_HOPS` unset: the default of 1 is right for Netlify ([ADR 0029](adr/0029-visitor-ip-and-https-behind-netlify.md), [settings.md](settings.md)).
4. A change to a variable takes effect only after a new build and deploy: on the Deploys page choose **Trigger deploy** ([Manage deploys](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/)). Do this after step 3, and again after any later change.
5. A new project may be private (visible to your team only). Under Project configuration, General, Visitor access, Project visibility, make production **Public**; Deploy Previews have their own setting ([Project visibility](https://docs.netlify.com/manage/security/secure-access-to-sites/project-visibility/)).

Differences from Vercel, measured on a `netlify.app` address ([M2.md](milestones/M2.md) section 16): Netlify sends its own `Strict-Transport-Security` value. Netlify serves files under `/_next/static/` and the favicon without running the app, so `netlify.toml` gives those paths the app's security headers ([M6.md](milestones/M6.md), #207).

In the steps below, where they name Vercel, use your Netlify project.

## 7. Run the setup wizard

Open `https://<your site>/setup`. You see three forms, Check, Configure and Claim. Each one asks for a Supabase **access token**. The token proves you control the project; it is used for that one request and never stored or logged.

**Create the token** at `supabase.com/dashboard/account/tokens` (Generate new token). Scope it to this one project if the page offers that, and give it these permissions, all with read and write: **Project Settings**, **Auth Config** and **Database**. A token that lacks one is accepted at first (Check can read the project) and then refused by Supabase with a 401 or 403; the page then says `token-permission`. Make a new token with the three permissions. Delete the token when you have finished.

**Check.** Paste the token and choose "Check access". The report lists what is in place and what is missing. Before Configure it is normal for the Auth settings and the rate-limit key to be missing. If the migrations, `SITE_URL`, `RATE_LIMIT_KEY` or `TRUSTED_PROXY_HOPS` are reported wrong, fix that first (steps 4 and 6).

**Configure.** Check your SMTP details with your mail provider first. Configure asks for all six SMTP fields, and Supabase Auth answers 500 on sign-up when the host is unreachable (wrong host or port, or a firewall), which a visitor sees as "Something went wrong". Fill in:

| Field | Value |
|---|---|
| SMTP host | your provider's SMTP host (Brevo: `smtp-relay.brevo.com`) |
| SMTP port | `587` (the usual STARTTLS port; ask your provider if unsure) |
| SMTP user | the user name for SMTP, which some providers call the login. It is often not the address you sign in to the provider with (Brevo: "Login" on the SMTP & API page, an address ending in `@smtp-brevo.com`) |
| SMTP password | your provider's SMTP password or key, not your account's password (Brevo: an SMTP key, made on the same page) |
| Sender email address | the address people see the emails come from. Your provider must have verified it as a sender; it is not the SMTP user (Brevo: Senders, Domains & Dedicated IPs; an unverified sender gets no mail delivered, measured on porchlet-test 2026-12-09, #205) |
| Sender name | for example `Porchlet` |

Paste the token and choose "Configure Supabase". It sets Supabase Auth to Porchlet's values (the table in [settings.md](settings.md)) and stores the hash of `RATE_LIMIT_KEY`. One of them is the email limit, 30 Auth emails an hour across the instance (sign-up confirmations, password resets and invitations); raise it in the Supabase dashboard under Authentication, Rate Limits if you need more, and Check still passes. Configure sets it back to 30 each time it runs, so raise it again afterwards. You can run it again at any time. Run Check again: every line except "Instance admin claimed" should say `done`.

**Sign up.** Open `https://<your site>/signup`, enter the email address that should run this instance, and send the form. Porchlet emails a confirmation link through your SMTP server. Open it, choose a password, and sign in once. This proves the mail path works. If no email arrives within a few minutes, check the provider's logs and do not go on; fix the SMTP values and run Configure again. (A sign-up before Configure shows a message that points you back to `/setup`.)

**Claim.** Back at `/setup`, in Claim, enter the same email address, paste a token and choose "Make this account the admin". Claim refuses unless the account is confirmed and Configure's values are in place. On success you land on the sign-in page with a notice that setup is complete. If you are still signed in from the step before, you land on your workspaces instead, without the notice; `/setup` answering 404 (next) says the same.

Then open `https://<your site>/setup` again: it answers 404, and will for good. (Setup never reopens from the app; [ADR 0056](adr/0056-setup-wizard.md) decision 8.)

## 8. Check the instance

1. `GET https://<your site>/api/health` answers 200 with exactly `{"status":"ok"}`:

   ```sh
   curl -i https://<your site>/api/health
   ```

2. Sign in at `https://<your site>/login` with the admin account.
3. Turn on two-factor sign-in: open Settings (link on the workspaces page), choose "Set up two-factor sign-in", scan the QR code with an authenticator app, enter the 6-digit code, then sign out and sign in again with a code. The owner of an instance should do this before inviting anyone: an owner can act only after a code.
4. Create a workspace and invite a second email address you control; the invite email should arrive and its link should open the site you set in `SITE_URL`.

## If something goes wrong

- **The build fails on Vercel.** Open the deployment's build log; the first error line says why.
- **Sign-up shows "Something went wrong" or no email arrives.** The SMTP values are wrong or the provider refused the sender. Fix them with the provider, then run Configure again; after Claim, change them in the Supabase dashboard instead ([operations.md](operations.md), "Change a setting after Claim").
- **Invite emails have no working link.** `SITE_URL` is not on the same host as Supabase Auth's site URL (Configure sets Auth's to `SITE_URL`). Correct `SITE_URL`, redeploy, run Configure again; after Claim, see [operations.md](operations.md), "Change a setting after Claim".
- **The site shows "This service is unavailable right now".** A free Supabase project that has been idle is paused; restore it in the Supabase dashboard (see [operations.md](operations.md)).
- **Upgrading later:** [operations.md](operations.md), "Upgrade".

<!--
Not run by the author of this guide; the R6 run (#206) follows it literally and records each deviation here.
Unverified:
- Supabase dashboard labels and navigation in steps 3 and 7 (Project Settings, API / API Keys, access-token page, scoped token permissions screen), and that the project ref is 20 lowercase letters.
- Step 4 end to end: `npx supabase login`, `link --project-ref`, `db push --remote` against a hosted project (the flags exist in CLI 3.7.0 per `--help`; a prompt for the database password on link and a y/n on push are assumed from the CLI's behaviour).
- Netlify UI labels and the order of step 6b (read in Netlify's docs on 2026-12-27, not run by following this guide; the Developer settings name was seen in the dashboard that day).
- Vercel UI labels (Add New, Project, Environment Variables, Redeploy), that Hobby accepts the import of a fork, and that the default address is `<project-name>.vercel.app`.
- Brevo: the sender-menu name. Measured on porchlet-test 2026-12-09 (#205): host `smtp-relay.brevo.com`, port 587, login and key from SMTP & API > SMTP keys, sender must be verified, confirmation email delivered.
- The sign-up and confirmation path through the wizard's SMTP on a hosted project (M5 #157 used Add user instead).
- The curl check of /api/health on a deployed instance.
- 2FA enrolment wording ("Set up two-factor sign-in") was read in src/app/settings/page.tsx, not run here.
-->
