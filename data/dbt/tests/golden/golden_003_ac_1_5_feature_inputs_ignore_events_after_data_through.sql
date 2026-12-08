{{ config(enabled=var('golden', false)) }}
-- 003/AC-1.5: the events on or after data_through (the rec-4 impression and the late click of
-- rec-3 in the first environment, the 2026-02-04 view in the second) never reach the feature
-- inputs, and every input is strictly before the cut.
select 'late event in inputs' as failure, event_id
from {{ ref('reco_feature_inputs') }}
where event_id in (
  '60000000-0000-4000-8000-000000000013',
  '60000000-0000-4000-8000-000000000014',
  '61000000-0000-4000-8000-000000000004'
)
union all
select 'input at or after the cut', event_id
from {{ ref('reco_feature_inputs') }}
where event_ts >= data_through
union all
select 'early event missing', cast(count(*) as varchar)
from {{ ref('reco_feature_inputs') }}
-- 16: the o-05 purchase is one row per product (003/Q10); o-07, without productIds, has none.
having count(*) <> 16
