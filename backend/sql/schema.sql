CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  alias text NOT NULL UNIQUE,              -- public name in auction rooms
  role text NOT NULL CHECK (role IN ('seller','bidder','admin')),
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  device_id text, ip_hash text,            -- used only by fraud detection
  payment_provider text, payment_customer text, payment_method text, card_label text,
  is_bot boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id),
  mime text NOT NULL, data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sold_items (
  id serial PRIMARY KEY,
  title text NOT NULL, category text NOT NULL, condition text NOT NULL,
  price_cents bigint NOT NULL, sold_at date NOT NULL
);
CREATE INDEX IF NOT EXISTS sold_items_trgm ON sold_items USING gin (title gin_trgm_ops);

CREATE TABLE IF NOT EXISTS auctions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES users(id),
  title text NOT NULL, description text NOT NULL DEFAULT '',
  category text NOT NULL, condition text NOT NULL DEFAULT 'Good',
  photo_ids uuid[] NOT NULL DEFAULT '{}',
  start_price_cents bigint NOT NULL CHECK (start_price_cents > 0),
  reserve_cents bigint,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','scheduled','live','sold','unsold','cancelled')),
  starts_at timestamptz, duration_s int NOT NULL DEFAULT 120,
  ends_at timestamptz, original_ends_at timestamptz,
  snipe_window_s int NOT NULL DEFAULT 30, snipe_cap_s int NOT NULL DEFAULT 300,
  -- Live bidding state. Only ever changed while holding this row's lock.
  price_cents bigint, leader_id uuid REFERENCES users(id), leader_max_cents bigint,
  bid_count int NOT NULL DEFAULT 0,
  request_seq int NOT NULL DEFAULT 0, event_seq int NOT NULL DEFAULT 0,
  going_stage int NOT NULL DEFAULT 0,
  winner_id uuid REFERENCES users(id), final_price_cents bigint, closed_at timestamptz,
  phrases jsonb, ai_meta jsonb, relist_suggestion jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'sold') = (winner_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS auctions_due ON auctions (status, ends_at);

-- The ledger: every bid request the server ordered, accepted or not.
CREATE TABLE IF NOT EXISTS bid_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auction_id uuid NOT NULL REFERENCES auctions(id),
  seq int NOT NULL,
  bidder_id uuid NOT NULL REFERENCES users(id),
  client_bid_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('manual','max')),
  amount_cents bigint NOT NULL,
  accepted boolean NOT NULL, reason text,
  response jsonb NOT NULL,
  instance text NOT NULL,
  received_at timestamptz NOT NULL,
  cancelled_at timestamptz, cancelled_reason text,
  UNIQUE (auction_id, seq),
  UNIQUE (auction_id, bidder_id, client_bid_id)   -- retries cannot bid twice
);
CREATE INDEX IF NOT EXISTS bid_requests_bidder ON bid_requests (bidder_id);

-- What the room sees: manual bids plus bids the system placed for someone.
CREATE TABLE IF NOT EXISTS bids (
  id bigserial PRIMARY KEY,
  auction_id uuid NOT NULL REFERENCES auctions(id),
  request_id uuid NOT NULL REFERENCES bid_requests(id),
  bidder_id uuid NOT NULL REFERENCES users(id),
  amount_cents bigint NOT NULL, auto boolean NOT NULL,
  placed_at timestamptz NOT NULL, voided boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS bids_auction ON bids (auction_id, id DESC);

CREATE TABLE IF NOT EXISTS events (
  auction_id uuid NOT NULL REFERENCES auctions(id),
  seq int NOT NULL, type text NOT NULL,
  payload jsonb NOT NULL, announcement text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (auction_id, seq)
);

CREATE TABLE IF NOT EXISTS fraud_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES users(id),
  bidder_id uuid NOT NULL REFERENCES users(id),
  score real NOT NULL, signals jsonb NOT NULL, explanation text NOT NULL,
  auction_ids uuid[] NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','dismissed','confirmed')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (seller_id, bidder_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auction_id uuid NOT NULL REFERENCES auctions(id),
  buyer_id uuid NOT NULL REFERENCES users(id),
  amount_cents bigint NOT NULL, rank int NOT NULL,
  status text NOT NULL
    CHECK (status IN ('charging','offered','paid','failed','declined','expired','cancelled')),
  offer_expires_at timestamptz, payment_ref text, failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(), paid_at timestamptz,
  UNIQUE (auction_id, buyer_id)
);
-- At most one person can be buying an item at any time.
CREATE UNIQUE INDEX IF NOT EXISTS one_open_order ON orders (auction_id)
  WHERE status IN ('charging','offered','paid');

CREATE TABLE IF NOT EXISTS jobs (
  id bigserial PRIMARY KEY,
  kind text NOT NULL, dedupe_key text NOT NULL UNIQUE,
  payload jsonb NOT NULL, run_at timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','done','dead')),
  last_error text, done_at timestamptz
);
CREATE INDEX IF NOT EXISTS jobs_due ON jobs (run_at) WHERE status = 'queued';

CREATE TABLE IF NOT EXISTS notifications (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  subject text NOT NULL, body text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
