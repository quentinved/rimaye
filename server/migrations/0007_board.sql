-- The public roadmap: cards the owner writes, in four lanes. Feedback stays private; a card counts the
-- messages filed on it, which is how the board shows how many people asked.
CREATE TABLE cards (
    id       bigserial PRIMARY KEY,
    lane     text NOT NULL CHECK (lane IN ('idea', 'planned', 'doing', 'done')),
    title    text NOT NULL,
    body     text NOT NULL DEFAULT '',
    position double precision NOT NULL,  -- order within the lane, smallest first
    moved_at timestamptz NOT NULL DEFAULT now()  -- when it last changed lane: "shipped on" for a done card
);

-- A message leaves the owner's inbox once it is filed on a card or set aside. Deleting a card sends its
-- messages back to the inbox.
ALTER TABLE feedback
    ADD COLUMN card      bigint REFERENCES cards ON DELETE SET NULL,
    ADD COLUMN set_aside boolean NOT NULL DEFAULT false;

-- What the board starts with: the README's "Not done yet" and what shipped with the beta.
INSERT INTO cards (lane, position, title, body) VALUES
    ('idea', 1, 'Accounts and sync between devices', 'Your saved lines and plans on every device.'),
    ('idea', 2, 'Webcams on the map', 'See the snow and the clouds at the trailhead before you drive.'),
    ('idea', 3, 'Android app', 'The iPhone app''s recording, peaks and activities on Android.'),
    ('idea', 4, 'Apple Watch and Apple Health', ''),
    ('idea', 5, 'Miles and feet', ''),
    ('planned', 1, 'French interface', 'Every screen in French as well as English.'),
    ('planned', 2, 'Offline maps', 'Download an area before you go, for the places with no signal.'),
    ('planned', 3, 'Sharper terrain', 'National LiDAR models where they are open data.'),
    ('planned', 4, 'Small summits and ski-tour pistes from OpenStreetMap', 'In search and in the route planner.'),
    ('planned', 5, 'Live Activity on the Lock Screen', 'Time, distance and climb of a recording, without unlocking.'),
    ('doing', 1, 'Public launch', 'Versant on its own address, with the itinerary catalogue online.'),
    ('doing', 2, 'Satellite imagery outside France under an open licence', ''),
    ('done', 1, 'Feedback, roadmap and what''s new', 'The Beta badge: tell us what to fix, see what is coming and what changed.'),
    ('done', 2, 'iPhone app in TestFlight', 'Record a day out, name the peaks around you, keep your activities.'),
    ('done', 3, 'Avalanche danger for all of Europe', 'Today''s level of every warning region, and its bulletin.'),
    ('done', 4, 'Fly', 'Forecast wind over the mountain, live stations and launch cards.');
