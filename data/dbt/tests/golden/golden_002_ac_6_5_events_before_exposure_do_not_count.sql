{{ config(enabled=var('golden', false)) }}
-- 002/AC-6.5: u03 bought one hour before the first exposure, so it is not a conversion, and
-- u06's purchase after the end of the experiment does not add to its revenue. u11 was only
-- exposed before the experiment started, so it is not analysed at all.
select 'u03 converted' as failure from {{ ref('experiment_user_metrics') }}
where user_id = 'u03' and metric_key = 'purchase_conversion' and y <> 0
union all
select 'u06 revenue' from {{ ref('experiment_user_metrics') }}
where user_id = 'u06' and metric_key = 'revenue' and y <> 40
union all
select 'u11 assigned' from {{ ref('experiment_assignments') }} where user_id = 'u11'
union all
select 'draft experiment analysed' from {{ ref('experiment_assignments') }}
where experiment_key = 'draft_test'
