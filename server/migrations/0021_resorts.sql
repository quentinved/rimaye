-- Ski resorts (openskimap.rs) are places of their own source ('openskimap', kind 'resort'): what a resort's page
-- shows of its runs, lifts, heights, website and extent, as the sync builds it.
ALTER TABLE places ADD COLUMN resort jsonb;
