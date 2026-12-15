-- Run this once in the Supabase SQL editor (Project > SQL Editor > New query > paste > Run).
-- It is safe to run again: every function is "create or replace".
--
-- Adds dailies_play(), which lets the iPhone "25 Dailies" widget drive the SAME Play session as the
-- app (state.playSession in the shared app_data row), one small change at a time, without downloading
-- or re-uploading the whole row. It also contains everything checklist_set_item_done() needed, so you
-- do not have to run setup-checklist-item-done.sql as well.
--
-- Actions (p_action):
--   start / reset  build a fresh combined Dailies session, like startDailiesPlaySession()
--   check          tick the session's current task (setItemDone side effects), then move on
--   skip           skipCount + 1 on the current task, then move on (handlePlaySkip)
--   fail           lock the current task as failed for today, then move on (handlePlayFailed)
--   undo           untick one task (undoCount + 1) and make it the current task again
--   stop           end the session (stopPlaySession)
--
-- One difference from the app, on purpose: when the next task in the queue sits behind a gate (a task
-- of the same checklist skipped or unticked 3+ times), the gate task is offered FIRST, and the blocked
-- task stays in the queue. In the app, ✓ on the blocked task bounces back to the gate; here it never
-- has to, so Done always moves forward.
--
-- Every call bumps updated_at, so an app tab that still holds an older copy shows its normal
-- "Another tab or device saved newer changes" banner instead of overwriting the widget's change.
-- Reload the app to see where the widget left the session.

create or replace function p25_done(p_it jsonb) returns boolean
language sql immutable as $$ select coalesce((p_it->>'done')::boolean, false) $$;

create or replace function p25_locked(p_it jsonb, p_today text) returns boolean
language sql immutable as $$
  select coalesce((p_it->>'failed')::boolean, false) and coalesce(p_it->>'failedDate', '') = p_today $$;

create or replace function p25_dur(p_it jsonb) returns int
language sql immutable as $$
  select (case when coalesce(p_it->>'durationMin', '') ~ '^[0-9]+(\.[0-9]+)?$'
                and (p_it->>'durationMin')::numeric > 0
               then (p_it->>'durationMin')::numeric else 5 end * 60)::int $$;

-- resetKeyFor() in js/checklists.js
create or replace function p25_period_key(p_freq text, p_day date) returns text
language sql immutable as $$
  select case p_freq
    when 'daily'   then to_char(p_day, 'YYYY-MM-DD')
    when 'weekly'  then to_char(p_day - (extract(isodow from p_day)::int - 1), 'YYYY-MM-DD')
    when 'monthly' then to_char(p_day, 'YYYY-MM')
    when 'yearly'  then to_char(p_day, 'YYYY')
    else null end $$;

create or replace function p25_is_dailies(p_list jsonb) returns boolean
language sql immutable as $$ select lower(trim(coalesce(p_list->>'group', ''))) = 'dailies' $$;

-- getGateItem(): the id (as stored, string or number) of the task blocking its checklist, or null
create or replace function p25_gate(p_list jsonb, p_today text) returns jsonb
language sql immutable as $$
  select i->'id'
  from jsonb_array_elements(coalesce(p_list->'items', '[]'::jsonb)) with ordinality as t(i, o)
  where coalesce((i->>'skipCount')::numeric, 0) + coalesce((i->>'undoCount')::numeric, 0) >= 3
    and not p25_done(i) and not p25_locked(i, p_today)
  order by o limit 1 $$;

-- {ci, ii, item} of a task by checklist id and item id (compared as text), or null
create or replace function p25_find(p_lists jsonb, p_cid text, p_iid text) returns jsonb
language sql immutable as $$
  select jsonb_build_object('ci', co - 1, 'ii', io - 1, 'item', i)
  from jsonb_array_elements(p_lists) with ordinality as a(c, co),
       jsonb_array_elements(coalesce(c->'items', '[]'::jsonb)) with ordinality as b(i, io)
  where c->>'id' = p_cid and i->>'id' = p_iid
  limit 1 $$;

