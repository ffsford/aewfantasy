-- Phase 2, Stage 1: Session enforcement helpers + RLS lockdown & RPCs for 10 tables
-- Tables locked (SELECT-only for anon/authenticated; all writes via token-checked SECURITY DEFINER RPCs):
--   Zero-direct-write tables: waiver_reports, fo_history, show_import_matches, show_import_points
--   Feature tables: calendar_events, champions, trade_blocks, draft_autopicks, broadcast_acks, broadcasts
-- Zero UX changes: existing localStorage session tokens (aew_session_v1) continue working seamlessly.
-- Cron jobs (run_scheduled_waivers, run_scheduled_calendar_cleanup) are SECURITY DEFINER owned by postgres and remain unaffected.

begin;

-- ============================================================================
-- 1. Shared internal session-enforcement helpers (NOT callable by clients)
-- ============================================================================

create or replace function public.require_owner_session(p_token text)
returns public.teams
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
begin
  select * into v_team from public.aew_session_team(p_token);
  if v_team.pin is null then
    raise exception 'Invalid or expired session. Please log in again.'
      using errcode = '42501';
  end if;
  return v_team;
end;
$$;
revoke all on function public.require_owner_session(text) from public, anon, authenticated;

create or replace function public.require_commish_session(p_token text)
returns public.teams
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
begin
  v_team := public.require_owner_session(p_token);
  if not coalesce(v_team.is_commissioner, false) then
    raise exception 'Commissioner access required.'
      using errcode = '42501';
  end if;
  return v_team;
end;
$$;
revoke all on function public.require_commish_session(text) from public, anon, authenticated;

-- Fix mutable search_path advisor warnings on existing waiver helpers
do $$
begin
  execute 'alter function public.waiver_norm(text) set search_path = public, pg_temp';
exception when undefined_function then null;
end $$;

do $$
begin
  execute 'alter function public.waiver_claim_pairs(public.claims) set search_path = public, pg_temp';
exception when undefined_function then null;
end $$;

-- ============================================================================
-- 2. Token-checked RPCs for Stage 1 feature tables
-- ============================================================================

