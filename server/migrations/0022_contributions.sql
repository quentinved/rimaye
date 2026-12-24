-- Routes and outings people send from a recording or a GPS file (POST /api/contributions). The owner reads each one
-- on the board: an accepted one becomes a document of the source 'rimaye' (docs, same id), on the map, in the lists
-- and in the search like the others; taken down, the document goes and its row here says so.
CREATE TABLE contributions (
    id             bigserial PRIMARY KEY,
    at             timestamptz NOT NULL DEFAULT now(),
    kind           text NOT NULL CHECK (kind IN ('route', 'outing')),
    title          text NOT NULL,
    activity       text NOT NULL,            -- as Camptocamp names it
    day            date,                     -- outings
    summary        text,                     -- the account of the day, or the way described
    condition      text,                     -- outings: as docs.condition
    grade          text,
    ratings        jsonb NOT NULL,           -- the grade under its scale's name, as docs.ratings
    lon            double precision NOT NULL, -- the top
    lat            double precision NOT NULL,
    line           jsonb NOT NULL,           -- GeoJSON in WGS84, as docs.line: no times
    line_lo        jsonb,
    bbox           box NOT NULL,
    elevation_max  integer,
    height_diff_up integer,
    author         text,                     -- the name to credit, when given
    email          text,                     -- only when they want an answer
    license        text NOT NULL,            -- what they agreed to share it under
    state          text NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'accepted', 'refused'))
);
CREATE INDEX contributions_new ON contributions (at) WHERE state = 'new';
