import { pgTable, varchar, json, timestamp, index } from "drizzle-orm/pg-core";

// Owned by connect-pg-simple (see api-server app.ts); shape must match its table.sql.
// Declared here so `db push` creates it and never offers to drop it.
export const sessionTable = pgTable("session", {
  sid: varchar("sid").primaryKey(),
  sess: json("sess").notNull(),
  expire: timestamp("expire", { precision: 6 }).notNull(),
}, (table) => [
  index("IDX_session_expire").on(table.expire),
]);
