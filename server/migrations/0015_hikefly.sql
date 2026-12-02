-- Hike & fly: walking up to a take-off and flying down. One row per walk, rebuilt whole by `sync hikefly`: a
-- Camptocamp route people walked before a flight (its outings say paragliding, or it leads to a take-off
-- waypoint), or a take-off whose FFVL sheet describes the walk up. The line is the route's, cut at the take-off.
CREATE TABLE hikefly (
    source  text NOT NULL,             -- whose walk: 'c2c' (a route) | 'ffvl' (a take-off's sheet)
    id      bigint NOT NULL,           -- the route's id, or the site's
    name    text NOT NULL,
    lon     double precision NOT NULL, -- the take-off, or the top of the walk when no take-off is on record there
    lat     double precision NOT NULL,
    bbox    box NOT NULL,              -- the walk's extent, or the take-off
    line    jsonb,                     -- the walk up, GeoJSON (Multi)LineString ending at the take-off
    walk    jsonb NOT NULL,            -- what is known of the walk: ascent, top, grade, the sheet's words
    takeoff jsonb,                     -- the take-off it ends at: name, altitude, winds it takes, whose
    landing jsonb,                     -- where people land from there
    flights integer NOT NULL DEFAULT 0, -- Camptocamp outings on the route that say paragliding
    url     text NOT NULL,
    license text NOT NULL,
    PRIMARY KEY (source, id)
);

CREATE INDEX hikefly_bbox_idx ON hikefly USING gist (bbox);
