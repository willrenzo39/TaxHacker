# Receipt capture plan

Goal: receipts that land in Gmail become AUD expenses with GST, with no typing, plus a 1 July to 30 June spending summary. This copy runs on one PC, bound to 127.0.0.1 only.

Checked against upstream main at 97f8a59 (21 Nov 2026).

## Starting point

- Gmail import over IMAP works (`lib/email-sync/*`), attachments only. The email body is parsed and dropped.
- Cron container runs `npm run email:sync` every 5 minutes (`etc/crontab`).
- AI read only runs from the browser (`POST /api/unsorted/analyze`). Saving as an expense is a second manual step (`saveFileAsTransactionAction`).
- AUD conversion happens in the browser form (`components/agents/currency-converter.tsx` -> `/api/currency`).
- VAT Rate / VAT Amount fields exist, off by default. Rename to GST in Settings.
- No tax-year report (upstream issue #44).
- Self-hosted mode has no login (`lib/auth.ts`, `proxy.ts`). Never expose port 7331.

## Running it

Use `docker-compose.build.yml` (binds 127.0.0.1, needs a DB password). Not `docker-compose.yml` (all interfaces, postgres/postgres).

`.env`: strong `POSTGRES_PASSWORD`, long random `BETTER_AUTH_SECRET` (never change it, it encrypts the IMAP password), `SELF_HOSTED_MODE=true`, AI key. The default currency is not set in `.env`: it starts as EUR, so choose AUD on the self-hosted setup form (or later in Settings) before any receipt is analysed.

## Tickets

Each ticket is one PR, merged in order.

| # | Ticket | Touches | Tests |
| --- | --- | --- | --- |
| 0 | Harden this copy | `lib/encryption.ts`, `lib/config.ts`, `.github/workflows/deploy.yml`, `build.yml` | Start fails without a real secret; recheck upstream security issues #147 #148 #186 #187 and take small tested fixes from open PRs |
| 1 | Analyse without the browser | new `lib/analyze-file.ts`, `app/api/unsorted/analyze/route.ts` calls it | unit test with a fake LLM |
| 2 | Analyse on arrival | `lib/email-sync/ingest.ts` (`runEmailSync`), sync script, per-mailbox switch | `ingest.test.ts` with fake mail + fake LLM; tokens logged |
| 3 | Save as AUD expense | new `lib/currency/rates.ts` (out of `app/api/currency/route.ts`), reuse save + duplicate check | USD converted on receipt date; duplicates and incomplete reads stay in Unsorted |
| 4 | Body-only receipts | `lib/email-sync/imap-client.ts`, `ingest.ts`, `filters.ts` sender allowlist, body to PDF via `@react-pdf/renderer` | HTML-only receipt captured; unlisted sender ignored |
| 5 | Tax-year summary | new report page + CSV, year-start setting (default 1 July), `models/transactions.ts` date filter | 30 June / 1 July in Brisbane time fall in the right year; totals by category, AUD, GST |

Rules:

- Ticket 3 auto-saves only when total, date and merchant came back and no duplicate exists; the rest stays in Unsorted, prefilled. Auto-saved expenses carry a marker for a monthly check.
- Ticket 4 runs only for listed senders, and skips the body when the same email had a receipt attachment.
- Store the exchange rate and its source on each expense.

## Security status (checked 12 Dec 2026)

Upstream issues #147 (default secret), #148 (IMAP SSRF), #186 (invoice PDF SSRF and local file read) and #187 (LLM provider test SSRF) are all still open.

- #147 is fixed here by ticket 0: no fallback secret, and the containers refuse to start without a real one.
- #148, #186 and #187 need someone who can reach the app. This copy binds 127.0.0.1 only, so they stay open but out of reach. Open upstream PRs touch them (#170 IMAP validation, #201 invoice logo source, #209 invoice actions); not merged here yet.
- Never run this copy with `docker-compose.yml` or behind a tunnel or reverse proxy.

## Open

- AI cost per receipt unknown until ticket 2 logs tokens.
- Which exchange-rate source to use for tax (RBA or current sources) is a question for the accountant.
- Docker Desktop on Windows assumed.

## Offer upstream

Ticket 5 (issue #44), tickets 1-2 as opt-in, ticket 4 with the allowlist, ticket 0's fail-fast secret.
