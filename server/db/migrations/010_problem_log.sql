-- Errors from the server and the app, and problems reported by people. Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS problem_log (
  id SERIAL PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('SERVER', 'APP', 'REPORT')),
  message TEXT NOT NULL,
  stack TEXT,
  method TEXT,
  path TEXT,
  status INT,
  code TEXT,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  version TEXT,
  user_agent TEXT,
  details JSONB,
  refs TEXT[] NOT NULL DEFAULT '{}',   -- the references shown to people, to find their problem by
  times INT NOT NULL DEFAULT 1,        -- the same problem again for the same person adds to this
  fingerprint TEXT NOT NULL,
  first_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  resolved_by INT REFERENCES users(id) ON DELETE SET NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_problem_log_last ON problem_log(last_at DESC);
CREATE INDEX IF NOT EXISTS idx_problem_log_open ON problem_log(fingerprint) WHERE resolved_at IS NULL;

-- CURRENT_DATE means today in India, not in the hosting region. Applies to new connections.
DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'Asia/Kolkata');
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'Could not set the database time zone; set it to Asia/Kolkata as the database owner';
END $$;
