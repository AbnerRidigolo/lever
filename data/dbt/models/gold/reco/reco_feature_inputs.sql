{{ config(materialized='ephemeral') }}
-- Inputs of the feature models (spec 003, 8.1): the interactions of each environment strictly
-- before its data_through (003/AC-1.5). Nothing at or after the cut reaches the features.
select
  i.environment_id,
  i.user_id,
  i.product_id,
  i.event_id,
  i.interaction,
  i.event_ts,
  i.position,
  i.recommendation_id,
  i.slot,
  i.model_version,
  c.data_through
from {{ ref('reco_interactions') }} as i
join {{ ref('reco_data_through') }} as c on c.environment_id = i.environment_id
where i.event_ts < c.data_through
