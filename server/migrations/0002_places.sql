-- The mountain index: summits, passes, huts, lakes, trailheads... (Camptocamp waypoints, CC BY-SA 3.0).
-- What the search box flies to when someone types a name.
CREATE TABLE places (
    source     text NOT NULL,                -- 'c2c'
    id         bigint NOT NULL,
    kind       text NOT NULL,                -- summit | pass | hut | lake | access | ... as the source names it
    name       text NOT NULL,                -- French name when there is one
    names      text[] NOT NULL DEFAULT '{}', -- the name in every language the source has, without repeats
    folded     text[] NOT NULL DEFAULT '{}', -- lower(unaccent(name)) of each, to compare with what is typed
    search     text NOT NULL,                -- the folded names in one string, for the trigram index
    elevation  integer,
    lon        double precision NOT NULL,
    lat        double precision NOT NULL,
    areas      text[] NOT NULL DEFAULT '{}',
    rank       smallint NOT NULL DEFAULT 0,  -- document quality, 0 (empty) to 4 (great)
    routes     integer NOT NULL DEFAULT 0,   -- itineraries named after it nearby: how much a place matters
    url        text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source, id)
);

CREATE INDEX places_search_idx ON places USING gin (search gin_trgm_ops);
