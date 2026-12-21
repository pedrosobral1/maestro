CREATE TABLE IF NOT EXISTS maestro_library_files (
  id uuid PRIMARY KEY,
  owner text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('recording', 'attachment')),
  name text NOT NULL,
  content_type text NOT NULL,
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 104857600),
  sha256 text NOT NULL,
  source_key text NOT NULL,
  ready boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner, kind, sha256, source_key)
);

ALTER TABLE maestro_library_files ADD COLUMN IF NOT EXISTS upload_expires_at timestamptz NOT NULL
  DEFAULT (now() + interval '1 hour');

CREATE TABLE IF NOT EXISTS maestro_library_charts (
  file_id uuid NOT NULL REFERENCES maestro_library_files(id),
  lane text NOT NULL CHECK (lane IN ('Recording', 'Analysis')),
  revision integer NOT NULL,
  chart text NOT NULL,
  settings jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (file_id, lane, revision)
);

CREATE TABLE IF NOT EXISTS maestro_analysis_jobs (
  id uuid PRIMARY KEY,
  file_id uuid REFERENCES maestro_library_files(id) ON DELETE CASCADE,
  device_owner text,
  device_id uuid,
  provider_id text,
  result jsonb,
  error text,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((file_id IS NOT NULL AND device_owner IS NULL AND device_id IS NULL)
      OR (file_id IS NULL AND device_owner IS NOT NULL AND device_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS maestro_analysis_jobs_file_created ON maestro_analysis_jobs (file_id, created_at DESC);
CREATE INDEX IF NOT EXISTS maestro_analysis_jobs_created ON maestro_analysis_jobs (created_at);
CREATE INDEX IF NOT EXISTS maestro_analysis_jobs_device_created
  ON maestro_analysis_jobs (device_owner, device_id, created_at DESC) WHERE file_id IS NULL;

CREATE TABLE IF NOT EXISTS maestro_library_study (
  owner text NOT NULL,
  id text NOT NULL,
  entry jsonb NOT NULL,
  PRIMARY KEY (owner, id)
);

CREATE TABLE IF NOT EXISTS maestro_library_notebooks (
  owner text NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS maestro_library_notebooks_owner_name
  ON maestro_library_notebooks (owner, lower(name));

CREATE TABLE IF NOT EXISTS maestro_sessions (
  token_hash text PRIMARY KEY,
  owner text NOT NULL,
  email text NOT NULL,
  expires_at timestamptz NOT NULL
);
