# Privacy policy template for Porchlet operators

> **This is a template, not legal advice.** No lawyer has reviewed it, and the project does not plan a review while Porchlet is free and non-commercial. It is a starting point written by the Porchlet project (an MIT-licensed, self-hosted project that keeps no user data). You, the operator, run an instance and decide why and how personal data is used there, so you are normally the controller. Fill in every `[BRACKET]`, delete this box and the guidance notes in italics, check the result against the law that applies to you, and have it reviewed if you can. Facts about what Porchlet stores come from `data-inventory.md`; re-read it for your version.

---

# Privacy policy of [SERVICE NAME]

Last updated: [DATE]

## 1. Who we are

[SERVICE NAME] is run by [YOUR NAME OR BUSINESS NAME], [ADDRESS], [COUNTRY] ("we"). We are responsible for the personal data described here. Contact: [EMAIL]. [If required where you are: data protection officer or representative: NAME AND CONTACT, or "not appointed".]

[SERVICE NAME] is a private portal where we share files with our clients and our clients approve them. It runs on the open-source software Porchlet. The Porchlet project does not receive any of your data.

## 2. What we collect

- **Account data:** your email address and a password (stored only as a hash by our authentication provider). If you set up two-factor sign-in, a secret for your authenticator app.
- **Profile:** a display name, if you set one in Settings.
- **Workspace data:** workspace and project names, who belongs to which workspace and their role (owner or client).
- **Files:** the files we or you upload, their names, type, size, who uploaded them and when. The contents may include personal data, depending on what is shared.
- **Decisions:** your approval or request for changes on a file, and any comment you write.
- **Invitations:** the email address we invite, who invited it, when, and whether it was accepted.
- **Technical data:** your IP address and the time of sign-in and sign-up attempts (used to limit abuse); session data held by our authentication provider; server and host logs. [ADD anything your host or mail provider logs.]

We do not use analytics or advertising and we do not sell personal data. [CONFIRM for your instance.]

## 3. Why we use it, and on what basis

*Basis wording differs by country. The table is a placeholder for GDPR or UK GDPR style laws; replace or delete it for other regimes.*

| Purpose | Data | Legal basis [CHOOSE AND CHECK] |
|---|---|---|
| Create and run your account, sign you in | Account data, sessions | [Contract / legitimate interests] |
| Share, review and approve files with you | Files, decisions, workspace data | [Contract / legitimate interests] |
| Send invitations, confirmation and password reset emails | Email address | [Contract / legitimate interests] |
| Protect the service against guessing and abuse | IP address, attempt counts, hashed email | [Legitimate interests: security] |
| Keep records we must keep | [Invoices, correspondence] | [Legal obligation] |
| [Anything else you add] | | [BASIS] |

## 4. Who receives it (processors and recipients)

