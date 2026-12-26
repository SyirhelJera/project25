-- Run this whole file once in the Supabase SQL editor (Project > SQL Editor > New query), same place
-- setup-egress-fix.sql was run. It is what lets a change on one device show up on the others while
-- they are open (js/live.js; README, "Live updates"). Without it the app works as before: a device
-- catches up when you come back to it. Safe to run again. To switch live updates off:
--   drop trigger if exists p25_announce_change on public.app_data;
--
-- 1. p25_announce_change(): after any write to one of the app's four rows, whoever made it (the
--    app, an iPhone widget, a PC script), sends a small message on the public Realtime channel
--    "p25-live" naming WHICH parts changed. Never any data: the channel is as open as the table is.
-- 2. p25_row_parts(): reads just those parts, so a tick costs a few KB instead of the ~650 KB row.
--
-- A failure in the trigger must never undo the save that fired it, hence the exception block.

create or replace function public.p25_announce_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_paths jsonb := null; -- null = "read the whole row"
begin
  if tg_op = 'UPDATE' and new.updated_at is not distinct from old.updated_at then
    return null; -- not a write the app's conflict check could see either
  end if;

  begin
    if tg_op = 'UPDATE' and jsonb_typeof(old.data) = 'object' and jsonb_typeof(new.data) = 'object' then
      with top as (
        select coalesce(o.key, n.key) as k,
               o.value as ov, n.value as nv,
               coalesce(jsonb_typeof(o.value) = 'object' and jsonb_typeof(n.value) = 'object', false) as nested
        from jsonb_each(old.data) o
        full join jsonb_each(new.data) n on n.key = o.key
        where o.value is distinct from n.value
      ), paths as (
        select jsonb_build_array(k) as p from top where not nested
        union all
        -- one level down, so ticking a habit sends today's entry and not a year of them
        select jsonb_build_array(top.k, sub.k)
        from top
        cross join lateral (
          select coalesce(o.key, n.key) as k
          from jsonb_each(case when top.nested then top.ov else '{}'::jsonb end) o
          full join jsonb_each(case when top.nested then top.nv else '{}'::jsonb end) n on n.key = o.key
          where o.value is distinct from n.value
        ) sub
        where top.nested
      )
      select case when count(*) > 80 then null else coalesce(jsonb_agg(p), '[]'::jsonb) end
      into v_paths from paths;
    end if;
  exception when others then
    v_paths := null;
  end;

  begin
    perform realtime.send(
      jsonb_build_object(
        'row', new.id,
        'at', new.updated_at,
        'prev', case when tg_op = 'UPDATE' then old.updated_at end,
        'paths', v_paths
      ),
      'changed', 'p25-live', false
    );
  exception when others then
    raise warning 'p25_announce_change: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke execute on function public.p25_announce_change() from public, anon, authenticated;

drop trigger if exists p25_announce_change on public.app_data;
create trigger p25_announce_change
after insert or update on public.app_data
for each row
when (new.id in ('shared', 'jobs', 'notes', 'scratch'))
execute function public.p25_announce_change();

-- { at, parts: [{ p: path, v: value, gone: true if the key no longer exists }] }, or only { at } when
-- the row has moved on from p_at: parts of two different versions must never be mixed.
create or replace function public.p25_row_parts(p_row text, p_at timestamptz, p_paths jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select case when a.updated_at is distinct from p_at
    then jsonb_build_object('at', a.updated_at)
    else jsonb_build_object('at', a.updated_at, 'parts', coalesce((
      select jsonb_agg(jsonb_build_object('p', x.p, 'v', x.v, 'gone', x.v is null))
      from (
        select e.value as p,
               a.data #> array(select t.v from jsonb_array_elements_text(e.value) with ordinality t(v, n) order by t.n) as v
        from jsonb_array_elements(p_paths) e
      ) x
    ), '[]'::jsonb))
  end
  from public.app_data a
  where a.id = p_row
$$;

grant execute on function public.p25_row_parts(text, timestamptz, jsonb) to anon, authenticated;
