#!/bin/bash
# Rebuilds Versant/Resources/Peaks.json, the summits, passes and huts the Peaks tab names, from the local
# Versant database (Camptocamp waypoints, CC BY-SA): rows of
# [lat, lon, altitude, kind (0 summit, 1 pass, 2 hut), name, Camptocamp id, number of itineraries], sorted by
# latitude, which is what Peak.near() relies on. Run it after a `versant sync c2c-waypoints`.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
psql "${VERSANT_DB:-versant}" -At -c "
  select coalesce(json_agg(json_build_array(round(lat::numeric,5), round(lon::numeric,5), elevation,
    case kind when 'summit' then 0 when 'pass' then 1 else 2 end,
    btrim(regexp_replace(name, '\s+', ' ', 'g')), id, routes) order by lat, lon), '[]')
  from places
  where source = 'c2c' and kind in ('summit','pass','hut','bivouac','shelter','gite')
    and elevation is not null and btrim(name) <> ''" > Versant/Resources/Peaks.json
python3 -c "import json; print(len(json.load(open('Versant/Resources/Peaks.json'))), 'places')"
