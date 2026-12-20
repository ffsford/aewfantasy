-- Calendar cleanup: automatically delete past shows after they happen.
--
-- Rules
--   * A show stays in calendar_events through its show day AND the next day (Eastern time).
--     The Calendar page itself hides a show the day after it airs (frontend filter in app.js),
--     so nobody sees past shows. The extra day is kept in the database on purpose:
--     the commissioner's Show Results Import looks up calendar shows from "today or yesterday"
--     (dueShowsForImport / auto draft for due shows, "Pull from calendar" list). Deleting a
--     show the morning after would break that lookup before results are entered.
--   * Cleanup runs daily at 4:00 AM Eastern via pg_cron (08:00 UTC in summer, 09:00 UTC in
--     winter); the function only acts during the 4 AM ET hour, so DST is handled.
--   * Deleted rows are copied to calendar_events_archive first, so nothing is lost.
--   * Undated events (event_date is null) are never deleted.
-- Nothing else in the database references calendar_events (no foreign keys, views or functions).

create table if not exists public.calendar_events_archive (
  id uuid primary key,
  name text,
  event_type text,
  frequency text,
  day_of_week integer,
  event_date date,
  notes text,
  created_at timestamptz,
  archived_at timestamptz not null default now()
);
alter table public.calendar_events_archive enable row level security;
revoke all on table public.calendar_events_archive from public, anon, authenticated;

create or replace function public.cleanup_past_calendar_shows(p_now timestamptz default clock_timestamp())
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (p_now at time zone 'America/New_York')::date;
  v_n integer := 0;
begin
  with gone as (
    delete from public.calendar_events
    where event_date is not null
      and event_date < v_today - 1
    returning id, name, event_type, frequency, day_of_week, event_date, notes, created_at
  )
  insert into public.calendar_events_archive (id, name, event_type, frequency, day_of_week, event_date, notes, created_at)
  select id, name, event_type, frequency, day_of_week, event_date, notes, created_at from gone
  on conflict (id) do update set archived_at = now();
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke all on function public.cleanup_past_calendar_shows(timestamptz) from public, anon, authenticated;

create or replace function public.run_scheduled_calendar_cleanup()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Scheduled at 08:00 and 09:00 UTC; only the one that is 4 AM in New York does the cleanup.
  if extract(hour from (clock_timestamp() at time zone 'America/New_York')) <> 4 then
    return 0;
  end if;
  return public.cleanup_past_calendar_shows(clock_timestamp());
end $$;

revoke all on function public.run_scheduled_calendar_cleanup() from public, anon, authenticated;

-- One-time cleanup when this migration is applied (same rule).
select public.cleanup_past_calendar_shows();

-- Daily schedule.
do $cron$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    if exists (select 1 from cron.job where jobname = 'aew-calendar-cleanup-4am-et') then
      perform cron.unschedule('aew-calendar-cleanup-4am-et');
    end if;
    perform cron.schedule('aew-calendar-cleanup-4am-et', '0 8,9 * * *', 'select public.run_scheduled_calendar_cleanup()');
  else
    raise notice 'pg_cron not available here; schedule skipped';
  end if;
end
$cron$;
