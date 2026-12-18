-- Avalanches the warning services recorded: accidents and avalanches observed, one row per avalanche at the
-- point it started from. Each source's rows are rebuilt whole by `sync avalanches`.
CREATE TABLE avalanches (
    source    text NOT NULL,             -- who recorded it: 'slf' (Switzerland) | 'at-07' (Tyrol) | 'at-02' (Carinthia)
    id        text NOT NULL,             -- the source's own id
    day       date NOT NULL,
    lon       double precision NOT NULL, -- where it started
    lat       double precision NOT NULL,
    within_m  integer,                   -- how far the point may be off, in metres, when the source says
    elevation integer,                   -- of the start, in metres
    aspect    text,                      -- of the start: N, NE ... NW
    place     text,                      -- the place, or the municipality
    caught    integer,                   -- people caught, null when not known
    dead      integer,                   -- people killed, null when not known
    url       text NOT NULL,
    PRIMARY KEY (source, id)
);

CREATE INDEX avalanches_at_idx ON avalanches (lon, lat);
