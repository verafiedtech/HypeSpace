/**
 * Gives every existing organization its default module licences.
 *
 * The server also does this at startup, so this script is only needed to
 * repair licences without restarting:
 *   pnpm --filter @workspace/api-server exec tsx src/scripts/backfill-modules.ts
 * Idempotent — running it again changes nothing.
 */
import { backfillDefaultModules } from "../lib/licences";

const granted = await backfillDefaultModules();
console.log(`Granted ${granted} module licence(s).`);
process.exit(0);
