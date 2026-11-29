-- The hourly cap counts recent messages, and the board counts the messages filed on each card.
CREATE INDEX feedback_at_idx ON feedback (at);
CREATE INDEX feedback_card_idx ON feedback (card) WHERE card IS NOT NULL;
