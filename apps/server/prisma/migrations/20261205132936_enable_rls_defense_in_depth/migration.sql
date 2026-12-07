-- Defense-in-depth: this app never queries Postgres through Supabase's
-- PostgREST/anon-key API, only through Prisma with the postgres role
-- (which bypasses RLS entirely). Enabling RLS with no policies means
-- that if the Supabase anon/authenticated API is ever exposed by
-- accident, it returns nothing instead of every row.

ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Entity" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Stock" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Position" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Order" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Trade" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Round" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EventLog" ENABLE ROW LEVEL SECURITY;
