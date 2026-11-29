-- A crag's routes as its own Camptocamp page counts and grades them: list pages leave this out, so the sync
-- reads each crag's page (c2c::sync_crags) and again once a month.
ALTER TABLE places
    ADD COLUMN crag_routes  integer,     -- how many routes the crag has
    ADD COLUMN grade_min    text,        -- free climbing grades, on Camptocamp's scale (store::ROCK)
    ADD COLUMN grade_max    text,
    ADD COLUMN grade_median text,
    ADD COLUMN crag_read_at timestamptz; -- NULL until its page has been read
