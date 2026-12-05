{{ config(enabled=var('golden', false)) }}
-- 003/AC-1.2: user_features has one row per user with an event before data_through (r01 and
-- r02 in the first environment, r03 in the second) and product_features one row per product of
-- the project's catalog in each environment (3 x 2), all on the same data_through.
with users as (
  select environment_id, user_id from {{ ref('user_features') }}
),
expected_users as (
  select * from (values
    ('10000000-0000-4000-8000-000000000001', 'r01'),
    ('10000000-0000-4000-8000-000000000001', 'r02'),
    ('10000000-0000-4000-8000-000000000002', 'r03')
  ) as t (environment_id, user_id)
)
(select 'user missing' as failure, * from (select * from expected_users except select * from users))
union all
(select 'user unexpected', * from (select * from users except select * from expected_users))
union all
select 'product count', cast(count(*) as varchar), '' from {{ ref('product_features') }}
having count(*) <> 6
union all
select 'data_through', environment_id, user_id from {{ ref('user_features') }}
where data_through <> timestamp '2026-02-03 00:00:00.000000 UTC'
union all
select 'data_through', environment_id, product_id from {{ ref('product_features') }}
where data_through <> timestamp '2026-02-03 00:00:00.000000 UTC'
