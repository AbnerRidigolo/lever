{{ config(enabled=var('golden', false)) }}
-- 003/AC-1.2 (plan-features D7): each list shown before data_through is in the training set
-- with its displayed positions, slot, modelVersion, split and raw signals, as computed by hand.
with expected as (
  select * from {{ ref('golden_expected_ranker_training_set') }}
),
actual as (
  select
    environment_id, recommendation_id, user_id, slot, model_version, product_id, position, split,
    clicked, purchased_within_24h
  from {{ ref('ranker_training_set') }}
)
(select 'missing' as side, * from (select * from expected except select * from actual))
union all
(select 'unexpected' as side, * from (select * from actual except select * from expected))
