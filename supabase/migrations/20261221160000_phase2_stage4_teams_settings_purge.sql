-- Phase 2, Stage 4 (Final): Token-checked RPCs & RLS lockdown for teams, settings, and purge_log.
-- Completes 26/26 public tables locked with zero direct client table writes.
-- Zero UX changes. Existing SECURITY DEFINER RPCs (login_with_pin, add_league_team,
-- commish_set_team_pin, change_my_pin, delete_league_team, save_waiver_claims, process_waivers,
-- run_scheduled_waivers, make_draft_pick, activate_waiver_disrupter, cleanup_past_calendar_shows)
-- and the teams_default_credential trigger continue working seamlessly.

begin;

-- ============================================================================
-- 1. Owner-scoped RPCs
-- ============================================================================

create or replace function public.draft_presence_heartbeat(
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_ts text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  v_team := public.require_owner_session(p_token);
  insert into public.settings (key, value)
  values ('draft_present_' || v_team.pin, v_ts)
  on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true, 'pin', v_team.pin, 'at', v_ts);
end;
$$;
revoke all on function public.draft_presence_heartbeat(text) from public;
grant execute on function public.draft_presence_heartbeat(text) to anon, authenticated;

create or replace function public.save_team_name(
  p_token text,
  p_pin text,
  p_team_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_target text := trim(coalesce(p_pin, ''));
begin
  v_team := public.require_owner_session(p_token);
  if v_target = '' then v_target := v_team.pin; end if;
  if v_target <> v_team.pin and not coalesce(v_team.is_commissioner, false) then
    raise exception 'You can only change your own team name.' using errcode = '42501';
  end if;

  update public.teams
     set team_name = nullif(trim(coalesce(p_team_name, '')), '')
   where pin = v_target;

  return jsonb_build_object('ok', true, 'pin', v_target);
end;
$$;
revoke all on function public.save_team_name(text, text, text) from public;
grant execute on function public.save_team_name(text, text, text) to anon, authenticated;

-- ============================================================================
-- 2. Purge RPCs (scheduled auto-purge verified server-side; manual purge commish-only)
-- ============================================================================

create or replace function public.claim_scheduled_purge(
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_when_str text;
  v_when timestamptz;
begin
  perform public.require_owner_session(p_token);

  select value into v_when_str from public.settings where key = 'next_purge_at';
  if trim(coalesce(v_when_str, '')) = '' then
    return jsonb_build_object('ok', true, 'claimed', false);
  end if;

  begin
    v_when := v_when_str::timestamptz;
  exception when others then
    return jsonb_build_object('ok', true, 'claimed', false);
  end;

  if now() < v_when then
    return jsonb_build_object('ok', true, 'claimed', false);
  end if;

  insert into public.purge_log (scheduled_for, ran_at)
  values (v_when_str, now())
  on conflict (scheduled_for) do nothing;

  return jsonb_build_object('ok', true, 'claimed', found, 'scheduled_for', v_when_str);
end;
$$;
revoke all on function public.claim_scheduled_purge(text) from public;
grant execute on function public.claim_scheduled_purge(text) to anon, authenticated;

create or replace function public.execute_purge(
  p_token text,
  p_auto boolean default false,
  p_scheduled_for text default null,
  p_victim_pins text[] default null,
  p_east_pin text default null,
  p_west_pin text default null,
  p_victims jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_when_str text;
  v_pin text;
begin
  if coalesce(p_auto, false) then
    perform public.require_owner_session(p_token);
    select value into v_when_str from public.settings where key = 'next_purge_at';
    if trim(coalesce(v_when_str, '')) = '' or v_when_str <> coalesce(p_scheduled_for, '') then
      raise exception 'Scheduled purge mismatch.' using errcode = '42501';
    end if;
    if now() < v_when_str::timestamptz then
      raise exception 'Scheduled purge time has not arrived.' using errcode = '42501';
    end if;
    if not exists (
      select 1 from public.purge_log
       where scheduled_for = p_scheduled_for
         and east_pin is null and west_pin is null and victims is null
    ) then
      raise exception 'Scheduled purge already completed or not claimed.' using errcode = '42501';
    end if;
  else
    perform public.require_commish_session(p_token);
  end if;

  foreach v_pin in array coalesce(p_victim_pins, '{}'::text[]) loop
    update public.teams
       set roster = '{}'::text[],
           purged = true
     where pin = v_pin;
  end loop;

  if trim(coalesce(p_scheduled_for, '')) <> '' then
    update public.purge_log
       set east_pin = p_east_pin,
           west_pin = p_west_pin,
           victims = p_victims
     where scheduled_for = p_scheduled_for;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.execute_purge(text, boolean, text, text[], text, text, jsonb) from public;
grant execute on function public.execute_purge(text, boolean, text, text[], text, text, jsonb) to anon, authenticated;

-- ============================================================================
-- 3. Commissioner Settings & Team Update RPCs
-- ============================================================================

create or replace function public.commish_upsert_settings(
  p_token text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_elem jsonb;
  v_key text;
  v_cnt integer := 0;
begin
  perform public.require_commish_session(p_token);
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Expected JSON array of setting rows.' using errcode = '22023';
  end if;

  for v_elem in select * from jsonb_array_elements(p_rows) loop
    v_key := trim(coalesce(v_elem->>'key', ''));
    if v_key = '' then continue; end if;
    insert into public.settings (key, value)
    values (v_key, coalesce(v_elem->>'value', ''))
    on conflict (key) do update set value = excluded.value;
    v_cnt := v_cnt + 1;
  end loop;

  return jsonb_build_object('ok', true, 'saved', v_cnt);
end;
$$;
revoke all on function public.commish_upsert_settings(text, jsonb) from public;
grant execute on function public.commish_upsert_settings(text, jsonb) to anon, authenticated;

create or replace function public.commish_delete_settings(
  p_token text,
  p_keys text[] default null,
  p_prefixes text[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_pref text;
begin
  perform public.require_commish_session(p_token);

  if p_keys is not null and coalesce(array_length(p_keys, 1), 0) > 0 then
    delete from public.settings where key = any(p_keys);
  end if;

  if p_prefixes is not null then
    foreach v_pref in array p_prefixes loop
      if trim(coalesce(v_pref, '')) <> '' then
        delete from public.settings where key like (v_pref || '%');
      end if;
    end loop;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_delete_settings(text, text[], text[]) from public;
grant execute on function public.commish_delete_settings(text, text[], text[]) to anon, authenticated;

create or replace function public.commish_update_team(
  p_token text,
  p_pin text,
  p_fields jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_pin text := trim(coalesce(p_pin, ''));
  v_has_roster boolean := (p_fields ? 'roster');
  v_has_points boolean := (p_fields ? 'points');
  v_has_delta boolean := (p_fields ? 'last_delta');
  v_has_max boolean := (p_fields ? 'max_roster');
  v_has_div boolean := (p_fields ? 'division');
  v_has_purged boolean := (p_fields ? 'purged');
  v_has_tname boolean := (p_fields ? 'team_name');
  v_roster text[];
begin
  perform public.require_commish_session(p_token);
  if v_pin = '' or p_fields is null or jsonb_typeof(p_fields) <> 'object' then
    raise exception 'Invalid team update payload.' using errcode = '22023';
  end if;

  if v_has_roster then
    select coalesce(array_agg(elem), '{}'::text[])
      into v_roster
      from jsonb_array_elements_text(coalesce(p_fields->'roster', '[]'::jsonb)) as elem;
  end if;

  if v_pin = '*' then
    update public.teams
       set roster     = case when v_has_roster then v_roster else roster end,
           points     = case when v_has_points then (p_fields->>'points')::integer else points end,
           last_delta = case when v_has_delta then (p_fields->>'last_delta')::integer else last_delta end,
           max_roster = case when v_has_max then (p_fields->>'max_roster')::integer else max_roster end,
           division   = case when v_has_div then nullif(trim(coalesce(p_fields->>'division', '')), '') else division end,
           purged     = case when v_has_purged then (p_fields->>'purged')::boolean else purged end,
           team_name  = case when v_has_tname then nullif(trim(coalesce(p_fields->>'team_name', '')), '') else team_name end
     where pin <> '';
  else
    update public.teams
       set roster     = case when v_has_roster then v_roster else roster end,
           points     = case when v_has_points then (p_fields->>'points')::integer else points end,
           last_delta = case when v_has_delta then (p_fields->>'last_delta')::integer else last_delta end,
           max_roster = case when v_has_max then (p_fields->>'max_roster')::integer else max_roster end,
           division   = case when v_has_div then nullif(trim(coalesce(p_fields->>'division', '')), '') else division end,
           purged     = case when v_has_purged then (p_fields->>'purged')::boolean else purged end,
           team_name  = case when v_has_tname then nullif(trim(coalesce(p_fields->>'team_name', '')), '') else team_name end
     where pin = v_pin;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_update_team(text, text, jsonb) from public;
grant execute on function public.commish_update_team(text, text, jsonb) to anon, authenticated;

-- ============================================================================
-- 4. RLS Lockdown on teams, settings, and purge_log (SELECT-only for anon/authenticated)
-- ============================================================================

alter table public.teams enable row level security;
drop policy if exists "read teams" on public.teams;
create policy "read teams" on public.teams
  for select to anon, authenticated using (true);

alter table public.settings enable row level security;
drop policy if exists "read settings" on public.settings;
create policy "read settings" on public.settings
  for select to anon, authenticated using (true);

drop policy if exists "write purge_log" on public.purge_log;
drop policy if exists "read purge_log" on public.purge_log;
create policy "read purge_log" on public.purge_log
  for select to anon, authenticated using (true);

commit;
