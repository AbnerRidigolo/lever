{{ config(enabled=var('golden', false)) }}
-- 003/AC-1.5: train rows are shown before the validation cutoff (data_through - 7 days). rec-2
-- was shown on 2026-01-26 22:00 and clicked on 2026-01-27 02:00, after the cutoff: the click
-- must not count in its train row.
select 'train row at or after the cutoff' as failure, recommendation_id
from {{ ref('ranker_training_set') }}
where split = 'train' and impression_ts >= data_through - interval '7' day
union all
select 'validation row before the cutoff', recommendation_id
from {{ ref('ranker_training_set') }}
where split = 'validation' and impression_ts < data_through - interval '7' day
union all
select 'click after the cutoff leaked', recommendation_id
from {{ ref('ranker_training_set') }}
where recommendation_id = 'rec-2' and clicked
