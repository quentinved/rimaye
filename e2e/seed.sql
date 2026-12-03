-- What the end-to-end tests find, around Tête Pelouse (Aravis): Camptocamp's summit, a route Camptocamp links
-- to it (the fake Camptocamp in setup.ts does the linking), a Skitour topo up it that starts at the car park,
-- one itinerary of each site up the summits next door, and a Skitour outing of yesterday.
INSERT INTO places (source, id, kind, name, names, folded, search, lon, lat, elevation, url, routes)
VALUES ('c2c', 37194, 'summit', 'Tête Pelouse', '{Tête Pelouse}', '{tete pelouse}', 'tete pelouse',
        6.50944, 45.90917, 2537, 'https://www.camptocamp.org/waypoints/37194', 2);

INSERT INTO docs (source, kind, id, title, activities, lon, lat, bbox, license, url, search, quality, rank,
                  grade, ratings, height_diff_up, elevation_max, date_start)
SELECT source, kind, id, title, '{skitouring}', lon, lat, box(point(lon, lat), point(lon, lat)), 'CC-BY-SA-4.0',
       'https://example.org/' || source || '/' || id, lower(unaccent(title)), 'fine', 3, grade,
       jsonb_build_object('ski_rating', grade), 1100, 2537, day
FROM (VALUES
  ('c2c',     'route',  1, 'Tête Pelouse : Face S en AR',            6.50944, 45.90917, '2.2', NULL::date),
  ('skitour', 'route',  2, 'Tête Pelouse, Face S depuis la Giettaz', 6.5246,  45.8794,  '2.2', NULL),
  ('c2c',     'route',  3, 'Paré de Joux : Aravicimes',              6.5050,  45.9150,  '3.1', NULL),
  ('skitour', 'route',  4, 'Mont Rachais, Rampe NW',                 6.5200,  45.9000,  '2.1', NULL),
  ('skitour', 'outing', 5, 'Tête Pelouse au soleil',                 6.50944, 45.90917, '2.2', current_date - 1)
) AS r(source, kind, id, title, lon, lat, grade, day);

-- Far from the Aravis, so nothing above counts it: Le Buet and a Skitour line drawn up it, for Plan's trip.
INSERT INTO places (source, id, kind, name, names, folded, search, lon, lat, elevation, url, routes)
VALUES ('c2c', 37195, 'summit', 'Le Buet', '{Le Buet}', '{le buet}', 'le buet',
        6.8492, 46.0244, 3096, 'https://www.camptocamp.org/waypoints/37195', 1);
INSERT INTO docs (source, kind, id, title, activities, lon, lat, bbox, license, url, search, quality, rank,
                  grade, height_diff_up, elevation_max, line)
VALUES ('skitour', 'route', 6, 'Le Buet par le vallon de Bérard', '{skitouring}', 6.9195, 46.0188,
        box(point(6.8492, 46.0120), point(6.9195, 46.0244)), 'CC-BY-SA-4.0', 'https://example.org/skitour/6',
        'le buet par le vallon de berard', 'fine', 3, '2.3', 1750, 3096,
        '{"type": "LineString", "coordinates": [[6.9195, 46.0188], [6.9, 46.015], [6.88, 46.012], [6.86, 46.02], [6.8492, 46.0244]]}');