-- 2a. Calendar events (commissioner only)
create or replace function public.add_calendar_event(
  p_token text,
  p_name text,
  p_event_type text default 'other',
  p_event_date date default null,
  p_notes text default null,
  p_day_of_week integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_name text := trim(coalesce(p_name, ''));
  v_type text := coalesce(nullif(trim(p_event_type), ''), 'other');
  v_row public.calendar_events%rowtype;
begin
  perform public.require_commish_session(p_token);
  if v_name = '' then
    raise exception 'Event name is required.' using errcode = '22023';
  end if;

  insert into public.calendar_events (name, event_type, frequency, event_date, notes, day_of_week)
  values (v_name, v_type, 'once', p_event_date, nullif(trim(coalesce(p_notes, '')), ''), p_day_of_week)
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;
revoke all on function public.add_calendar_event(text, text, text, date, text, integer) from public;
grant execute on function public.add_calendar_event(text, text, text, date, text, integer) to anon, authenticated;

create or replace function public.update_calendar_event(
  p_token text,
  p_id uuid,
  p_name text,
  p_event_type text default 'other',
  p_event_date date default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_name text := trim(coalesce(p_name, ''));
  v_type text := coalesce(nullif(trim(p_event_type), ''), 'other');
  v_row public.calendar_events%rowtype;
begin
  perform public.require_commish_session(p_token);
  if p_id is null then
    raise exception 'Missing event id.' using errcode = '22023';
  end if;
  if v_name = '' then
    raise exception 'Event name is required.' using errcode = '22023';
  end if;

  update public.calendar_events
     set name = v_name,
         event_type = v_type,
         frequency = 'once',
         event_date = p_event_date,
         notes = nullif(trim(coalesce(p_notes, '')), ''),
         day_of_week = null
   where id = p_id
  returning * into v_row;

  if v_row.id is null then
    return null;
  end if;
  return to_jsonb(v_row);
end;
$$;
revoke all on function public.update_calendar_event(text, uuid, text, text, date, text) from public;
grant execute on function public.update_calendar_event(text, uuid, text, text, date, text) to anon, authenticated;

create or replace function public.delete_calendar_event(
  p_token text,
  p_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  perform public.require_commish_session(p_token);
  if p_id is null then
    raise exception 'Missing event id.' using errcode = '22023';
  end if;
  delete from public.calendar_events where id = p_id;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.delete_calendar_event(text, uuid) from public;
grant execute on function public.delete_calendar_event(text, uuid) to anon, authenticated;

-- 2b. Champions (commissioner only)
create or replace function public.save_champions(
  p_token text,
  p_updates jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_elem jsonb;
  v_count integer := 0;
begin
  perform public.require_commish_session(p_token);
  if p_updates is null or jsonb_typeof(p_updates) <> 'array' then
    raise exception 'Expected JSON array of champion updates.' using errcode = '22023';
  end if;

  for v_elem in select * from jsonb_array_elements(p_updates) loop
    update public.champions
       set wrestler = trim(coalesce(v_elem->>'wrestler', '')),
           updated_at = now()
     where title = v_elem->>'title';
    if found then
      v_count := v_count + 1;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'updated', v_count);
end;
$$;
revoke all on function public.save_champions(text, jsonb) from public;
grant execute on function public.save_champions(text, jsonb) to anon, authenticated;

-- 2c. Trade block (owner's own team only)
create or replace function public.save_trade_block(
  p_token text,
  p_wrestlers text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_list text[] := coalesce(p_wrestlers, '{}'::text[]);
begin
  v_team := public.require_owner_session(p_token);

  insert into public.trade_blocks (pin, wrestlers, updated_at)
  values (v_team.pin, v_list, now())
  on conflict (pin) do update
    set wrestlers = excluded.wrestlers,
        updated_at = now();

  return jsonb_build_object('ok', true, 'pin', v_team.pin, 'wrestlers', to_jsonb(v_list));
end;
$$;
revoke all on function public.save_trade_block(text, text[]) from public;
grant execute on function public.save_trade_block(text, text[]) to anon, authenticated;

-- 2d. Draft Target List / autopicks (owner's own team only)
create or replace function public.save_draft_autopicks(
  p_token text,
  p_ranked text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_ranked text[] := coalesce(p_ranked, '{}'::text[]);
begin
  v_team := public.require_owner_session(p_token);

  insert into public.draft_autopicks (pin, ranked, updated_at)
  values (v_team.pin, v_ranked, now())
  on conflict (pin) do update
    set ranked = excluded.ranked,
        updated_at = now();

  return jsonb_build_object('ok', true, 'pin', v_team.pin, 'count', coalesce(array_length(v_ranked, 1), 0));
end;
$$;
revoke all on function public.save_draft_autopicks(text, text[]) from public;
grant execute on function public.save_draft_autopicks(text, text[]) to anon, authenticated;

-- 2e. Broadcast acknowledgements (owner's own team only)
create or replace function public.ack_broadcasts(
  p_token text,
  p_broadcast_ids integer[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_bid integer;
  v_count integer := 0;
begin
  v_team := public.require_owner_session(p_token);

  foreach v_bid in array coalesce(p_broadcast_ids, '{}'::integer[]) loop
    if exists (select 1 from public.broadcasts where id = v_bid) then
      insert into public.broadcast_acks (broadcast_id, pin, acked_at)
      values (v_bid, v_team.pin, now())
      on conflict (broadcast_id, pin) do update
        set acked_at = now();
      v_count := v_count + 1;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'pin', v_team.pin, 'acked', v_count);
end;
$$;
revoke all on function public.ack_broadcasts(text, integer[]) from public;
grant execute on function public.ack_broadcasts(text, integer[]) to anon, authenticated;

-- 2f. Commissioner broadcasts (all or specific team)
create or replace function public.commish_send_broadcast(
  p_token text,
  p_target text,
  p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_target text := coalesce(nullif(trim(p_target), ''), 'all');
  v_msg text := trim(coalesce(p_message, ''));
  v_row public.broadcasts%rowtype;
begin
  v_team := public.require_commish_session(p_token);
  if v_msg = '' then
    raise exception 'Broadcast message cannot be empty.' using errcode = '22023';
  end if;
  if v_target <> 'all' and not exists (select 1 from public.teams where pin = v_target) then
    raise exception 'Invalid broadcast target.' using errcode = '22023';
  end if;

  insert into public.broadcasts (from_pin, target, message)
  values (v_team.pin, v_target, v_msg)
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id);
end;
$$;
revoke all on function public.commish_send_broadcast(text, text, text) from public;
grant execute on function public.commish_send_broadcast(text, text, text) to anon, authenticated;

-- 2g. Direct team notifications (authenticated owner -> single real team; never 'all')
create or replace function public.send_team_notification(
  p_token text,
  p_target text,
  p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_target text := trim(coalesce(p_target, ''));
  v_msg text := trim(coalesce(p_message, ''));
  v_row public.broadcasts%rowtype;
begin
  v_team := public.require_owner_session(p_token);
  if v_msg = '' then
    raise exception 'Notification message cannot be empty.' using errcode = '22023';
  end if;
  if v_target = '' or v_target = 'all' or not exists (select 1 from public.teams where pin = v_target) then
    raise exception 'Notification target must be a valid team.' using errcode = '42501';
  end if;

  insert into public.broadcasts (from_pin, target, message)
  values (v_team.pin, v_target, v_msg)
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id);
end;
$$;
revoke all on function public.send_team_notification(text, text, text) from public;
grant execute on function public.send_team_notification(text, text, text) to anon, authenticated;

-- ============================================================================
-- 3. RLS Lockdown on all 10 Stage 1 tables (SELECT-only for anon/authenticated)
-- ============================================================================

-- 3a. Tables that already had RLS enabled with wide-open write policies
drop policy if exists "write calendar" on public.calendar_events;
drop policy if exists "read calendar" on public.calendar_events;
create policy "read calendar" on public.calendar_events
  for select to anon, authenticated using (true);

drop policy if exists "write trade_blocks" on public.trade_blocks;
drop policy if exists "read trade_blocks" on public.trade_blocks;
create policy "read trade_blocks" on public.trade_blocks
  for select to anon, authenticated using (true);

drop policy if exists "show_import_matches_all" on public.show_import_matches;
drop policy if exists "read show_import_matches" on public.show_import_matches;
create policy "read show_import_matches" on public.show_import_matches
  for select to anon, authenticated using (true);

drop policy if exists "show_import_points_all" on public.show_import_points;
drop policy if exists "read show_import_points" on public.show_import_points;
create policy "read show_import_points" on public.show_import_points
  for select to anon, authenticated using (true);

-- 3b. Tables that previously had RLS disabled
alter table public.waiver_reports enable row level security;
drop policy if exists "read waiver_reports" on public.waiver_reports;
create policy "read waiver_reports" on public.waiver_reports
  for select to anon, authenticated using (true);

alter table public.fo_history enable row level security;
drop policy if exists "read fo_history" on public.fo_history;
create policy "read fo_history" on public.fo_history
  for select to anon, authenticated using (true);

alter table public.champions enable row level security;
drop policy if exists "read champions" on public.champions;
create policy "read champions" on public.champions
  for select to anon, authenticated using (true);

alter table public.draft_autopicks enable row level security;
drop policy if exists "read draft_autopicks" on public.draft_autopicks;
create policy "read draft_autopicks" on public.draft_autopicks
  for select to anon, authenticated using (true);

alter table public.broadcast_acks enable row level security;
drop policy if exists "read broadcast_acks" on public.broadcast_acks;
create policy "read broadcast_acks" on public.broadcast_acks
  for select to anon, authenticated using (true);

alter table public.broadcasts enable row level security;
drop policy if exists "read broadcasts" on public.broadcasts;
create policy "read broadcasts" on public.broadcasts
  for select to anon, authenticated using (true);

commit;
