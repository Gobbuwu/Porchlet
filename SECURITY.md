# Security policy

## Report a vulnerability

Report it privately through GitHub: <https://github.com/Gobbuwu/porchlet/security/advisories/new> (private vulnerability reporting is enabled on this repository). Please do not open a public issue, pull request or discussion for a vulnerability, and do not include it in a commit message.

Useful in a report: what you found, the version or commit, the steps to reproduce it on a local or throwaway instance, and what an attacker gains.

## What to expect

- **Acknowledgement and triage within 7 days.** You get a reply on the advisory saying whether we accept the report as a vulnerability and how severe we rate it.
- We keep you informed while we fix it, and credit you in the advisory if you want that.
- **Coordinated disclosure, 90 days by default.** We publish the advisory and the fix together, no later than 90 days after your report. If a fix needs longer, or is ready sooner, we agree the date with you. Please do not disclose before then.

## Supported versions

Fixes go into the latest 0.x release only. Run the latest release; older 0.x releases do not get fixes.

## Scope

In scope: the code and configuration in this repository (`Gobbuwu/porchlet`): the app, the database migrations and policies, the scripts, and the CI and release workflows.

Out of scope:

- SiegeKit, the security testing tool used against Porchlet, is a separate project with its own repository.
- An operator's own Supabase project, hosting account, SMTP provider, domain and settings. If the setup guide or a default leads operators to an unsafe configuration, that is in scope; a mistake in one operator's own setup is not.
- Findings that need access to an operator's secrets or admin accounts to begin with, and denial of service by sheer traffic volume.
- Social engineering, physical attacks, and testing against instances you do not own.

## Good-faith research

*Pending legal review: the wording of this section has not yet been reviewed by a lawyer.*

We will not take legal action against, or ask anyone to take action against, research that follows this policy: you test only against your own instance or a throwaway project (never other people's data), you stop when you reach personal data and report what you found, you do not degrade the service for others, and you give us the disclosure time above. This is the intent of the maintainers; it does not bind your host, your provider or anyone else.
