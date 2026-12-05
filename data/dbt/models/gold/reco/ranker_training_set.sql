{{ config(properties={'partitioning': "ARRAY['day(data_through)']"}) }}
{#
  Lists shown by the showcase, for the ranker (spec 003, 7.2; plan-features D7): one row per
  item of each `reco_impression` list (grouped by recommendationId), with position, slot and
  modelVersion, and the raw signals `clicked` and `purchased_within_24h`.
  No temporal leakage (003/AC-1.5): only impressions before data_through enter; impressions
  before the validation cutoff (data_through - 7 days) are `train`, the others `validation`, and
  each row's signals only count events before the end of its own split (validation cutoff for
  train, data_through for validation). The `relevance` label is the author's macro.
#}
with cut as (
  select
    environment_id,
    data_through,
    data_through - interval '7' day as validation_cutoff
  from {{ ref('reco_data_through') }}
),

impressions as (
  select
    i.environment_id,
    i.recommendation_id,
    i.user_id,
    i.slot,
    i.model_version,
    i.product_id,
    i.position,
    min(i.event_ts) as impression_ts,
    c.data_through,
    c.validation_cutoff
  from {{ ref('reco_interactions') }} as i
  join cut as c on c.environment_id = i.environment_id
  where i.interaction = 'reco_impression'
    and i.recommendation_id is not null
    and i.event_ts < c.data_through
  group by
    i.environment_id, i.recommendation_id, i.user_id, i.slot, i.model_version, i.product_id,
    i.position, c.data_through, c.validation_cutoff
),

split as (
  select
    *,
    case when impression_ts < validation_cutoff then 'train' else 'validation' end as split,
    case when impression_ts < validation_cutoff then validation_cutoff else data_through end
      as signal_end
  from impressions
),

signals as (
  select
    s.environment_id,
    s.recommendation_id,
    s.product_id,
    s.position,
    coalesce(bool_or(
      e.interaction = 'reco_click'
      and e.recommendation_id = s.recommendation_id
    ), false) as clicked,
    coalesce(bool_or(
      e.interaction = 'purchase'
      and e.event_ts < s.impression_ts + interval '24' hour
    ), false) as purchased_within_24h
  from split as s
  left join {{ ref('reco_interactions') }} as e
    on e.environment_id = s.environment_id
    and e.user_id = s.user_id
    and e.product_id = s.product_id
    and e.interaction in ('reco_click', 'purchase')
    and e.event_ts >= s.impression_ts
    and e.event_ts < s.signal_end
  group by s.environment_id, s.recommendation_id, s.product_id, s.position
)

select
  s.environment_id,
  s.data_through,
  s.recommendation_id,
  s.user_id,
  s.slot,
  s.model_version,
  s.product_id,
  s.position,
  s.impression_ts,
  s.split,
  g.clicked,
  g.purchased_within_24h,
  {{ reco_relevance('g.clicked', 'g.purchased_within_24h', 's.position') }} as relevance
from split as s
join signals as g
  on g.environment_id = s.environment_id
  and g.recommendation_id = s.recommendation_id
  and g.product_id = s.product_id
  and g.position = s.position
