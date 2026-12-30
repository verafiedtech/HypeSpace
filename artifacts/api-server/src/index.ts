import app from "./app";
import { logger } from "./lib/logger";
import { startScheduler } from "./lib/scheduler";
import { backfillDefaultModules } from "./lib/licences";
import { backfillContactsFromGuests, unlinkedGuestCount } from "./lib/contacts";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  startScheduler();

  // Organizations that predate modules would otherwise find Events switched
  // off. Only orgs with no licence row are touched, so a module an admin
  // disabled stays disabled.
  backfillDefaultModules()
    .then((granted) => { if (granted > 0) logger.info({ granted }, "Granted default module licences"); })
    .catch((err) => logger.error({ err }, "Module licence backfill failed"));

  // Guests written before contacts existed get one, so a person's history is
  // complete from the first page load. Bounded per run; anything left is
  // reported so it can be finished with the backfill script.
  backfillContactsFromGuests()
    .then(async (linked) => {
      if (linked > 0) logger.info({ linked }, "Linked guests to shared contacts");
      const remaining = await unlinkedGuestCount();
      if (remaining > 0) {
        logger.warn({ remaining }, "Guests still without a contact — run the backfill script to finish");
      }
    })
    .catch((err) => logger.error({ err }, "Contact backfill failed"));
});
