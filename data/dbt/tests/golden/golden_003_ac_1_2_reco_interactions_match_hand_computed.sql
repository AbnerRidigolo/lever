{{ config(enabled=var('golden', false)) }}
-- 003/AC-1.2: reco_interactions keeps every showcase, view, cart and purchase event of the
-- silver with the fields read from `properties`, and nothing else (the exposure is left out).
with expected as (
  select
    environment_id, user_id, nullif(product_id, '') as product_id, event_id, interaction,
    cast(event_ts as timestamp(6) with time zone) as event_ts, position,
    nullif(recommendation_id, '') as recommendation_id
  from {{ ref('golden_expected_reco_interactions') }}
),
actual as (
  select
    environment_id, user_id, product_id, event_id, interaction, event_ts, position,
    recommendation_id
  from {{ ref('reco_interactions') }}
)
(select 'missing' as side, * from (select * from expected except select * from actual))
union all
(select 'unexpected' as side, * from (select * from actual except select * from expected))
