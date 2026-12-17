-- Who may use the features that call the model while they are tried out: a code for each person, made by the
-- owner. Only the code's SHA-256 is kept, so the table read by anyone opens nothing.
CREATE TABLE access_codes (
    id         bigserial PRIMARY KEY,
    hash       bytea NOT NULL UNIQUE,
    who        text NOT NULL,
    made_at    timestamptz NOT NULL DEFAULT now(),
    used_at    timestamptz,
    revoked_at timestamptz
);

-- Whose code each call was paid under.
ALTER TABLE model_calls ADD COLUMN code bigint REFERENCES access_codes (id);
