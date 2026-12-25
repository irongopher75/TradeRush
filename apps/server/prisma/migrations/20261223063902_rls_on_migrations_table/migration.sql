-- Same defense-in-depth as 20261205132936_enable_rls_defense_in_depth: this table holds no
-- participant data, but it is reachable through Supabase's anon/authenticated API like any
-- other table in this schema unless RLS is on. No policy is added, so the API returns nothing
-- from it; Prisma (the postgres role) bypasses RLS and is unaffected.
-- IF EXISTS: `prisma migrate dev` replays migrations on a shadow database that has no
-- _prisma_migrations table, and fails there without it.
ALTER TABLE IF EXISTS "_prisma_migrations" ENABLE ROW LEVEL SECURITY;
