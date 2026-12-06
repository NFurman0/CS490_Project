ALTER TABLE qa_exchanges
  ADD COLUMN ask_order SERIAL NOT NULL;

CREATE UNIQUE INDEX qa_exchanges_ask_order_key ON qa_exchanges(ask_order);
