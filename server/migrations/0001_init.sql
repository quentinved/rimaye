-- Itineraries and outings from Camptocamp and Skitour. Plain Postgres + contrib (no PostGIS needed):
-- extents are core `box` values with a GiST index, search is trigram on accent-folded text.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE TABLE docs (
    source          text NOT NULL,                  -- 'c2c' | 'skitour'
    kind            text NOT NULL,                  -- 'route' | 'outing'
    id              bigint NOT NULL,
    version         integer NOT NULL DEFAULT 0,
    title           text NOT NULL,
    lang            text,
    summary         text,
    activities      text[] NOT NULL DEFAULT '{}',
    areas           text[] NOT NULL DEFAULT '{}',
    lon             double precision NOT NULL,      -- representative point, WGS84
    lat             double precision NOT NULL,
    bbox            box NOT NULL,                   -- extent of the line, or the point
    line_available  boolean NOT NULL DEFAULT false, -- the source has a drawn line or GPS track
    line            jsonb,                          -- GeoJSON (Multi)LineString, WGS84, simplified to ~5 m
    line_lo         jsonb,                          -- same, ~30 m, for zoomed-out maps
    line_checked_at timestamptz,                    -- NULL: line still to fetch
    elevation_max   integer,
    height_diff_up  integer,
    grade           text,                           -- headline difficulty for the main activity
    ratings         jsonb NOT NULL DEFAULT '{}',
    orientations    text[] NOT NULL DEFAULT '{}',
    date_start      date,                           -- outings
    condition       text,                           -- outings: excellent | good | average | poor | awful
    quality         text,
    rank            smallint NOT NULL DEFAULT 0,    -- document quality, 0 (empty) to 4 (great)
    author          text,
    license         text NOT NULL,
    url             text NOT NULL,
    search          text NOT NULL,                  -- lower(unaccent(title + areas))
    updated_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source, kind, id)
);

CREATE INDEX docs_bbox_idx ON docs USING gist (bbox);
CREATE INDEX docs_search_idx ON docs USING gin (search gin_trgm_ops);
CREATE INDEX docs_activities_idx ON docs USING gin (activities);
CREATE INDEX docs_outing_date_idx ON docs (date_start DESC) WHERE kind = 'outing';
CREATE INDEX docs_lines_todo_idx ON docs (rank DESC) WHERE line_available AND line_checked_at IS NULL;

CREATE TABLE sync_state (
    key        text PRIMARY KEY,
    value      text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
