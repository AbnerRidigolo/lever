{{ config(properties={'partitioning': "ARRAY['day(event_ts)']"}) }}
-- Showcase impressions and clicks, product views, add to cart and purchases per user and
-- product (spec 003, 7.2), with position and timestamp. Every event of the silver is kept,
-- including those at or after data_through: the models downstream apply the cut.
select
  environment_id,
  user_id,
  product_id,
  event_id,
  name as interaction,
  event_ts,
  position,
  recommendation_id,
  slot,
  model_version
from {{ ref('stg_reco_events') }}
