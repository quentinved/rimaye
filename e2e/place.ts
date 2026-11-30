// What setup.ts, seed.sql and the tests agree on.

/** Where the server under test listens. */
export const E2E_PORT = Number(process.env['VERSANT_E2E_PORT'] ?? 8899);
/** Tête Pelouse (Aravis), Camptocamp's waypoint 37194, as seed.sql has it. */
export const SUMMIT = 37194;
/** The Camptocamp routes the fake Camptocamp links to it. */
export const SUMMIT_ROUTES = [1];
