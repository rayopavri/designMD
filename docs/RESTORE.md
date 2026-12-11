# Restoring the database

One page for the day something goes wrong with the production database
(Supabase project `ppvqdkvpyuntbncdhwtm`). Read it once before you need it.

## 1. Know what backups exist (check now, not during an incident)

In the Supabase dashboard: **Project → Database → Backups**.

- **Daily backups** are included on paid plans and kept for 7 days (Pro).
- **Point-in-time recovery (PITR)** is a paid add-on. It restores to any
  second within the retention window. Without it, the newest restore point is
  the last daily backup, so up to a day of new design skills and accounts can
  be lost.
- The free plan has **no downloadable backups**. If the project is on it, set
  up your own: `pg_dump` the database on a schedule to storage you control.

Write down which of these you have. That number (a day, or seconds) is how
much data a restore can lose.

## 2. Decide whether you need a restore at all

Most incidents don't need one:

- **Site down, data fine** (bad deploy, missing env var): roll back the deploy
  in Vercel (**Deployments → … → Instant Rollback**). No restore.
- **A few rows wrong** (a bad bulk edit, one deleted design skill): fix them
  with SQL in the Supabase SQL editor, or restore a backup to a *new* project
  and copy just those rows across (step 4).
- **Data broadly lost or corrupted**: full restore (step 3).

## 3. Full restore

1. Put the site in a safe state: pause generation by setting
   `GENERATION_DISABLED=true` in Vercel and redeploying, so no new runs write
   into the database you are about to replace.
2. Supabase → **Database → Backups** → pick the restore point → **Restore**.
   The project is unavailable for a few minutes to an hour, depending on size.
3. When it's back, check from a machine that can reach the database:
   ```bash
   DATABASE_URL=... pnpm db:migrate
   ```
   This is safe to re-run (every phase is idempotent and locked). It puts back
   any migration newer than the backup.
4. Check the site: `/api/health?deep=1` (with the `CRON_SECRET` bearer), the
   library, a design skill page, sign-in, and one generation.
5. Remove `GENERATION_DISABLED` (or set it to `false`) and redeploy.

## 4. Partial restore (copy rows back)

1. Restore the backup into a **new** Supabase project (Backups → "Restore to
   a new project"), never over production.
2. Export the rows you need from it (Table editor → filter → Export as CSV,
   or `pg_dump --data-only -t bundles` for a whole table).
3. Import them into production inside a transaction. Pages refresh on their
   own within about 5 minutes; archiving and restoring a design skill from
   the admin page refreshes it at once.
4. Delete the temporary project.

## 5. Practise once

Do step 4 once with a harmless table (for example `categories`) so the first
time isn't during an incident. Note how long it took here:

- Last practised: _not yet_
