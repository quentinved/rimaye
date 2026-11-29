-- Lines stored before geo::drawn_here existed: a straight stroke of two points, or a line far from its document's
-- own point. Fetched again by the line sync, which keeps them only if the check passes.
UPDATE docs SET line_checked_at = NULL
WHERE source = 'c2c' AND line IS NOT NULL
  AND ((line->>'type' = 'LineString' AND jsonb_array_length(line->'coordinates') = 2)
       -- About 2 km around the point: the line's extent (bbox) does not come that close.
       OR NOT bbox && box(point(lon - 0.03, lat - 0.02), point(lon + 0.03, lat + 0.02)));
