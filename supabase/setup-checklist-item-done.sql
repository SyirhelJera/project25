-- Run this once in the Supabase SQL editor (Project > SQL Editor > New query), same place
-- setup-egress-fix.sql was run. Adds checklist_set_item_done(), which ticks or unticks ONE checklist
-- item inside the shared app_data row without the caller reading or writing the whole blob — the
-- same idea as the valorant_* RPCs. The iPhone "25 Dailies" widget calls it: the shared row is far
-- larger than the 512 KB a widget may download, so a read-modify-write of the whole blob from the
-- phone is impossible, and rebuilding the blob from pieces would risk dropping keys.
--
-- It mirrors setItemDone() in js/checklists.js:
--   * gate: while another item of the same checklist is struggling (skipCount + undoCount >= 3),
--     not done and not failed today, only that item may be ticked  -> status 'gated'
--   * ticking chips one off skipCount and failCount; unticking adds one to undoCount
--   * checklistExp moves by CHECKLIST_ITEM_EXP (1), never below 0; a row saved before exp was
--     tracked is seeded with the number of done items first, as applyLoadedState() does
--   * a linked habit is marked complete for p_today once the done share reaches its threshold
-- The day and the reset period are the caller's (local time), so the function needs no time zone.
-- A checklist whose lastResetKey is behind p_period_key has not been rolled over yet; that rollover
-- (missStreak, history) is the app's job, so the call refuses with 'stale' rather than ticking an
-- item that the next app open would wipe.
--
-- It bumps updated_at, so an app tab holding an older copy merges the tick into its next save
-- instead of silently overwriting it, and an open app shows it at once (setup-live-sync.sql).

create or replace function checklist_set_item_done(
  p_checklist_id text,
  p_item_id      text,
  p_done         boolean,
  p_today        text,
  p_period_key   text default null
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_data    jsonb;
  v_ci      int;
  v_ii      int;
  v_list    jsonb;
  v_item    jsonb;
  v_gate    jsonb;
  v_exp     numeric;
  v_total   int;
  v_donect  int;
  v_hi      int;
  v_pct     numeric;
begin
  select data into v_data from app_data where id = 'shared' for update;
  if v_data is null then
    return jsonb_build_object('status', 'missing');
  end if;

  select (o - 1)::int, c into v_ci, v_list
  from jsonb_array_elements(coalesce(v_data->'checklists', '[]'::jsonb)) with ordinality as t(c, o)
  where c->>'id' = p_checklist_id
  limit 1;
  if v_ci is null then
    return jsonb_build_object('status', 'missing');
  end if;

  if p_period_key is not null
     and v_list->>'lastResetKey' is not null
     and v_list->>'lastResetKey' <> p_period_key then
    return jsonb_build_object('status', 'stale');
  end if;

  select (o - 1)::int, i into v_ii, v_item
  from jsonb_array_elements(coalesce(v_list->'items', '[]'::jsonb)) with ordinality as t(i, o)
  where i->>'id' = p_item_id
  limit 1;
  if v_ii is null then
    return jsonb_build_object('status', 'missing');
  end if;

  if coalesce((v_item->>'done')::boolean, false) = p_done then
    return jsonb_build_object('status', 'ok', 'changed', false);
  end if;

  if p_done then
    select i into v_gate
    from jsonb_array_elements(v_list->'items') as t(i)
    where coalesce((i->>'skipCount')::numeric, 0) + coalesce((i->>'undoCount')::numeric, 0) >= 3
      and not coalesce((i->>'done')::boolean, false)
      and not (coalesce((i->>'failed')::boolean, false) and i->>'failedDate' = p_today)
    limit 1;
    if v_gate is not null and v_gate->>'id' <> p_item_id then
      return jsonb_build_object('status', 'gated', 'gate', v_gate->>'id');
    end if;
    if coalesce((v_item->>'skipCount')::numeric, 0) > 0 then
      v_item := jsonb_set(v_item, '{skipCount}', to_jsonb((v_item->>'skipCount')::numeric - 1));
    end if;
    if coalesce((v_item->>'failCount')::numeric, 0) > 0 then
      v_item := jsonb_set(v_item, '{failCount}', to_jsonb((v_item->>'failCount')::numeric - 1));
    end if;
  else
    v_item := jsonb_set(v_item, '{undoCount}', to_jsonb(coalesce((v_item->>'undoCount')::numeric, 0) + 1));
  end if;
  v_item := jsonb_set(v_item, '{done}', to_jsonb(p_done));

  -- exp, seeded the way applyLoadedState() seeds it for rows saved before it existed
  if v_data ? 'checklistExp' then
    v_exp := coalesce((v_data->>'checklistExp')::numeric, 0);
  else
    select count(*) into v_exp
    from jsonb_array_elements(v_data->'checklists') as c(l),
         jsonb_array_elements(coalesce(l->'items', '[]'::jsonb)) as t(i)
    where coalesce((i->>'done')::boolean, false);
  end if;
  v_exp := greatest(0, v_exp + case when p_done then 1 else -1 end);

  v_data := jsonb_set(v_data, array['checklists', v_ci::text, 'items', v_ii::text], v_item);
  v_data := jsonb_set(v_data, '{checklistExp}', to_jsonb(v_exp));
  v_list := v_data->'checklists'->v_ci;
  if p_period_key is not null and v_list->>'lastResetKey' is null then
    v_data := jsonb_set(v_data, array['checklists', v_ci::text, 'lastResetKey'], to_jsonb(p_period_key));
  end if;

  -- syncChecklistHabitLink(): only ever marks a completion, never removes one
  if p_done and coalesce(v_list->>'linkedHabitId', '') <> '' then
    select count(*), count(*) filter (where coalesce((i->>'done')::boolean, false))
      into v_total, v_donect
    from jsonb_array_elements(v_list->'items') as t(i);
    v_pct := case when v_total > 0 then v_donect * 100.0 / v_total else 0 end;
    if v_total > 0 and v_pct + 1e-9 >= coalesce((v_list->>'linkedHabitThreshold')::numeric, 100) then
      select (o - 1)::int into v_hi
      from jsonb_array_elements(coalesce(v_data->'habits', '[]'::jsonb)) with ordinality as t(h, o)
      where h->>'id' = v_list->>'linkedHabitId'
      limit 1;
      if v_hi is not null then
        v_data := jsonb_set(v_data, array['habits', v_hi::text, 'completions'],
          coalesce(v_data->'habits'->v_hi->'completions', '{}'::jsonb) || jsonb_build_object(p_today, true));
      end if;
    end if;
  end if;

  update app_data set data = v_data, updated_at = now() where id = 'shared';
  return jsonb_build_object('status', 'ok', 'changed', true);
end;
$$;

-- No explicit GRANT needed — same reasoning as setup-egress-fix.sql: Postgres grants EXECUTE on
-- new functions to PUBLIC by default, and the existing "Anyone can read and write" RLS policy on
-- app_data covers the SELECT ... FOR UPDATE and UPDATE inside, since this runs as SECURITY INVOKER
-- (the default) under the caller's (anon) role.
