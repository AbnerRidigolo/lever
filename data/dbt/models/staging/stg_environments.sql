-- Environment to project, to read the per-project catalog per environment (spec 003).
select
  cast(id as varchar) as environment_id,
  cast(project_id as varchar) as project_id
from {{ lever_input('environments') }}
