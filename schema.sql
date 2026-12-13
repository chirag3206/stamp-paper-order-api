CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state text NOT NULL,
  document_type text NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'stamped', 'shipped', 'delivered'))
);

CREATE TABLE IF NOT EXISTS requests (
  key text PRIMARY KEY,
  payload jsonb NOT NULL,
  response jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders,
  previous_status text,
  status text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, status)
);
