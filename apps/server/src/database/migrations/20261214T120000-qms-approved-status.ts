import { Kysely, sql } from 'kysely';

// Gevekom B5: the clean-room QMS workflow ended in 'verified'; the core
// (since v0.98) expects 'approved' as the final QMS status.
export async function up(db: Kysely<any>): Promise<void> {
  await sql`UPDATE page_verifications SET status = 'approved' WHERE type = 'qms' AND status = 'verified'`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`UPDATE page_verifications SET status = 'verified' WHERE type = 'qms' AND status = 'approved'`.execute(db);
}