We use these providers to run the service. They process data on our instructions. [CHECK each one's terms and add the data processing agreement and the transfer mechanism that applies to you.]

- **Supabase** ([REGION OF YOUR PROJECT]): database, authentication and file storage.
- **[HOST: Vercel / Netlify]** ([REGION]): runs the website; sees visitors' IP addresses and requests.
- **[SMTP PROVIDER]** ([REGION]): sends our emails.
- **Have I Been Pwned (Pwned Passwords)** [DELETE IF YOU SET `BREACHED_PASSWORD_CHECK=off`]: when you choose a password, the first five characters of its SHA-1 hash are sent to check whether it appeared in a breach. The password, your email and your name are not sent.

Within the portal, other members of a workspace can see what the workspace holds: members see files, project names, decisions and comments, and the names of co-members; owners also see members' and invited email addresses. [ADJUST to how you use it.] We disclose data to authorities only where the law requires it. [ADD international transfer wording if a provider is outside your country.]

## 5. How long we keep it

- **Account, profile, memberships:** until you delete your account or we remove it.
- **Files and decisions:** until the file is deleted by the person who uploaded it or by us, or [YOUR RULE, e.g. "two years after the project ends"].
- **Rate-limit records (IP address, hashed email):** about one day.
- **Invitation records:** an invitation that is not accepted is deleted automatically 30 days after it expires (the software's default window; change this sentence if you change the window). An accepted invitation stays in our records unless we remove it. [STATE HOW LONG YOU KEEP ACCEPTED INVITATIONS.] If an invitation is withdrawn before it is accepted, the invitation and the account it created are removed.
- **If you were invited by email and later delete your account, the invited email address stays in our records unless we remove it.** To have it removed, ask us (section 8).
- **Invitation and upload counters:** the records that count how many invitations you sent and files you uploaded in the last hour are deleted when you delete your account.
- **When you delete your account:** your login, profile, memberships, sessions and those counters are deleted. Files you uploaded stay in the workspace marked as from "a former member", and your approvals and comments stay on the file marked the same way, unless we delete them on request. A workspace owner must delete their workspaces first; that deletes everything in them, for everyone.
- **Sign-in audit log:** [DELETE this line if your Supabase project doesn't write audit logs to the database (Authentication > Audit Logs).] The log of sign-ins and account changes keeps the email address of a deleted account until we remove it.
- **Backups and provider logs:** [STATE THE BACKUP PERIOD OF YOUR SUPABASE PLAN, HOW LONG YOU KEEP BACKUPS YOU MAKE YOURSELF, AND YOUR HOST'S LOG PERIOD].

## 6. Cookies and browser storage

We use only cookies the service needs to work, and one entry in your browser's storage (below). We do not use analytics, advertising or tracking cookies, so we do not show a consent banner. [CHECK this against the rules that apply to you.] All cookies are set by our own site, are not readable by scripts on the page, and are removed when they expire or when the action finishes.

| Cookie | Purpose | Lifetime |
|---|---|---|
| `porchlet-auth` (shown as `__Host-porchlet-auth` on https, and possibly in numbered parts) | Keeps you signed in | Up to 400 days in your browser; your session on our server ends after 12 hours, or 2 hours without activity |
| `porchlet-password-change` | Reminds us to ask you to change a weak password after sign-in | Until you change it or sign out |
| `porchlet-mfa-enrol` | Holds the secret while you set up two-factor sign-in | 10 minutes |
| `porchlet-new-invite` | Lets an owner copy a new invitation link once | 5 minutes |

Your browser also keeps one entry of ours in its local storage, `porchlet-door`: the time the opening animation last played after you signed in. It is not sent to us and stays until you clear this site's data.

[ADD any cookie or storage your host or you add. Your host may set its own; check.]

## 7. Security

Data is sent over HTTPS. Passwords are stored hashed and checked against lists of common and breached passwords. Files are in a private store that only our server reads, after checking your access. Access is limited by workspace, with database access rules and optional two-factor sign-in. Sign-in attempts are rate limited. No system is perfectly secure. If a breach affects you we will tell you and the authority where the law requires it. [ADD your own measures, for example backups and who has admin access.]

## 8. Your rights and how to use them

*For GDPR or UK GDPR style laws; adjust to yours.* You may ask us to give you access to your data, correct it, delete it, restrict or object to its use, or give you a copy in a portable format; you may withdraw consent where we rely on it. You can delete your own account in Settings (after entering your password). For anything else, or to have an invited email address removed, write to [EMAIL]. We will answer within [PERIOD, e.g. one month]. You can complain to your data protection authority: [NAME AND LINK OF AUTHORITY].

## 9. Children

[SERVICE NAME] is not meant for people under [AGE]. [ADJUST.]

## 10. Changes

We may change this policy. The date at the top shows the latest version. [DESCRIBE how you notify clients of important changes.]

## 11. Contact

[YOUR NAME OR BUSINESS], [EMAIL], [ADDRESS].
