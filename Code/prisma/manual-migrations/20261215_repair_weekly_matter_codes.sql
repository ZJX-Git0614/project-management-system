-- 幂等修复因 GET /api/weekly-items 日期过滤写库副作用导致的重复、缺失或非标准 matterCode。
--
-- 修复范围：仅处理存在空编号、重复编号或不符合 ^Matter[0-9]{3,}$ 的项目；
-- 正常项目（编号唯一且均为标准格式）不会被更新，既有顺序保持不变。
-- 排序规则：sortOrder ASC, createdAt ASC, id ASC，按项目重新生成 Matter001、Matter002……
-- 幂等说明：修复后每个项目的 matterCode 均唯一且为标准格式，再次执行时
-- corrupted_projects 为空，不会更新任何记录；不修改 sortOrder，不删除数据。
WITH corrupted_projects AS (
  SELECT "projectId"
  FROM "WeeklyItem"
  GROUP BY "projectId"
  HAVING COUNT(*) <> COUNT(DISTINCT "matterCode")
     OR BOOL_OR("matterCode" IS NULL OR "matterCode" !~ '^Matter[0-9]{3,}$')
),
ranked AS (
  SELECT
    w."id",
    'Matter' || LPAD(
      ROW_NUMBER() OVER (
        PARTITION BY w."projectId"
        ORDER BY w."sortOrder" ASC, w."createdAt" ASC, w."id" ASC
      )::text,
      3,
      '0'
    ) AS expected_code
  FROM "WeeklyItem" w
  INNER JOIN corrupted_projects cp ON cp."projectId" = w."projectId"
)
UPDATE "WeeklyItem" AS target
SET "matterCode" = ranked.expected_code
FROM ranked
WHERE target."id" = ranked."id"
  AND target."matterCode" IS DISTINCT FROM ranked.expected_code;
