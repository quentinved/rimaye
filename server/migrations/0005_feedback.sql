-- What people send from the Feedback sheet of the web app.
CREATE TABLE feedback (
    id      bigserial PRIMARY KEY,
    at      timestamptz NOT NULL DEFAULT now(),
    message text NOT NULL,
    email   text,         -- only when they want an answer
    page    text,         -- the address of what was on screen: view, open itinerary, camera
    agent   text          -- browser or app, for bugs that only happen on one
);
