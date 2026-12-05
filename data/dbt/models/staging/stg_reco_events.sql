-- Valid `track` events of the silver that the recommendation gold reads (spec 003, 7.2):
-- showcase impressions and clicks, product views, add to cart and purchases. The showcase
-- fields come from the JSON `properties` (section 9: recommendationId, productId, position,
-- slot, modelVersion). Purchases carry no productId today (plan-features D6).
select
  cast(event_id as varchar) as event_id,
  cast(name as varchar) as name,
  cast(user_id as varchar) as user_id,
  cast(event_ts as timestamp(6) with time zone) as event_ts,
  cast(environment_id as varchar) as environment_id,
  json_extract_scalar(properties, '$.productId') as product_id,
  try_cast(json_extract_scalar(properties, '$.position') as integer) as position,
  json_extract_scalar(properties, '$.recommendationId') as recommendation_id,
  json_extract_scalar(properties, '$.slot') as slot,
  json_extract_scalar(properties, '$.modelVersion') as model_version
from {{ lever_input('reco_events') }}
where event_type = 'track'
  and name in ('reco_impression', 'reco_click', 'purchase', 'product_view', 'add_to_cart')
