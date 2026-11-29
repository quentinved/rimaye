-- Places to sleep. Skitour's refuges join the index (source 'skitour'); its list says all it knows of a
-- refuge, so that is kept here, while a Camptocamp hut's page is read live.
ALTER TABLE places
    ADD COLUMN warden text,  -- huts: wardened | always_accessible | no_warden | key_needed (store::Warden)
    ADD COLUMN stay   jsonb, -- Skitour's own facts of a refuge: beds, winter room, access, notes, its page
    ADD COLUMN twin   bigint; -- a Skitour refuge Camptocamp lists too: that hut's id, whose marker and page show both

-- Places by latitude: the map asks for a box, and each refuge looks for its twin around it.
CREATE INDEX places_lat_idx ON places (lat);
