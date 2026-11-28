/**
 * Every table in the database. Each module defines its tables in
 * `src/<module>/<module>.schema.ts` and they are re-exported here, for two readers:
 * the Drizzle client (query types) and drizzle-kit (migrations). A table missing here
 * never gets a migration.
 *
 * This is the only file outside a module allowed to import its schema (see eslint.config.js).
 * Tables arrive with the modules that use them, starting with catalog in Phase 1d.
 */
export {};
