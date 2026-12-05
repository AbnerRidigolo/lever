{{ config(enabled=var('golden', false)) }}
-- 003/AC-1.5: the events on or after data_through (the rec-4 impression and the 2026-02-03 click
-- on prd-0001 of rec-3) change nothing: rec-4 is absent and that rec-3 item stays not clicked.
select 'list shown after the cut' as failure, recommendation_id
from {{ ref('ranker_training_set') }}
where recommendation_id = 'rec-4' or impression_ts >= data_through
union all
select 'click after the cut leaked', recommendation_id
from {{ ref('ranker_training_set') }}
where recommendation_id = 'rec-3' and product_id = 'prd-0001' and clicked
