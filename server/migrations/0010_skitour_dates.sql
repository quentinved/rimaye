-- Skitour stamps an outing's day at midnight in Paris, which is the evening before in UTC: every outing stored
-- so far is a day early. The sortie sync reads only newer ids, so stored rows are moved here. A missing date
-- was stored as 1970-01-01.
UPDATE docs SET date_start = CASE WHEN date_start = '1970-01-01' THEN NULL ELSE date_start + 1 END
WHERE source = 'skitour' AND kind = 'outing';
