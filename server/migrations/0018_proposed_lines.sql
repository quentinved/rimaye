-- Lines people draw or send for a route that has none (POST /api/lines). The owner reads each one on the board
-- and accepts it or not: an accepted line becomes the route's line (docs.line_by), credited to whoever sent it,
-- until the route's own source draws one.
CREATE TABLE proposed_lines (
    id      bigserial PRIMARY KEY,
    at      timestamptz NOT NULL DEFAULT now(),
    source  text NOT NULL,
    route   bigint NOT NULL,
    line    jsonb NOT NULL,           -- GeoJSON in WGS84, as docs.line
    line_lo jsonb,
    bbox    box NOT NULL,
    drawn   boolean NOT NULL,         -- drawn on the map, or a track from a GPS file
    author  text,                     -- the name to credit, when given
    email   text,                     -- only when they want an answer
    link    text,                     -- where they showed it: a post, a blog
    note    text,
    license text NOT NULL,            -- what they agreed to share it under
    state   text NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'accepted', 'refused'))
);
CREATE INDEX proposed_lines_new ON proposed_lines (at) WHERE state = 'new';

ALTER TABLE docs ADD COLUMN line_by bigint REFERENCES proposed_lines ON DELETE SET NULL;
