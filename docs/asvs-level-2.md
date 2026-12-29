# ASVS 5.0.0, Level 2: every requirement

Each Level 1 and Level 2 requirement of the [OWASP Application Security Verification Standard 5.0.0](https://github.com/OWASP/ASVS/tree/v5.0.0/5.0), and how Porchlet stands on it ([ADR 0071](adr/0071-asvs-5-level-2-list.md)). The standard's own text isn't repeated here; the numbers lead to it.

**253 requirements: 177 met, 67 not applicable, 9 accepted deviations** (2026-12-29, by Claude, from the code, the tests and measurements on the local stack; no outside assessor has checked it).

- **Met** names the check, or the part that does it. Where that is Supabase, Vercel or Netlify, it rests on their documentation and defaults, not on a test here.
- **Not applicable** says what Porchlet doesn't have.
- **Deviation**: the reason is in the ADR.
- `*.spec.ts` files are in `e2e/`, `*.test.sql` files in `supabase/tests/database/`. `security-design.md`, `operations.md` and `setup.md` are in this folder.

A change that adds a sign-in method, a kind of input, a stored secret or an outside service updates its rows.

## V1 Encoding and Sanitization

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 1.1.1 | 2 | Encoding and Sanitization Architecture | Met | Input is decoded once, by Next.js and PostgREST; text is checked after that by the database (ADR 0039) |
| 1.1.2 | 2 | Encoding and Sanitization Architecture | Met | React, PostgREST and `contentDisposition` encode at the point of use; `e2e/hostile-names.spec.ts` |
| 1.2.1 | 1 | Injection Prevention | Met | React escapes text and attributes; the file name header is encoded; `e2e/hostile-names.spec.ts` |
| 1.2.2 | 1 | Injection Prevention | Met | Addresses are built with `URL` and `URLSearchParams`; `next` accepts same-site paths only (`e2e/auth.spec.ts`) |
| 1.2.3 | 1 | Injection Prevention | Met | No script is built from data; Next.js serialises props; the CSP refuses inline scripts (`e2e/csp.spec.ts`) |
| 1.2.4 | 1 | Injection Prevention | Met | Queries go through PostgREST or fixed functions without dynamic SQL; the wizard's queries take parameters (`e2e/setup-wizard.spec.ts`) |
| 1.2.5 | 1 | Injection Prevention | Not applicable | The app starts no other program |
| 1.2.6 | 2 | Injection Prevention | Not applicable | No LDAP |
| 1.2.7 | 2 | Injection Prevention | Not applicable | No XPath or XML queries |
| 1.2.8 | 2 | Injection Prevention | Not applicable | No LaTeX |
| 1.2.9 | 2 | Injection Prevention | Met | No regular expression is built from input |
| 1.3.1 | 1 | Sanitization | Not applicable | No HTML input: every text is shown as text |
| 1.3.2 | 1 | Sanitization | Met | No `eval` or like it; the CSP refuses it in production (`e2e/csp.spec.ts`) |
| 1.3.3 | 2 | Sanitization | Met | One text rule with lengths for all typed text (ADR 0039; `100_text.test.sql`, `006_text_columns.test.sql`) |
| 1.3.4 | 2 | Sanitization | Met | SVG uploads are refused and none is shown (ADR 0034; `130_upload_limits.test.sql`) |
| 1.3.5 | 2 | Sanitization | Not applicable | No Markdown, style or template input |
| 1.3.6 | 2 | Sanitization | Met | Nobody can give the server an address to open (security-design.md, "Who the app talks to") |
| 1.3.7 | 2 | Sanitization | Not applicable | No templates built from input |
| 1.3.8 | 2 | Sanitization | Not applicable | No JNDI |
| 1.3.9 | 2 | Sanitization | Not applicable | No memcache |
| 1.3.10 | 2 | Sanitization | Met | No format string comes from input: log lines are JSON |
| 1.3.11 | 2 | Sanitization | Met | Supabase Auth builds the emails; an address passes its check and the text rule, which refuses line breaks (`110_name_text_rule.test.sql`) |
| 1.4.1 | 2 | Memory, String, and Unmanaged Code | Not applicable | JavaScript and SQL only, both memory-safe |
| 1.4.2 | 2 | Memory, String, and Unmanaged Code | Met | Sizes and counts have range checks in the database (`130_upload_limits.test.sql`) |
| 1.4.3 | 2 | Memory, String, and Unmanaged Code | Not applicable | Memory is managed by the runtime |
| 1.5.1 | 1 | Safe Deserialization | Not applicable | No XML is read |
| 1.5.2 | 2 | Safe Deserialization | Met | Only JSON is read, and each field's type is checked before use |

## V2 Validation and Business Logic

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 2.1.1 | 1 | Validation and Business Logic Documentation | Met | security-design.md, "Input rules and limits" |
| 2.1.2 | 2 | Validation and Business Logic Documentation | Met | Same section, "Combined rules" |
| 2.1.3 | 2 | Validation and Business Logic Documentation | Met | Same section, the limits table |
| 2.2.1 | 1 | Input Validation | Met | Checks in tables and functions; pgTAP `100_text`, `110_name_text_rule`, `130_upload_limits` |
| 2.2.2 | 1 | Input Validation | Met | The database checks everything again (ADR 0004); `005_policy_matrix.test.sql` |
| 2.2.3 | 2 | Input Validation | Met | Composite keys and function checks; `120_files.test.sql`, `150_approvals.test.sql` |
| 2.3.1 | 1 | Business Logic Security | Met | Files, invitations and setup move through states the database checks; `140_file_deletes.test.sql`, `050_invitations.test.sql`, `200_setup.test.sql` |
| 2.3.2 | 2 | Business Logic Security | Met | `130_upload_limits.test.sql`, `050_invitations.test.sql`, `e2e/rate-limit.spec.ts` |
| 2.3.3 | 2 | Business Logic Security | Met | Each action is one function, so one transaction; file bytes and row follow the state steps of ADR 0036 (`e2e/store-failure.spec.ts`) |
| 2.3.4 | 2 | Business Logic Security | Met | Row locks; the race matrix (ADR 0044, `scripts/ci/db-race-check.sh`) |
| 2.4.1 | 2 | Anti-automation | Met | The limits table in security-design.md; `e2e/rate-limit.spec.ts`, `e2e/invite-cap.spec.ts`, `e2e/upload-limits.spec.ts` |

## V3 Web Frontend Security

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 3.2.1 | 1 | Unintended Content Interpretation | Met | Downloads are attachments with `nosniff` and a sandbox policy (`e2e/files.spec.ts`) |
| 3.2.2 | 1 | Unintended Content Interpretation | Met | React text only, no `dangerouslySetInnerHTML` |
| 3.3.1 | 1 | Cookie Setup | Met | `Secure` and `__Host-` over HTTPS (`e2e/auth.spec.ts`) |
| 3.3.2 | 2 | Cookie Setup | Met | `Lax` for the session, `Strict` for the short-lived ones (ADR 0014, ADR 0054) |
| 3.3.3 | 2 | Cookie Setup | Met | `e2e/auth.spec.ts` |
| 3.3.4 | 2 | Cookie Setup | Met | All `HttpOnly` (`e2e/auth.spec.ts`) |
| 3.4.1 | 1 | Browser Security Mechanism Headers | Met | 2 years with subdomains (`e2e/headers.spec.ts`) |
| 3.4.2 | 1 | Browser Security Mechanism Headers | Met | No CORS header is sent, so no other origin can read an answer |
| 3.4.3 | 2 | Browser Security Mechanism Headers | Met | A nonce policy on every page (`e2e/csp.spec.ts`) |
| 3.4.4 | 2 | Browser Security Mechanism Headers | Met | `e2e/headers.spec.ts` |
| 3.4.5 | 2 | Browser Security Mechanism Headers | Met | `same-origin` (ADR 0013; `e2e/headers.spec.ts`) |
| 3.4.6 | 2 | Browser Security Mechanism Headers | Met | `frame-ancestors 'none'` on every answer (`e2e/headers.spec.ts`) |
| 3.5.1 | 1 | Browser Origin Separation | Met | Next.js compares `Origin` with `Host` on every action (`e2e/host-headers.spec.ts`) |
| 3.5.2 | 1 | Browser Origin Separation | Met | Nothing relies on a CORS preflight; the check in 3.5.1 covers form posts |
| 3.5.3 | 1 | Browser Origin Separation | Met | Every change is a `POST`; opening an emailed link changes nothing (`e2e/auth.spec.ts`) |
| 3.5.4 | 2 | Browser Origin Separation | Met | One application per host name; setup.md gives each instance its own |
| 3.5.5 | 2 | Browser Origin Separation | Not applicable | No `postMessage` |
| 3.7.1 | 2 | Other Browser Security Considerations | Met | HTML, CSS and JavaScript only |
| 3.7.2 | 2 | Other Browser Security Considerations | Met | Redirects go to the app's own pages only (`e2e/auth.spec.ts`) |

## V4 API and Web Service

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 4.1.1 | 1 | Generic Web Service Security | Met | Pages and texts say `charset=utf-8`; a download carries its checked type (`e2e/files.spec.ts`) |
| 4.1.2 | 2 | Generic Web Service Security | Met | The host redirects pages to HTTPS; the app calls Supabase over HTTPS and refuses redirects (`e2e/outgoing-requests.spec.ts`) |
| 4.1.3 | 2 | Generic Web Service Security | Met | The visitor's address is counted from the trusted end of `X-Forwarded-For` and signed (ADR 0029; `e2e/host-headers.spec.ts`) |
| 4.2.1 | 2 | HTTP Message Structure Validation | Met | Message framing is the host's and Node.js's; the app parses none |
| 4.3.1 | 2 | GraphQL | Not applicable | No GraphQL: `pg_graphql` is not installed |
| 4.3.2 | 2 | GraphQL | Not applicable | As 4.3.1 |
| 4.4.1 | 1 | WebSocket | Not applicable | No WebSocket: Realtime is not used |
| 4.4.2 | 2 | WebSocket | Not applicable | As 4.4.1 |
| 4.4.3 | 2 | WebSocket | Not applicable | As 4.4.1 |
| 4.4.4 | 2 | WebSocket | Not applicable | As 4.4.1 |

## V5 File Handling

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 5.1.1 | 2 | File Handling Documentation | Met | ADR 0034 and security-design.md; archives are never unpacked |
| 5.2.1 | 1 | File Upload and Content | Met | 4 MiB a file (`130_upload_limits.test.sql`, `e2e/upload-limits.spec.ts`) |
| 5.2.2 | 1 | File Upload and Content | Deviation | Only the declared type is checked, not the name's ending or the content (ADR 0034, ADR 0071) |
| 5.2.3 | 2 | File Upload and Content | Not applicable | No archive is opened |
| 5.3.1 | 1 | File Storage | Met | Files are in a private bucket and never run (`120_files.test.sql`) |
| 5.3.2 | 1 | File Storage | Met | Paths are made from ids by the database (`120_files.test.sql`) |
| 5.4.1 | 2 | File Download | Met | The name comes from the row, in `Content-Disposition` (`e2e/hostile-names.spec.ts`) |
| 5.4.2 | 2 | File Download | Met | RFC 6266 encoding (`e2e/hostile-names.spec.ts`) |
| 5.4.3 | 2 | File Download | Deviation | No malware scan (ADR 0071) |

## V6 Authentication

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 6.1.1 | 1 | Authentication Documentation | Met | security-design.md, "Ways to sign in" and the limits; ADR 0015 |
| 6.1.2 | 2 | Authentication Documentation | Met | ADR 0070 |
| 6.1.3 | 2 | Authentication Documentation | Met | security-design.md, "Ways to sign in" |
| 6.2.1 | 1 | Password Security | Met | 12 characters (`e2e/password-length-12.spec.ts`) |
| 6.2.2 | 1 | Password Security | Met | `e2e/password-change.spec.ts` |
| 6.2.3 | 1 | Password Security | Met | ADR 0023; `e2e/password-change.spec.ts` |
| 6.2.4 | 1 | Password Security | Met | 13,929 common passwords, 6,000 of them with 12 characters or more (`e2e/password-words.spec.ts`) |
| 6.2.5 | 1 | Password Security | Met | No composition rules (`e2e/passwords.spec.ts`) |
| 6.2.6 | 1 | Password Security | Met | `type="password"` on every password field |
| 6.2.7 | 1 | Password Security | Met | Nothing blocks pasting; fields name their purpose with `autocomplete` |
| 6.2.8 | 1 | Password Security | Met | Sent as typed; over 72 bytes is refused, not cut (ADR 0021) |
| 6.2.9 | 2 | Password Security | Met | Up to 72 bytes: at least 64 characters without accents or emoji (ADR 0021) |
| 6.2.10 | 2 | Password Security | Met | No forced rotation |
| 6.2.11 | 2 | Password Security | Met | `e2e/password-words.spec.ts` |
| 6.2.12 | 2 | Password Security | Met | ADR 0019; `e2e/passwords.spec.ts` |
| 6.3.1 | 1 | General Authentication Security | Met | `e2e/rate-limit.spec.ts`, `e2e/mfa-challenge.spec.ts` |
| 6.3.2 | 1 | General Authentication Security | Met | A new instance has no account; the first admin is claimed once (`200_setup.test.sql`) |
| 6.3.3 | 2 | General Authentication Security | Deviation | Owners need a second factor to change anything; for clients it is optional (ADR 0050, ADR 0071) |
| 6.3.4 | 2 | General Authentication Security | Met | Every way in passes the same proxy, rules and database checks (`e2e/mfa-challenge.spec.ts`, `175_aal_catalog.test.sql`) |
| 6.4.1 | 1 | Authentication Factor Lifecycle and Recovery | Met | No initial passwords; links hold a random one-use code for 10 minutes (`e2e/auth.spec.ts`) |
| 6.4.2 | 1 | Authentication Factor Lifecycle and Recovery | Met | None exist |
| 6.4.3 | 2 | Authentication Factor Lifecycle and Recovery | Met | A reset link still meets the second factor (`e2e/mfa-challenge.spec.ts`) |
| 6.4.4 | 2 | Authentication Factor Lifecycle and Recovery | Met | The operator checks who is asking before the reset (operations.md; `test-reset-2fa.sh`) |
| 6.5.1 | 2 | General Multi-factor authentication requirements | Met | A used code is refused (ADR 0053; `e2e/mfa-challenge.spec.ts`) |
| 6.5.2 | 2 | General Multi-factor authentication requirements | Not applicable | No recovery codes |
| 6.5.3 | 2 | General Multi-factor authentication requirements | Met | Supabase Auth makes them with the system's secure generator |
| 6.5.4 | 2 | General Multi-factor authentication requirements | Met | Emailed codes have 6 digits, about 20 bits |
| 6.5.5 | 2 | General Multi-factor authentication requirements | Deviation | Emailed codes last 10 minutes; authenticator codes about 90 seconds, not 30 (ADR 0053, ADR 0071) |
| 6.6.1 | 2 | Out-of-Band authentication mechanisms | Not applicable | No phone or text message codes |
| 6.6.2 | 2 | Out-of-Band authentication mechanisms | Met | A code belongs to one address and one request, and a new request replaces it (Supabase Auth) |
| 6.6.3 | 2 | Out-of-Band authentication mechanisms | Met | 20 tries in 10 minutes per visitor (`e2e/rate-limit.spec.ts`), and Supabase Auth's own limit |
| 6.8.1 | 2 | Authentication with an Identity Provider | Not applicable | No identity provider other than the project's own Supabase Auth |
| 6.8.2 | 2 | Authentication with an Identity Provider | Met | The app checks each session token's signature (`getClaims`, ADR 0014); no SAML |
| 6.8.3 | 2 | Authentication with an Identity Provider | Not applicable | No SAML |
| 6.8.4 | 2 | Authentication with an Identity Provider | Met | The database reads the token's assurance level (`170_aal.test.sql`) |

## V7 Session Management

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 7.1.1 | 2 | Session Management Documentation | Met | ADR 0020, ADR 0062 |
| 7.1.2 | 2 | Session Management Documentation | Met | security-design.md, "Sessions" |
| 7.1.3 | 2 | Session Management Documentation | Not applicable | No federated sign-in |
| 7.2.1 | 1 | Fundamental Session Management Security | Met | The proxy, the server and the database check it; the browser can't read it |
| 7.2.2 | 1 | Fundamental Session Management Security | Met | Supabase Auth makes one per sign-in |
| 7.2.3 | 1 | Fundamental Session Management Security | Not applicable | Session tokens are signed, not reference tokens. Refresh tokens, which are, come from Supabase Auth |
| 7.2.4 | 1 | Fundamental Session Management Security | Met | Every sign-in makes a new session, and the second factor a new token |
| 7.3.1 | 2 | Session Timeout | Met | 1 to 2 hours (`030_session_limits.test.sql`, `scripts/ci/session-limit-check.sh`) |
| 7.3.2 | 2 | Session Timeout | Met | 12 hours, up to 13 with the last token (ADR 0062; `214_session_lifetime_12h.test.sql`) |
| 7.4.1 | 1 | Session Termination | Met | An ended session reads nothing (ADR 0069; `e2e/account-sessions.spec.ts`) |
| 7.4.2 | 1 | Session Termination | Met | `e2e/delete-account.spec.ts` |
| 7.4.3 | 2 | Session Termination | Met | A password change ends the others; after an authenticator change `/settings` offers it (`e2e/account-sessions.spec.ts`) |
| 7.4.4 | 2 | Session Termination | Met | `e2e/error-pages.spec.ts` |
| 7.4.5 | 2 | Session Termination | Met | operations.md, "End sessions" |
| 7.5.1 | 2 | Defenses Against Session Abuse | Met | The database wants a password or code check first (ADR 0072; `e2e/identity-checks.spec.ts`); an email address changes only after a click in both mailboxes |
| 7.5.2 | 2 | Defenses Against Session Abuse | Deviation | Partly met: the settings page lists the sessions, and ending others there needs a password check (ADR 0069, ADR 0071, ADR 0072; `e2e/account-sessions.spec.ts`) |
| 7.6.1 | 2 | Federated Re-authentication | Not applicable | No federated sign-in |
| 7.6.2 | 2 | Federated Re-authentication | Met | A session starts only from a form post |

## V8 Authorization

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 8.1.1 | 1 | Authorization Documentation | Met | security-design.md, "Who may do what" |
| 8.1.2 | 2 | Authorization Documentation | Met | Same section, "Fields" |
| 8.2.1 | 1 | General Authorization Design | Met | `175_aal_catalog.test.sql`, `040_workspaces.test.sql` |
| 8.2.2 | 1 | General Authorization Design | Met | `005_policy_matrix.test.sql` |
| 8.2.3 | 2 | General Authorization Design | Met | Column grants (`010_profiles`, `040_workspaces`, `120_files`) |
| 8.3.1 | 1 | Operation Level Authorization | Met | The database decides (ADR 0004) |
| 8.4.1 | 2 | Other Authorization Considerations | Met | Composite keys and membership policies (`005_policy_matrix.test.sql`) |

## V9 Self-contained Tokens

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 9.1.1 | 1 | Token source and integrity | Met | `getClaims` in the proxy, PostgREST for the database |
| 9.1.2 | 1 | Token source and integrity | Met | Supabase fixes the algorithm per key; the client library takes only the published keys |
| 9.1.3 | 1 | Token source and integrity | Met | Keys come from the project's own address |
| 9.2.1 | 1 | Token content | Met | `e2e/auth.spec.ts` (expired token) |
| 9.2.2 | 2 | Token content | Met | Supabase makes one kind of access token, with its role inside |
| 9.2.3 | 2 | Token content | Met | Tokens are signed with the project's own key, so another project's token fails |
| 9.2.4 | 2 | Token content | Met | As 9.2.3: one project, one audience |

## V10 OAuth and OIDC

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 10.1.1 | 2 | Generic OAuth and OIDC Security | Met | Tokens stay on the server and in `HttpOnly` cookies |
| 10.1.2 | 2 | Generic OAuth and OIDC Security | Not applicable | No OAuth or OIDC flow |
| 10.2.1 | 2 | OAuth Client | Not applicable | No OAuth client |
| 10.2.2 | 2 | OAuth Client | Not applicable | No OAuth client |
| 10.3.1 | 2 | OAuth Resource Server | Not applicable | No OAuth resource server; session tokens are under 9.2.3 |
| 10.3.2 | 2 | OAuth Resource Server | Not applicable | As 10.3.1 |
| 10.3.3 | 2 | OAuth Resource Server | Not applicable | As 10.3.1 |
| 10.3.4 | 2 | OAuth Resource Server | Not applicable | As 10.3.1 |
| 10.4.1 | 1 | OAuth Authorization Server | Not applicable | No OAuth authorization server: Supabase Auth's is off |
| 10.4.2 | 1 | OAuth Authorization Server | Not applicable | As 10.4.1 |
| 10.4.3 | 1 | OAuth Authorization Server | Not applicable | As 10.4.1 |
| 10.4.4 | 1 | OAuth Authorization Server | Not applicable | As 10.4.1 |
| 10.4.5 | 1 | OAuth Authorization Server | Not applicable | As 10.4.1 |
| 10.4.6 | 2 | OAuth Authorization Server | Not applicable | As 10.4.1 |
| 10.4.7 | 2 | OAuth Authorization Server | Not applicable | As 10.4.1 |
| 10.4.8 | 2 | OAuth Authorization Server | Not applicable | As 10.4.1 |
| 10.4.9 | 2 | OAuth Authorization Server | Not applicable | As 10.4.1 |
| 10.4.10 | 2 | OAuth Authorization Server | Not applicable | As 10.4.1 |
| 10.4.11 | 2 | OAuth Authorization Server | Not applicable | As 10.4.1 |
| 10.5.1 | 2 | OIDC Client | Not applicable | No OIDC client |
| 10.5.2 | 2 | OIDC Client | Not applicable | As 10.5.1 |
| 10.5.3 | 2 | OIDC Client | Not applicable | As 10.5.1 |
| 10.5.4 | 2 | OIDC Client | Not applicable | As 10.5.1 |
| 10.5.5 | 2 | OIDC Client | Not applicable | As 10.5.1 |
| 10.6.1 | 2 | OpenID Provider | Not applicable | No OpenID provider |
| 10.6.2 | 2 | OpenID Provider | Not applicable | As 10.6.1 |
| 10.7.1 | 2 | Consent Management | Not applicable | No consent screens |
| 10.7.2 | 2 | Consent Management | Not applicable | As 10.7.1 |
| 10.7.3 | 2 | Consent Management | Not applicable | As 10.7.1 |

## V11 Cryptography

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 11.1.1 | 2 | Cryptographic Inventory and Documentation | Met | security-design.md, "Keys and algorithms" |
| 11.1.2 | 2 | Cryptographic Inventory and Documentation | Met | Same section |
| 11.2.1 | 2 | Secure Cryptography Implementation | Met | Node.js, Web Crypto, PostgreSQL and Supabase Auth |
| 11.2.2 | 2 | Secure Cryptography Implementation | Met | Keys are settings; algorithms belong to replaceable components. The two hashes in the database change by migration |
| 11.2.3 | 2 | Secure Cryptography Implementation | Met | SHA-256, ES256, 256-bit keys; emailed codes are under 6.5.4 |
| 11.3.1 | 1 | Encryption Algorithms | Not applicable | Porchlet encrypts nothing itself |
| 11.3.2 | 1 | Encryption Algorithms | Not applicable | As 11.3.1; TLS and disk encryption are the hosts' |
| 11.3.3 | 2 | Encryption Algorithms | Not applicable | As 11.3.1 |
| 11.4.1 | 1 | Hashing and Hash-based Functions | Met | SHA-256. SHA-1 only where a fixed outside format needs it (security-design.md) |
| 11.4.2 | 2 | Hashing and Hash-based Functions | Met | bcrypt, cost 10, in Supabase Auth |
| 11.4.3 | 2 | Hashing and Hash-based Functions | Met | SHA-256 |
| 11.4.4 | 2 | Hashing and Hash-based Functions | Not applicable | No key is made from a password |
| 11.5.1 | 2 | Random Values | Met | Invitation tokens 256 bits, page nonces 128 bits; emailed codes follow 6.5.4 |
| 11.6.1 | 2 | Public Key Cryptography | Met | Supabase Auth's ES256 keys |

## V12 Secure Communication

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 12.1.1 | 1 | General TLS Security Guidance | Met | The host and Supabase; TLS 1.2 or later |
| 12.1.2 | 2 | General TLS Security Guidance | Met | As 12.1.1 |
| 12.1.3 | 2 | General TLS Security Guidance | Not applicable | No client certificates |
| 12.2.1 | 1 | HTTPS Communication with External Facing Services | Met | The host serves HTTPS and HSTS keeps browsers on it |
| 12.2.2 | 1 | HTTPS Communication with External Facing Services | Met | The host's and Supabase's certificates |
| 12.3.1 | 2 | General Service to Service Communication Security | Met | Supabase and the password lookup are called over HTTPS; the operator's database connection is TLS |
| 12.3.2 | 2 | General Service to Service Communication Security | Met | Node.js checks certificates, and nothing turns that off |
| 12.3.3 | 2 | General Service to Service Communication Security | Met | As 12.3.1 |
| 12.3.4 | 2 | General Service to Service Communication Security | Met | Public certificates only |

## V13 Configuration

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 13.1.1 | 2 | Configuration Documentation | Met | security-design.md, "Who the app talks to" |
| 13.2.1 | 2 | Backend Communication Configuration | Met | Visitor's token or secret key on each call; `RATE_LIMIT_KEY` for the counters |
| 13.2.2 | 2 | Backend Communication Configuration | Met | Visitors' calls run as the visitor; `service_role` holds only named rights (`269_service_role_rights.test.sql`) |
| 13.2.3 | 2 | Backend Communication Configuration | Met | Every key is made per project |
| 13.2.4 | 2 | Backend Communication Configuration | Met | Addresses are fixed in code or settings, and redirects refused (`e2e/outgoing-requests.spec.ts`) |
| 13.2.5 | 2 | Backend Communication Configuration | Met | As 13.2.4 |
| 13.3.1 | 2 | Secret Management | Deviation | Secrets are in the host's environment variables, not a separate vault (ADR 0071) |
| 13.3.2 | 2 | Secret Management | Met | One file reads the secret key (`scripts/ci/check-secret-key-use.sh`) |
| 13.4.1 | 1 | Unintended Information Leakage | Met | The build has no `.git` folder (ADR 0059) |
| 13.4.2 | 2 | Unintended Information Leakage | Met | Production build only; errors show no cause (`e2e/error-pages.spec.ts`) |
| 13.4.3 | 2 | Unintended Information Leakage | Met | Next.js lists no folders |
| 13.4.4 | 2 | Unintended Information Leakage | Met | `TRACE` is not answered with the request (measured on `next start`: 500, no echo) |
| 13.4.5 | 2 | Unintended Information Leakage | Met | `/api/health` is the only one, and says one word (`e2e/health.spec.ts`) |

## V14 Data Protection

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 14.1.1 | 2 | Data Protection Documentation | Met | security-design.md, "Data and how it is protected"; data-inventory.md |
| 14.1.2 | 2 | Data Protection Documentation | Met | Same section |
| 14.2.1 | 1 | General Data Protection | Deviation | Emailed links carry a one-use code in the address (ADR 0071) |
| 14.2.2 | 2 | General Data Protection | Met | Pages with data are not cached on the server (`Cache-Control: private, no-store`) |
| 14.2.3 | 2 | General Data Protection | Met | No trackers; the CSP allows no other site |
| 14.2.4 | 2 | General Data Protection | Met | The checks named in this list for 7, 8, 12 and 16 |
| 14.3.1 | 1 | Client-side Data Protection | Met | Log-out loads a new page, and Back asks to sign in (`e2e/log-out-back.spec.ts`) |
| 14.3.2 | 2 | Client-side Data Protection | Met | `no-store` on pages and downloads (`e2e/files.spec.ts`) |
| 14.3.3 | 2 | Client-side Data Protection | Deviation | Two short-lived cookies hold a secret besides the session (ADR 0071) |

## V15 Secure Coding and Architecture

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 15.1.1 | 1 | Secure Coding and Architecture Documentation | Met | security-design.md, "Dependencies" |
| 15.1.2 | 2 | Secure Coding and Architecture Documentation | Met | The SBOM of each release; exact versions and checksums in the lock file (ADR 0059) |
| 15.1.3 | 2 | Secure Coding and Architecture Documentation | Met | security-design.md, "Work that costs the server most" |
| 15.2.1 | 1 | Security Architecture and Dependencies | Met | npm audit and OSV-Scanner on every PR, Dependabot alerts in between; time frames in security-design.md |
| 15.2.2 | 2 | Security Architecture and Dependencies | Met | Same section as 15.1.3 |
| 15.2.3 | 2 | Security Architecture and Dependencies | Met | The release holds only what production needs (ADR 0059); setup locks (`e2e/setup-wizard.spec.ts`) |
| 15.3.1 | 1 | Defensive Coding | Met | Queries name their columns; client pages never get an email address (`040_workspaces.test.sql`) |
| 15.3.2 | 2 | Defensive Coding | Met | `e2e/outgoing-requests.spec.ts` |
| 15.3.3 | 2 | Defensive Coding | Met | Actions read named fields, and column grants stop the rest (`010_profiles`, `120_files`) |
| 15.3.4 | 2 | Defensive Coding | Met | ADR 0029; `e2e/host-headers.spec.ts` |
| 15.3.5 | 2 | Defensive Coding | Met | TypeScript in strict mode, `===` only (ESLint `eqeqeq`), typed function arguments in SQL |
| 15.3.6 | 2 | Defensive Coding | Met | No object is filled with keys from input |
| 15.3.7 | 2 | Defensive Coding | Met | Each value is read from one named source, and a repeated one is not joined |

## V16 Security Logging and Error Handling

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 16.1.1 | 2 | Security Logging Documentation | Met | operations.md, "Logs" |
| 16.2.1 | 2 | General Logging | Met | ADR 0070; `e2e/security-log.spec.ts` |
| 16.2.2 | 2 | General Logging | Met | UTC times from the hosts' clocks |
| 16.2.3 | 2 | General Logging | Met | Standard output only |
| 16.2.4 | 2 | General Logging | Met | One JSON object per line |
| 16.2.5 | 2 | General Logging | Met | The log's type has no field for free text (ADR 0070) |
| 16.3.1 | 2 | Security Events | Met | `e2e/security-log.spec.ts` |
| 16.3.2 | 2 | Security Events | Met | `e2e/security-log.spec.ts` |
| 16.3.3 | 2 | Security Events | Met | `e2e/security-log.spec.ts` |
| 16.3.4 | 2 | Security Events | Met | `supabase unavailable:` and error-code lines (ADR 0058) |
| 16.4.1 | 2 | Log Protection | Met | JSON escapes line breaks |
| 16.4.2 | 2 | Log Protection | Met | Only people in the host's project can read the log, and the app can't change it |
| 16.4.3 | 2 | Log Protection | Deviation | The host's log is apart from the app, but alerts and a longer copy are the operator's choice (ADR 0070, ADR 0071) |
| 16.5.1 | 2 | Error Handling | Met | `e2e/db-error-keys.spec.ts`, `e2e/error-pages.spec.ts` |
| 16.5.2 | 2 | Error Handling | Met | 503 page (`e2e/unavailable.spec.ts`) |
| 16.5.3 | 2 | Error Handling | Met | `e2e/mfa-fail-closed.spec.ts`, `e2e/rate-limit.spec.ts` |

## V17 WebRTC

| No. | Level | Part | State | How |
|---|---|---|---|---|
| 17.1.1 | 2 | TURN Server | Not applicable | No WebRTC |
| 17.2.1 | 2 | Media | Not applicable | As 17.1.1 |
| 17.2.2 | 2 | Media | Not applicable | As 17.1.1 |
| 17.2.3 | 2 | Media | Not applicable | As 17.1.1 |
| 17.2.4 | 2 | Media | Not applicable | As 17.1.1 |
| 17.3.1 | 2 | Signaling | Not applicable | As 17.1.1 |
| 17.3.2 | 2 | Signaling | Not applicable | As 17.1.1 |
