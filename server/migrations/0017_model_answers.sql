-- What the language model answered (anthropic.rs), kept while it stays true enough: a confidence reading six
-- hours, a search sentence's filters a month. The same question is then paid for once, whoever asks it.
CREATE TABLE model_answers (
    key        text PRIMARY KEY,                   -- 'trust:c2c:route:123:FR-01:2026-12-10', 'wish:<sentence>'
    answer     jsonb NOT NULL,
    made_at    timestamptz NOT NULL DEFAULT now(),
    good_until timestamptz NOT NULL
);
CREATE INDEX model_answers_good_until ON model_answers (good_until);

-- Each call to the model and what it cost: the day's budget is counted from here.
CREATE TABLE model_calls (
    id            bigserial PRIMARY KEY,
    at            timestamptz NOT NULL DEFAULT now(),
    feature       text NOT NULL,                   -- trust, wish, assistant
    model         text NOT NULL,
    input_tokens  bigint NOT NULL,
    output_tokens bigint NOT NULL,
    micros        bigint NOT NULL                  -- millionths of a dollar, at the price list of the day
);
CREATE INDEX model_calls_at ON model_calls (at);
