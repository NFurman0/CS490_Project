-- Historical ratings cannot be inferred from the mutable Review row.
-- Existing references remain null; new answers save the rating they used.
ALTER TABLE qa_exchange_reviews ADD COLUMN rating_at_ask DOUBLE PRECISION;
