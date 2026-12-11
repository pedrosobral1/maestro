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

CREATE TABLE IF NOT EXISTS maestro_library_charts (
  file_id uuid NOT NULL REFERENCES maestro_library_files(id),
  lane text NOT NULL CHECK (lane IN ('Recording', 'Analysis')),
  revision integer NOT NULL,
  chart text NOT NULL,
  settings jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (file_id, lane, revision)
);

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
