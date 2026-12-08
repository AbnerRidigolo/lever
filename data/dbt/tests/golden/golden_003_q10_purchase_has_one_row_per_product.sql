{{ config(enabled=var('golden', false)) }}
-- 003/Q10 (store-003 D7): a purchase with productIds becomes one row per distinct product, and
-- a purchase without the list (sent before 003) yields no row. Returns the rows that break it.
with purchases as (
  select event_id, product_id
  from {{ ref('stg_reco_events') }}
  where name = 'purchase'
),
expected as (
  select * from (values
    ('60000000-0000-4000-8000-000000000005', 'prd-0002'),
    ('60000000-0000-4000-8000-000000000005', 'prd-0003'),
    ('61000000-0000-4000-8000-000000000003', 'prd-0001')
  ) as t (event_id, product_id)
)
(select 'missing' as side, * from (select * from expected except select * from purchases))
union all
(select 'unexpected' as side, * from (select * from purchases except select * from expected))