-- buildDailiesQueue()
create or replace function p25_dailies_queue(p_lists jsonb, p_today text) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_agg(jsonb_build_object('checklistId', c->'id', 'itemId', i->'id') order by co, io), '[]'::jsonb)
  from jsonb_array_elements(p_lists) with ordinality as a(c, co),
       jsonb_array_elements(coalesce(c->'items', '[]'::jsonb)) with ordinality as b(i, io)
  where p25_is_dailies(c) and not p25_done(i) and not p25_locked(i, p_today) $$;

create or replace function p25_queue_without(p_queue jsonb, p_cid text, p_iid text) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_agg(e order by o), '[]'::jsonb)
  from jsonb_array_elements(coalesce(p_queue, '[]'::jsonb)) with ordinality as t(e, o)
  where not (e->>'checklistId' = p_cid and e->>'itemId' = p_iid) $$;

-- advanceCombinedQueue(), gate first: {cid, iid, item, queue} or null
create or replace function p25_next_combined(p_lists jsonb, p_queue jsonb, p_today text) returns jsonb
language plpgsql immutable as $$
declare
  v_q jsonb := coalesce(p_queue, '[]'::jsonb);
  v_e jsonb; v_f jsonb; v_list jsonb; v_gate jsonb; v_g jsonb;
