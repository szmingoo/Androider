-- 兼容旧版数据库，保留编号、步骤、预期结果和执行报告。
BEGIN;
ALTER TABLE androider_test_cases ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '';
ALTER TABLE androider_results ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '';
UPDATE androider_test_cases SET name = '用例 ' || id WHERE btrim(name) = '';
UPDATE androider_results SET name = '用例 ' || case_id WHERE btrim(name) = '';
COMMIT;
