-- An outing's GPS track standing in for a route that has no line of its own.
ALTER TABLE docs ADD COLUMN routes bigint[];   -- outings: ids of the routes they were on, same source (NULL: not looked up yet)
ALTER TABLE docs ADD COLUMN line_from bigint;  -- routes without a line: id of the outing (same source) whose track is drawn for them