begin
  while jsonb_array_length(v_q) > 0 loop
    v_e := v_q->0;
    v_f := p25_find(p_lists, v_e->>'checklistId', v_e->>'itemId');
    if v_f is null or p25_done(v_f->'item') or p25_locked(v_f->'item', p_today) then
      v_q := v_q - 0;
      continue;
    end if;
    v_list := p_lists->((v_f->>'ci')::int);
    v_gate := p25_gate(v_list, p_today);
    if v_gate is not null and (v_gate #>> '{}') <> (v_e->>'itemId') then
      v_g := p25_find(p_lists, v_e->>'checklistId', v_gate #>> '{}');
      return jsonb_build_object('cid', v_list->'id', 'iid', v_gate, 'item', v_g->'item',
        'queue', p25_queue_without(v_q, v_e->>'checklistId', v_gate #>> '{}'));
    end if;
    return jsonb_build_object('cid', v_list->'id', 'iid', v_f->'item'->'id', 'item', v_f->'item', 'queue', v_q - 0);
  end loop;
  return null;
end $$;

-- nextSinglePlayItem(), gate first: {cid, iid, item} or null
create or replace function p25_next_single(p_lists jsonb, p_cid text, p_skipped jsonb, p_deferred jsonb, p_today text) returns jsonb
language plpgsql immutable as $$
declare
  v_list jsonb; v_pick jsonb; v_gate jsonb;
begin
  select c into v_list from jsonb_array_elements(p_lists) as a(c) where c->>'id' = p_cid limit 1;
  if v_list is null then return null; end if;
  select i into v_pick
  from jsonb_array_elements(coalesce(v_list->'items', '[]'::jsonb)) with ordinality as t(i, o)
  where not p25_done(i) and not p25_locked(i, p_today)
    and not coalesce(p_skipped, '[]'::jsonb) @> jsonb_build_array(i->'id')
  order by (case when coalesce(p_deferred, '[]'::jsonb) @> jsonb_build_array(i->'id') then 1 else 0 end),
           (select d.o from jsonb_array_elements(coalesce(p_deferred, '[]'::jsonb)) with ordinality as d(x, o) where d.x = i->'id' limit 1) nulls first,
           o
  limit 1;
  if v_pick is null then return null; end if;
  v_gate := p25_gate(v_list, p_today);
  if v_gate is not null and (v_gate #>> '{}') <> (v_pick->>'id') then
    select i into v_pick from jsonb_array_elements(v_list->'items') as t(i) where i->'id' = v_gate limit 1;
  end if;
  return jsonb_build_object('cid', v_list->'id', 'iid', v_pick->'id', 'item', v_pick);
end $$;

-- setItemDone() side effects, without its gate check (the caller does that)
create or replace function p25_set_done(p_data jsonb, p_ci int, p_ii int, p_done boolean, p_today text, p_period_key text) returns jsonb
language plpgsql immutable as $$
declare
  v_data jsonb := p_data; v_list jsonb; v_item jsonb; v_exp numeric;
  v_total int; v_donect int; v_hi int; v_pct numeric;
begin
  v_item := v_data->'checklists'->p_ci->'items'->p_ii;
  if p25_done(v_item) = p_done then return v_data; end if;
  if p_done then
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

  if v_data ? 'checklistExp' then
    v_exp := coalesce((v_data->>'checklistExp')::numeric, 0);
  else
    select count(*) into v_exp
    from jsonb_array_elements(v_data->'checklists') as c(l),
         jsonb_array_elements(coalesce(l->'items', '[]'::jsonb)) as t(i)
    where p25_done(i);
  end if;
  v_exp := greatest(0, v_exp + case when p_done then 1 else -1 end);

  v_data := jsonb_set(v_data, array['checklists', p_ci::text, 'items', p_ii::text], v_item);
  v_data := jsonb_set(v_data, '{checklistExp}', to_jsonb(v_exp));
  v_list := v_data->'checklists'->p_ci;
  if p_period_key is not null and v_list->>'lastResetKey' is null then
    v_data := jsonb_set(v_data, array['checklists', p_ci::text, 'lastResetKey'], to_jsonb(p_period_key));
  end if;

  -- syncChecklistHabitLink(): only ever marks a completion, never removes one
  if p_done and coalesce(v_list->>'linkedHabitId', '') <> '' then
    select count(*), count(*) filter (where p25_done(i)) into v_total, v_donect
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
  return v_data;
end $$;

create or replace function dailies_play(
  p_action       text,
  p_today        text,
  p_checklist_id text default null,
  p_item_id      text default null
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_data jsonb; v_lists jsonb; v_s jsonb; v_c jsonb; v_f jsonb; v_list jsonb; v_it jsonb;
  v_gate jsonb; v_next jsonb; v_queue jsonb; v_log jsonb; v_skipped jsonb; v_deferred jsonb;
  v_day date := p_today::date;
  v_now bigint := floor(extract(epoch from clock_timestamp()) * 1000);
  v_ci int; v_ii int; v_elapsed int; v_combined boolean; v_moving boolean;
  v_status text := 'ok'; v_started jsonb;
begin
  select data into v_data from app_data where id = 'shared' for update;
  if v_data is null then
    return jsonb_build_object('status', 'missing');
  end if;
  v_lists := coalesce(v_data->'checklists', '[]'::jsonb);

  -- a Dailies checklist whose period has ended but that the app has not rolled over yet: the
  -- rollover (missStreak, history) is the app's job, so do nothing until the app has been opened
  if p_action <> 'stop' then
    for v_c in select c from jsonb_array_elements(v_lists) as a(c) where p25_is_dailies(c) loop
      if v_c->>'lastResetKey' is not null
         and p25_period_key(v_c->>'resetFreq', v_day) is not null
         and v_c->>'lastResetKey' <> p25_period_key(v_c->>'resetFreq', v_day) then
        return jsonb_build_object('status', 'stale');
      end if;
    end loop;
  end if;

  v_s := v_data->'playSession';
  if jsonb_typeof(v_s) is distinct from 'object' then v_s := null; end if;

  if p_action in ('start', 'reset') then
    v_queue := p25_dailies_queue(v_lists, p_today);
    v_next := p25_next_combined(v_lists, v_queue, p_today);
    if v_next is null then
      v_data := jsonb_set(v_data, '{playSession}', 'null'::jsonb);
      v_status := 'empty';
    else
      v_data := jsonb_set(v_data, '{playSession}', jsonb_build_object(
        'combined', true, 'checklistId', v_next->'cid', 'itemId', v_next->'iid',
        'startedAt', v_now, 'durationSec', p25_dur(v_next->'item'),
        'sessionStartedAt', v_now, 'checklistStartedAt', v_now,
        'log', '[]'::jsonb, 'skippedIds', '[]'::jsonb,
        'queue', v_next->'queue', 'totalCt', jsonb_array_length(v_queue)));
    end if;

  elsif p_action = 'stop' then
    v_data := jsonb_set(v_data, '{playSession}', 'null'::jsonb);

  elsif p_action in ('check', 'skip', 'fail') then
    if v_s is null then
      return jsonb_build_object('status', 'nosession');
    end if;
    -- the widget acted on a task the session has since moved past (the app moved on): no change
    if p_item_id is not null and ((v_s->>'itemId') is distinct from p_item_id
                                  or (v_s->>'checklistId') is distinct from p_checklist_id) then
      return jsonb_build_object('status', 'moved');
    end if;
    v_combined := coalesce((v_s->>'combined')::boolean, false);
    v_elapsed := greatest(0, round((v_now - coalesce((v_s->>'startedAt')::numeric, v_now)) / 1000))::int;
    v_log := coalesce(v_s->'log', '[]'::jsonb);
    v_skipped := coalesce(v_s->'skippedIds', '[]'::jsonb);
    v_deferred := coalesce(v_s->'deferredIds', '[]'::jsonb);
    v_f := p25_find(v_lists, v_s->>'checklistId', v_s->>'itemId');
    if v_f is not null then
      v_ci := (v_f->>'ci')::int; v_ii := (v_f->>'ii')::int; v_it := v_f->'item'; v_list := v_lists->v_ci;
      if p_action = 'check' then
        if not p25_done(v_it) then
          v_gate := p25_gate(v_list, p_today);
          if v_gate is not null and (v_gate #>> '{}') <> (v_it->>'id') then
            -- handlePlayCheck(): bounce to the gate task
            v_data := jsonb_set(v_data, '{playSession,itemId}', v_gate);
            update app_data set data = v_data, updated_at = now() where id = 'shared';
            return jsonb_build_object('status', 'gated');
          end if;
          v_data := p25_set_done(v_data, v_ci, v_ii, true, p_today, p25_period_key(v_list->>'resetFreq', v_day));
          v_log := v_log || jsonb_build_array(jsonb_build_object('text', v_it->'text', 'elapsedSec', v_elapsed, 'checklistId', v_list->'id'));
        end if;
      elsif p_action = 'fail' then
        -- handlePlayFailed() / setItemFailed(): locked as undone for today, then move on as Skip does
        -- (but not into skippedIds, which the app records for Skip only)
        v_it := jsonb_set(v_it, '{failed}', 'true'::jsonb);
        v_it := jsonb_set(v_it, '{failedDate}', to_jsonb(p_today));
        v_it := jsonb_set(v_it, '{failCount}', to_jsonb(coalesce((v_it->>'failCount')::numeric, 0) + 1));
        v_data := jsonb_set(v_data, array['checklists', v_ci::text, 'items', v_ii::text], v_it);
        v_log := v_log || jsonb_build_array(jsonb_build_object('text', v_it->'text', 'elapsedSec', v_elapsed, 'failed', true, 'checklistId', v_list->'id'));
      else
        v_it := jsonb_set(v_it, '{skipCount}', to_jsonb(coalesce((v_it->>'skipCount')::numeric, 0) + 1));
        v_data := jsonb_set(v_data, array['checklists', v_ci::text, 'items', v_ii::text], v_it);
        v_log := v_log || jsonb_build_array(jsonb_build_object('text', v_it->'text', 'elapsedSec', v_elapsed, 'skipped', true, 'checklistId', v_list->'id'));
        v_skipped := v_skipped || jsonb_build_array(v_it->'id');
      end if;
      v_lists := v_data->'checklists';
    end if;

    -- advancePlaySession()
    if v_combined then
      v_next := p25_next_combined(v_lists, v_s->'queue', p_today);
    else
      v_next := p25_next_single(v_lists, v_s->>'checklistId', v_skipped, v_deferred, p_today);
    end if;
    if v_next is null then
      v_data := jsonb_set(v_data, '{playSession}', 'null'::jsonb);
      v_status := 'complete';
    elsif v_combined then
      v_moving := (v_next->>'cid') <> (v_s->>'checklistId')
        and not exists (select 1 from jsonb_array_elements(v_next->'queue') as q(e) where e->>'checklistId' = v_s->>'checklistId');
      v_started := coalesce(v_s->'sessionStartedAt', v_s->'startedAt', to_jsonb(v_now));
      v_data := jsonb_set(v_data, '{playSession}', jsonb_build_object(
        'combined', true, 'checklistId', v_next->'cid', 'itemId', v_next->'iid',
        'startedAt', v_now, 'durationSec', p25_dur(v_next->'item'),
        'sessionStartedAt', v_started,
        'checklistStartedAt', case when v_moving then to_jsonb(v_now) else coalesce(v_s->'checklistStartedAt', v_started) end,
        'log', v_log, 'skippedIds', v_skipped, 'queue', v_next->'queue',
        'totalCt', coalesce(v_s->'totalCt', to_jsonb(jsonb_array_length(v_next->'queue') + 1))));
    else
      v_started := coalesce(v_s->'sessionStartedAt', v_s->'startedAt', to_jsonb(v_now));
      v_data := jsonb_set(v_data, '{playSession}', jsonb_build_object(
        'checklistId', v_next->'cid', 'itemId', v_next->'iid',
        'startedAt', v_now, 'durationSec', p25_dur(v_next->'item'),
        'sessionStartedAt', v_started, 'log', v_log, 'skippedIds', v_skipped,
        'deferredIds', coalesce((select jsonb_agg(d order by o) from jsonb_array_elements(v_deferred) with ordinality as t(d, o) where d <> v_next->'iid'), '[]'::jsonb)));
    end if;

  elsif p_action = 'undo' then
    v_f := p25_find(v_lists, p_checklist_id, p_item_id);
    if v_f is null then
      return jsonb_build_object('status', 'missing');
    end if;
    v_ci := (v_f->>'ci')::int; v_ii := (v_f->>'ii')::int; v_it := v_f->'item'; v_list := v_lists->v_ci;
    v_data := p25_set_done(v_data, v_ci, v_ii, false, p_today, null);
    v_lists := v_data->'checklists';
    if v_s is not null and coalesce((v_s->>'combined')::boolean, false) then
      -- the task that was current goes back to the front of the queue, the undone one is current
      v_queue := p25_queue_without(v_s->'queue', p_checklist_id, p_item_id);
      if v_s->'itemId' is not null and not ((v_s->>'checklistId') = p_checklist_id and (v_s->>'itemId') = p_item_id) then
        v_queue := jsonb_build_array(jsonb_build_object('checklistId', v_s->'checklistId', 'itemId', v_s->'itemId')) || v_queue;
      end if;
      v_log := coalesce(v_s->'log', '[]'::jsonb);
      if jsonb_array_length(v_log) > 0 then v_log := v_log - (-1); end if;
      v_data := jsonb_set(v_data, '{playSession}', v_s || jsonb_build_object(
        'checklistId', v_list->'id', 'itemId', v_it->'id', 'startedAt', v_now,
        'durationSec', p25_dur(v_it), 'queue', v_queue, 'log', v_log));
    elsif v_s is not null and (v_s->>'checklistId') = p_checklist_id then
      v_data := jsonb_set(v_data, '{playSession}', v_s || jsonb_build_object(
        'itemId', v_it->'id', 'startedAt', v_now, 'durationSec', p25_dur(v_it)));
    elsif v_s is null then
      v_queue := p25_queue_without(p25_dailies_queue(v_lists, p_today), p_checklist_id, p_item_id);
      v_data := jsonb_set(v_data, '{playSession}', jsonb_build_object(
        'combined', true, 'checklistId', v_list->'id', 'itemId', v_it->'id',
        'startedAt', v_now, 'durationSec', p25_dur(v_it),
        'sessionStartedAt', v_now, 'checklistStartedAt', v_now,
        'log', '[]'::jsonb, 'skippedIds', '[]'::jsonb,
        'queue', v_queue, 'totalCt', jsonb_array_length(v_queue) + 1));
    end if;

  else
    return jsonb_build_object('status', 'unknown');
  end if;

  update app_data set data = v_data, updated_at = now() where id = 'shared';
  return jsonb_build_object('status', v_status);
end;
$$;

-- No GRANT needed: as with checklist_set_item_done(), Postgres grants EXECUTE to PUBLIC by default,
-- and the "Anyone can read and write" policy on app_data covers the read and update inside.
