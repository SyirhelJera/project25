-- Reminders (README, "Reminders"). Run once in the Supabase SQL editor, AFTER deploying the
-- push-reminders function and setting its secrets. Safe to run again. To stop everything:
--   select cron.unschedule('p25-reminders');
--
-- Before running: put this project's URL, its anon key and your PUSH_CRON_SECRET in the three
-- vault.create_secret lines at the bottom, and run those once by themselves. Don't commit them here.

create table if not exists public.push_subscriptions (
  endpoint     text primary key,
  p256dh       text not null,
  auth         text not null,
  tz           text not null,
  morning      text not null,
  evening      text not null,
  last_morning date,
  last_evening date,
  tested_at    timestamptz,
  created_at   timestamptz not null default now()
);

-- Unlike app_data, nothing in a browser may read this: whoever holds a subscription can send to that
-- phone. Row level security with no policy refuses everyone but the service role.
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('p25-reminders', '*/5 * * * *', $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'p25_project_url') || '/functions/v1/push-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'p25_anon_key'),
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'p25_cron_secret')),
    body    := '{"action":"tick"}'::jsonb
  )
$$);

-- select vault.create_secret('https://YOUR-PROJECT.supabase.co', 'p25_project_url');
-- select vault.create_secret('YOUR-ANON-KEY', 'p25_anon_key');
-- select vault.create_secret('YOUR-PUSH_CRON_SECRET', 'p25_cron_secret');
