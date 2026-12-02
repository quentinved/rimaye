-- When a place to sleep is kept, read from its page's words once a month (season.rs), so that the map can say
-- which huts are open on a day without asking Camptocamp.
ALTER TABLE places
    ADD COLUMN season         jsonb,       -- [[615, 915], ...]: from day to day (month * 100 + day), both kept
    ADD COLUMN winter_room    boolean,     -- a room stays open when the warden is away; null: not said
    ADD COLUMN season_read_at timestamptz; -- when the sync last read the page
