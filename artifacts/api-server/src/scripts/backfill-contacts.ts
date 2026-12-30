/**
 * Builds shared contacts for guest rows that still have none.
 *
 * The server does a bounded run of this at startup; this script finishes a
 * large backlog without restarting:
 *   pnpm --filter @workspace/api-server exec tsx src/scripts/backfill-contacts.ts
 * Idempotent — running it again changes nothing.
 */
import { backfillContactsFromGuests, unlinkedGuestCount } from "../lib/contacts";

let total = 0;
for (;;) {
  const linked = await backfillContactsFromGuests(1000);
  total += linked;
  if (linked === 0) break;
  console.log(`Linked ${total} guest(s) so far…`);
}
console.log(`Done. Linked ${total} guest(s); ${await unlinkedGuestCount()} still unlinked.`);
process.exit(0);
