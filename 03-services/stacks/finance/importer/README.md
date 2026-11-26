# Finance bank importer

Drag-and-drop web importer that turns bank CSV statements into Actual Budget
transactions while preventing the same bank row from being imported twice.

The importer is part of the `finance` stack. It runs as a separate container,
talks to `actual_server` over the compose network, and stores only duplicate
protection state in the `finance_import_state` volume.

## What it does

- Accepts multiple `.csv` files.
- Extracts the account IBAN and statement date from each filename.
- Parses the bank-specific CSV format from a JSON profile.
- Shows a preview with new/already-imported rows.
- Lets you map an unseen IBAN to an existing Actual account.
- Imports transaction rows into Actual.
- Keeps a SQLite ledger of imported statement and row fingerprints.
- Re-importing the same file or overlapping statement ranges adds only the rows
  that are not already present.

## Required secrets

All runtime secrets live in Vaultwarden in the `finance` Collection. Each env
var is a Login item where **Username** is the env var name and **Password** is
the value.

| Env var | Required | Notes |
|---|---|---|
| `ACTUAL_BUDGET_SYNC_ID` | yes | Actual budget sync id. Use the `groupId`, not the `cloudFileId`. `auto` works only when exactly one remote budget exists. |
| `ACTUAL_SERVER_PASSWORD` | one of | Password for the Actual server login. |
| `ACTUAL_SESSION_TOKEN` | one of | Alternative to the password. |
| `ACTUAL_E2E_PASSWORD` | if encrypted | Actual end-to-end encryption password. |
| `HMAC_PEPPER` | yes | Long random secret used for all fingerprints. Rotating it invalidates the dedupe ledger and account mappings. |
| `SESSION_SECRET` | yes | Long random secret used to sign importer session cookies. |
| `APP_PASSWORD_HASH` | one of | Preferred importer login secret. Generate with `npm run hash-password -- '...'` inside the image or a Node 22 environment. |
| `APP_PASSWORD` | one of | Plain-text alternative for throwaway testing. Do not use in production. |
| `COOKIE_SECURE` | no | Defaults to `true`. Keep `true` behind Caddy HTTPS. Set `false` only for direct local HTTP testing. |
| `IMPORTER_LOG_LEVEL` | no | Defaults to `info`. |

Generate a password hash:

```bash
cd 03-services/stacks/finance/importer
docker build -t finance-bank-importer:test .
docker run --rm finance-bank-importer:test npm run hash-password -- 'your-long-password'
# scrypt$...
```

The deploy script escapes `$` as `$$` when writing `secrets.env`, so the
`scrypt$...` value works through Docker Compose.

## Deploy

Never run `deploy.sh` directly; use the wrapper:

```bash
./run-docker.sh services deploy finance
```

The normal `all` flow also deploys it after `vaultwarden` and `actual_server`.
The stack uses `docker compose up -d --build`, so importer changes are rebuilt
on each deploy.

Caddy exposes the importer at:

```text
https://import-finance.homelab.548796327.xyz
```

The container port is bound to `127.0.0.1:8088`.

## Bank profile

The production profile is `config/bank-profile.json`. It is intentionally a
generic German-bank guess. **Verify it against a real statement before relying
on it.**

Key settings:

- `filenameRegexes`: named groups `iban` and `date`.
- `filenameDateFormat`: array of possible date formats in filenames.
- `preambleLines`: number of lines before the CSV header. The current bank
  format uses `13`.
- `delimiter`: normally `;`.
- `columns`: each field can be a string or an array of accepted header names.
  Matching is case-insensitive and trims whitespace.
- `dateFormat`: string or array of formats.
- `amount.decimalSeparator` / `amount.thousandsSeparator` / `amount.flip`.
- `defaultCleared`: value used for Actual's cleared flag.
- `requireCurrencyMatch`: reject rows whose currency differs from `currency`.

To adapt to another bank, change the profile, then redeploy the stack. No code
change is needed for different column names, date formats, or amount formats.

## Duplicate protection

Rows with a bank reference get a stable HMAC-based `importedId` derived from the
account id and normalized reference. Rows without a reference get a fingerprint
derived from normalized date, amount, payee, and memo, with an occurrence
counter for genuinely identical rows in the same statement.

The importer also:

- checks the existing Actual transactions before planning,
- removes duplicates introduced by overlapping files in one batch,
- records imported statement and row fingerprints in SQLite,
- passes `reimportDeleted: false` to Actual.

The ledger is the source of truth for "already imported". Keep the
`finance_import_state` volume when deleting/redeploying the stack.

## Backup and restore

`finance_import_state` is included in the standard volume backup. The backup
config restores it as uid/gid `1000`, matching the Node user in the image.

The downloaded Actual budget is cached in `/tmp/actual-cache`, outside the
backed-up volume. The importer checkpoints SQLite after each successful import,
but a backup taken exactly during an import can still capture a live database;
avoid backing up mid-import when possible.

## Tests

### Smoke test

```bash
cd 03-services/stacks/finance/importer
docker build -t finance-bank-importer:test .
docker run --rm \
  -v "$PWD/test:/app/test:ro" \
  -e BANK_PROFILE_PATH=/app/test/bank-profile.test.json \
  finance-bank-importer:test \
  node /app/test/smoke.js
```

Expected output: `smoke: ok`.

### Throwaway end-to-end test

This copies `finance_data` to a throwaway volume, starts isolated Actual and
importer containers on localhost ports, creates a test account, and verifies
that overlapping statements do not duplicate transactions.

```bash
cd 03-services/stacks/finance/importer
./test/throwaway/up.sh
```

It prints the importer URL, password, Actual URL, and test account. The script
pauses production Actual only for the volume copy and unpauses it immediately.
If the production budget is E2E-encrypted, export `ACTUAL_E2E_PASSWORD` before
running `up.sh`.

Tear down the test containers and volumes with:

```bash
./test/throwaway/down.sh
```

## Operational notes

- The importer does not persist uploaded CSV files or their contents.
- IBANs and Actual account names are not stored in clear text. IBANs are
  represented by an HMAC fingerprint; account names are fetched from Actual.
- Account→IBAN mappings are stored by `ibanFp` and Actual account id.
- `GET /healthz` is public and returns only readiness/counts, not error details
  or budget identifiers.
- `ACTUAL_BUDGET_SYNC_ID=auto` fails when more than one remote budget exists.
  Set the correct `groupId` explicitly.

## Troubleshooting

- `Budget ... not found` from Actual: `ACTUAL_BUDGET_SYNC_ID` must be the
  budget `groupId` (Actual's Advanced sync id), not the `cloudFileId`.
- `actual_unavailable` on preview/import: the importer cannot reach or download
  the budget. Check `docker logs finance-importer` and the Actual server login.
- `invalid_password` even though the hash is set: confirm the whole `scrypt$...`
  value is stored in Vaultwarden. The deploy script escapes `$` for Compose.
- CSV parse errors: verify `preambleLines`, `delimiter`, header names, date
  format, and amount separators against the real statement.
