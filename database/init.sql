-- Androider / PostgreSQL 15+
-- 在已创建的数据库中执行；可重复执行，不清空已有数据。
BEGIN;
CREATE TABLE IF NOT EXISTS androider_workspace (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '我的测试项目',
  requirement_name text NOT NULL DEFAULT '',
  requirement text NOT NULL DEFAULT '',
  next_case_id integer NOT NULL DEFAULT 1 CHECK (next_case_id > 0),
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO androider_workspace (id) VALUES ('default') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS androider_test_cases (
  id integer PRIMARY KEY CHECK (id > 0), name text NOT NULL DEFAULT '', steps text NOT NULL, expected text NOT NULL
);
CREATE TABLE IF NOT EXISTS androider_runs (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('single', 'batch')),
  started_at timestamptz NOT NULL, payload jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS androider_results (
  run_id uuid NOT NULL REFERENCES androider_runs(id) ON DELETE CASCADE,
  case_id integer NOT NULL, device_id text NOT NULL, status text NOT NULL,
  name text NOT NULL DEFAULT '', steps text NOT NULL, expected text NOT NULL, error text,
  started_at timestamptz, finished_at timestamptz,
  report_html_gzip bytea, screenshot_png bytea,
  PRIMARY KEY (run_id, case_id, device_id)
);
CREATE TABLE IF NOT EXISTS androider_latest_case (
  case_id integer PRIMARY KEY, run_id uuid NOT NULL REFERENCES androider_runs(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS androider_latest_batch (
  id integer PRIMARY KEY CHECK (id = 1), run_id uuid NOT NULL REFERENCES androider_runs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS androider_results_case_idx ON androider_results(case_id);
ALTER TABLE androider_test_cases ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '';
ALTER TABLE androider_results ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '';
UPDATE androider_test_cases SET name = '用例 ' || id WHERE btrim(name) = '';
UPDATE androider_results SET name = '用例 ' || case_id WHERE btrim(name) = '';
COMMIT;
