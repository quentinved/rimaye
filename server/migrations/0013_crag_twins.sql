-- A crag of another source that Camptocamp lists too points at it through `twin`, as a Skitour refuge does: the
-- map shows Camptocamp's, filled with the twin's counts and grades where Camptocamp's page has none.
CREATE INDEX places_twin_idx ON places (twin) WHERE twin IS NOT NULL;
