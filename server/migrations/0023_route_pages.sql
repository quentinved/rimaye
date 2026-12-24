-- The routes of a massif, a department or a country: the pages that list them (page.rs) ask by area.
CREATE INDEX docs_areas_idx ON docs USING gin (areas) WHERE kind = 'route';
