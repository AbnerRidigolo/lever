{{ config(properties={'partitioning': "ARRAY['experiment_id']"}) }}
-- One row per experiment, environment, analysed user and metric (excluded users are left out,
-- 002/AC-6.6). Only events from the user's first exposure to the end of the window count
-- (002/AC-6.5). The covariate x is the same metric in the cuped_pre_period_days before the
-- first exposure, and zero without history (002/AC-8.4).
--   conversion: y, x = 1 if the event happened at least once, else 0;
--   mean:       y, x = sum of the value property over the events, 0 without events
--               (an event without the property adds 0);
--   ratio:      num, den = number of numerator and denominator events (no covariate).
-- Values are DECIMAL so the sums do not depend on the order of the rows (002/AC-3.5).
with users as (
  select
    a.experiment_id,
    a.experiment_key,
    a.environment_id,
    a.user_id,
    a.variant_key,
    a.first_exposure_at,
    w.window_end,
    m.metric_id,
    m.metric_key,
    m.metric_type,
    m.event_name,
    m.value_property,
    m.denominator_event_name
  from {{ ref('experiment_assignments') }} as a
  join {{ ref('int_experiment_windows') }} as w
    on w.experiment_id = a.experiment_id and w.environment_id = a.environment_id
  join {{ ref('stg_metrics') }} as m on m.experiment_id = a.experiment_id
  where not a.is_excluded
),

events as (
  select
    u.experiment_id,
    u.environment_id,
    u.user_id,
    u.metric_id,
    e.event_ts >= u.first_exposure_at and e.event_ts <= u.window_end as in_window,
    e.event_ts >= u.first_exposure_at - interval '{{ var("cuped_pre_period_days") }}' day
      and e.event_ts < u.first_exposure_at as in_pre_period,
    e.name = u.event_name as is_numerator,
    coalesce(e.name = u.denominator_event_name, false) as is_denominator,
    cast(
      coalesce(
        case when u.value_property is not null then element_at(e.numeric_properties, u.value_property) end,
        0
      ) as decimal(38, 9)
    ) as value
  from users as u
  join {{ ref('stg_events') }} as e
    on e.environment_id = u.environment_id
    and e.user_id = u.user_id
    and e.event_type = 'track'
    and (e.name = u.event_name or e.name = u.denominator_event_name)
),

per_user as (
  select
    experiment_id,
    environment_id,
    user_id,
    metric_id,
    count_if(in_window and is_numerator) as num_window,
    count_if(in_window and is_denominator) as den_window,
    count_if(in_pre_period and is_numerator) as num_pre,
    sum(case when in_window and is_numerator then value else 0 end) as value_window,
    sum(case when in_pre_period and is_numerator then value else 0 end) as value_pre
  from events
  group by experiment_id, environment_id, user_id, metric_id
)

select
  u.experiment_id,
  u.experiment_key,
  u.environment_id,
  u.user_id,
  u.variant_key,
  u.first_exposure_at,
  u.metric_id,
  u.metric_key,
  u.metric_type,
  cast(case u.metric_type
    when 'conversion' then case when coalesce(p.num_window, 0) > 0 then 1 else 0 end
    when 'mean' then coalesce(p.value_window, 0)
  end as decimal(38, 9)) as y,
  cast(case u.metric_type
    when 'conversion' then case when coalesce(p.num_pre, 0) > 0 then 1 else 0 end
    when 'mean' then coalesce(p.value_pre, 0)
  end as decimal(38, 9)) as x,
  case when u.metric_type = 'ratio' then coalesce(p.num_window, 0) end as num,
  case when u.metric_type = 'ratio' then coalesce(p.den_window, 0) end as den
from users as u
left join per_user as p
  on p.experiment_id = u.experiment_id
  and p.environment_id = u.environment_id
  and p.user_id = u.user_id
  and p.metric_id = u.metric_id
