-- What a crag's own page says beyond its count and grades (store::Facts): its faces, rock and style, the walk
-- from the car (time, parking, path) and the topo books it names. ClimbingAway's pages say all of it; the place
-- page shows it and links to the source, as it links escalade-74.com.
ALTER TABLE places ADD COLUMN crag_facts jsonb;
