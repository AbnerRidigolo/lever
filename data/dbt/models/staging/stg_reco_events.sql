-- Valid `track` events of the silver that the recommendation gold reads (spec 003, 7.2):
-- showcase impressions and clicks, product views, add to cart and purchases. The showcase
-- fields come from the JSON `properties` (section 9: recommendationId, productId, position,
-- slot, modelVersion). A purchase carries the distinct products of the order in `productIds`
-- (003/Q10, store-003 D7) and becomes one row per product; a purchase without the list (sent
-- before 003) has no product and yields no row.
with events as (
  select
    cast(event_id as varchar) as event_id,
    cast(name as varchar) as name,
    cast(user_id as varchar) as user_id,
    cast(event_ts as timestamp(6) with time zone) as event_ts,
    cast(environment_id as varchar) as environment_id,
    properties
  from {{ lever_input('reco_events') }}
  where event_type = 'track'
    and name in ('reco_impression', 'reco_click', 'purchase', 'product_view', 'add_to_cart')
)

select
  event_id,
  name,
  user_id,
  event_ts,
  environment_id,
  json_extract_scalar(properties, '$.productId') as product_id,
  try_cast(json_extract_scalar(properties, '$.position') as integer) as position,
  json_extract_scalar(properties, '$.recommendationId') as recommendation_id,
  json_extract_scalar(properties, '$.slot') as slot,
  json_extract_scalar(properties, '$.modelVersion') as model_version
from events
where name <> 'purchase'

union all

select
  e.event_id,
  e.name,
  e.user_id,
  e.event_ts,
  e.environment_id,
  p.product_id,
  cast(null as integer) as position,
  cast(null as varchar) as recommendation_id,
  cast(null as varchar) as slot,
  cast(null as varchar) as model_version
from events as e
cross join unnest(
  array_distinct(try_cast(json_extract(e.properties, '$.productIds') as array(varchar)))
) as p (product_id)
where e.name = 'purchase'
