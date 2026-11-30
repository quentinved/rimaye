-- The outings on a route (`routes @> ARRAY[id]`): the planner counts them, a route's page lists them.
CREATE INDEX docs_routes_idx ON docs USING gin (routes) WHERE kind = 'outing';
-- A route by the outing whose track it borrows: the planner finds it where that track passes.
CREATE INDEX docs_line_from_idx ON docs (source, line_from) WHERE line_from IS NOT NULL;
