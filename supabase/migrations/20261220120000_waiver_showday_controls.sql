-- Waiver show-day skip + commissioner on/off and day controls.
-- Branch feat/waiver-showday-controls. NOT applied to live until Brian approves.
--
-- Settings (public.settings, text values; defaults apply when the key is missing):
--   waivers_enabled    'true' | 'false'         default 'true'
--   waivers_skip_days  comma list of SHOW NIGHTS, 0=Sun..6=Sat  default '3,6' (Wed & Sat nights).
--                      A show night's run happens at 3:00 AM ET the NEXT morning, so skipping Wed
--                      skips Thursday 3:00 AM ET, and skipping Sat skips Sunday 3:00 AM ET.
--
-- set_waiver_schedule(p_token, p_enabled, p_skip_days)  commissioner only (session token).
-- run_scheduled_waivers(p_now)  + unchanged no-arg run_scheduled_waivers() used by pg_cron: skips when paused
--                          or when today (ET) is a skipped day, otherwise the existing 3:00 AM ET /
--                          once-per-ET-date logic in waiver_run_at.
-- waiver_next_run(p_now)   now returns jsonb {enabled, skip_days, next_run_at, paused_reason}.
--                          (The app never called the old timestamptz version.)
-- The commissioner's manual "Run Waivers Now" (process_waivers) is unchanged and still works any day.

-- ---------- read current schedule settings (with defaults) ----------
create or replace function public.waiver_schedule_settings()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_en text;
  v_skip text;
  v_days int[] := '{}';
  x text;
begin
  select value into v_en from public.settings where key = 'waivers_enabled';
  select value into v_skip from public.settings where key = 'waivers_skip_days';
  if v_skip is null then
    v_days := '{3,6}'::int[];
  else
    foreach x in array string_to_array(v_skip, ',') loop
      x := btrim(x);
      if x ~ '^[0-6]$' and not (x::int = any (v_days)) then v_days := v_days || x::int; end if;
    end loop;
  end if;
  select coalesce(array_agg(d order by d), '{}'::int[]) into v_days from unnest(v_days) d;
  return jsonb_build_object(
    'enabled', lower(btrim(coalesce(v_en, 'true'))) not in ('false', 'f', '0', 'off', 'no'),
    'skip_days', to_jsonb(v_days));
end $$;
revoke all on function public.waiver_schedule_settings() from public, anon, authenticated;

-- ---------- next automatic run, honoring paused + skipped days ----------
drop function if exists public.waiver_next_run(timestamptz);
create function public.waiver_next_run(p_now timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  s jsonb := public.waiver_schedule_settings();
  v_enabled boolean := (s->>'enabled')::boolean;
  v_skip int[] := array(select jsonb_array_elements_text(s->'skip_days')::int);
  v_et timestamp := p_now at time zone 'America/New_York';
  v_day date;
  v_cand timestamp;
  i int;
  v_next timestamptz := null;
begin
  if v_enabled and coalesce(array_length(v_skip, 1), 0) < 7 then
    for i in 0..14 loop
      v_day := v_et::date + i;
      v_cand := v_day::timestamp + interval '3 hours';
      if v_cand > v_et and not (extract(dow from (v_day - 1))::int = any (v_skip)) then
        v_next := v_cand at time zone 'America/New_York';
        exit;
      end if;
    end loop;
  end if;
  return jsonb_build_object(
    'enabled', v_enabled,
    'skip_days', s->'skip_days',
    'next_run_at', v_next,
    'paused_reason', case when not v_enabled then 'disabled'
                          when v_next is null then 'all_days_skipped'
                          else null end);
end $$;
grant execute on function public.waiver_next_run(timestamptz) to anon, authenticated;

-- ---------- nightly 3:00 AM ET (called by pg_cron at 07:00 and 08:00 UTC) ----------
create or replace function public.run_scheduled_waivers(p_now timestamptz)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_now timestamptz := coalesce(p_now, clock_timestamp());
  v_et timestamp := v_now at time zone 'America/New_York';
  s jsonb;
  -- A 3:00 AM ET run belongs to the previous evening's show night (3 AM ET = midnight PT).
  v_dow int := extract(dow from (v_et::date - 1))::int;
begin
  -- Only gate the scheduled hour; outside it, keep the old "not_3am_et" answer.
  if extract(hour from v_et) = 3 then
    s := public.waiver_schedule_settings();
    if not (s->>'enabled')::boolean then
      return jsonb_build_object('ok', true, 'skipped', true, 'reason', 'disabled');
    end if;
    if v_dow = any (array(select jsonb_array_elements_text(s->'skip_days')::int)) then
      return jsonb_build_object('ok', true, 'skipped', true, 'reason', 'skipped_day', 'dow', v_dow);
    end if;
  end if;
  return public.waiver_run_at('scheduled', v_now);
end $$;
revoke all on function public.run_scheduled_waivers(timestamptz) from public, anon, authenticated;

-- pg_cron calls run_scheduled_waivers() with no arguments; keep that signature and route it here.
create or replace function public.run_scheduled_waivers()
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  return public.run_scheduled_waivers(clock_timestamp());
end $$;
revoke all on function public.run_scheduled_waivers() from public, anon, authenticated;

-- ---------- commissioner: save the schedule ----------
create or replace function public.set_waiver_schedule(p_token text, p_enabled boolean, p_skip_days integer[])
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  t public.teams;
  v_days int[];
begin
  t := public.aew_session_team(p_token);
  if t.pin is null then return jsonb_build_object('ok', false, 'code', 'no_session', 'message', 'Please log in again.'); end if;
  if not coalesce(t.is_commissioner, false) then return jsonb_build_object('ok', false, 'code', 'not_commissioner', 'message', 'Only the commissioner can change the waiver schedule.'); end if;
  if p_enabled is null then return jsonb_build_object('ok', false, 'code', 'bad_enabled', 'message', 'Choose ON or PAUSED.'); end if;
  p_skip_days := coalesce(p_skip_days, '{}'::int[]);
  if exists (select 1 from unnest(p_skip_days) d where d is null or d < 0 or d > 6) then
    return jsonb_build_object('ok', false, 'code', 'bad_day', 'message', 'Days must be 0 (Sun) through 6 (Sat).');
  end if;
  select coalesce(array_agg(distinct d order by d), '{}'::int[]) into v_days from unnest(p_skip_days) d;

  insert into public.settings (key, value) values ('waivers_enabled', case when p_enabled then 'true' else 'false' end)
  on conflict (key) do update set value = excluded.value;
  insert into public.settings (key, value) values ('waivers_skip_days', array_to_string(v_days, ','))
  on conflict (key) do update set value = excluded.value;

  return jsonb_build_object('ok', true) || public.waiver_next_run(now());
end $$;
revoke all on function public.set_waiver_schedule(text, boolean, integer[]) from public;
grant execute on function public.set_waiver_schedule(text, boolean, integer[]) to anon, authenticated;
