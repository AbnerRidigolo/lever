{{ config(enabled=var('golden', false)) }}
-- 002/AC-3.7: pipeline_watermarks has one data_through per environment, the latest receipt
-- of a valid event in it.
with expected as (
  select environment_id, cast(data_through as timestamp(6) with time zone) as data_through
  from {{ ref('golden_expected_watermarks') }}
),
actual as (
  select environment_id, data_through from {{ ref('pipeline_watermarks') }}
)
(select 'missing' as side, * from (select * from expected except select * from actual))
union all
(select 'unexpected' as side, * from (select * from actual except select * from expected))
