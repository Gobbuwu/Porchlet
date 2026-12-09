# Definition of done for 1.0

Porchlet 1.0 is done when all of these hold. Each item is checked and recorded in a milestone doc.

1. Every functional requirement in [requirements.md](requirements.md) works on Vercel and Netlify, on Chromium, Firefox and WebKit.
2. Every RLS and storage policy has a passing pgTAP test, and the count cross-check (tables in `pg_tables` vs tables covered by tests) matches.
3. Every threat in [security-mapping.md](security-mapping.md) has its check run with the expected result.
4. A fresh deploy made only by following the setup guide passes CI and the full SiegeKit run.
5. No open high or critical findings from code scanning, dependency scanning, Supabase's security advisor or SiegeKit, and every lower finding is triaged. The advisor is read at every milestone check and its triage recorded in that milestone's record.
6. Every item marked unverified is verified or moved to a named, accepted gap.
7. ADRs, milestone docs, the settings doc, SECURITY.md, the legal files and the privacy policy template are in place, and a lawyer has reviewed them.
8. The release has an SBOM, checksums, a signature or build attestation, and archived build inputs.

v0.1.0, the first public pre-release at the end of M6, must meet items 1-4 and 7, except the lawyer review, which is a named gap of v0.1.0 (Gobbu, 2026-12-09; ADR 0060) and stays required for 1.0.
