-- The photo a card shows. Camptocamp lists no images: they come with the full document, fetched by the line
-- sync, a page view, or /api/covers for the cards on screen.
ALTER TABLE docs ADD COLUMN photo text;                   -- thumbnail URL (NULL: none, or not looked up yet)
ALTER TABLE docs ADD COLUMN photo_checked_at timestamptz; -- NULL: the full document was not read since
