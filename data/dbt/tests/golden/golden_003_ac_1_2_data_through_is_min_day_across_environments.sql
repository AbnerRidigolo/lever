{{ config(enabled=var('golden', false)) }}
-- 003/AC-1.2 (plan-features D1): the latest event day is 2026-02-03 in the first environment
-- and 2026-02-04 in the second; both get the smallest, 2026-02-03 00:00 UTC.
with expected as (
  select * from (values
    ('10000000-0000-4000-8000-000000000001'),
    ('10000000-0000-4000-8000-000000000002')
  ) as t (environment_id)
)
select 'wrong data_through' as failure, environment_id
from {{ ref('reco_data_through') }}
where data_through <> timestamp '2026-02-03 00:00:00.000000 UTC'
union all
select 'missing environment', environment_id
from expected
where environment_id not in (select environment_id from {{ ref('reco_data_through') }})
