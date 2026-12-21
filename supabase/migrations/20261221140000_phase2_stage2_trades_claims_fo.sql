-- Phase 2, Stage 2: Token-checked RPCs & RLS lockdown for trades, claims, and foreign_objects
-- Zero UX changes: existing localStorage session tokens (aew_session_v1) continue working seamlessly.
-- Existing waiver RPCs (save_waiver_claims, process_waivers, run_scheduled_waivers, waiver_run_at)
-- are SECURITY DEFINER owned by postgres and remain unaffected.

begin;

-- ============================================================================
-- 1. Trades RPCs
-- ============================================================================

create or replace function public.propose_trade(
  p_token text,
  p_to_pin text,
  p_offering text[],
  p_requesting text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_to text := trim(coalesce(p_to_pin, ''));
  v_row public.trades%rowtype;
begin
  v_team := public.require_owner_session(p_token);
  if v_to = '' or v_to = v_team.pin or not exists (select 1 from public.teams where pin = v_to) then
    raise exception 'Invalid trade partner.' using errcode = '22023';
  end if;
  if coalesce(array_length(p_offering, 1), 0) = 0 or coalesce(array_length(p_requesting, 1), 0) = 0 then
    raise exception 'Select at least one wrestler on each side.' using errcode = '22023';
  end if;

  insert into public.trades (from_pin, to_pin, offering, requesting, status)
  values (v_team.pin, v_to, p_offering, p_requesting, 'pending')
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id);
end;
$$;
revoke all on function public.propose_trade(text, text, text[], text[]) from public;
grant execute on function public.propose_trade(text, text, text[], text[]) to anon, authenticated;

create or replace function public.resolve_trade(
  p_token text,
  p_trade_id integer,
  p_action text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_trade public.trades%rowtype;
  v_act text := lower(trim(coalesce(p_action, '')));
  v_is_commish boolean;
begin
  v_team := public.require_owner_session(p_token);
  v_is_commish := coalesce(v_team.is_commissioner, false);

  select * into v_trade from public.trades where id = p_trade_id;
  if v_trade.id is null then
    raise exception 'Trade not found.' using errcode = '22023';
  end if;

  if v_act = 'approve' then
    if not v_is_commish then
      raise exception 'Commissioner access required.' using errcode = '42501';
    end if;
    update public.trades
       set status = 'accepted', resolved_at = now()
     where id = p_trade_id;
    return jsonb_build_object('ok', true, 'status', 'accepted');

  elsif v_act = 'veto' then
    if not v_is_commish then
      raise exception 'Commissioner access required.' using errcode = '42501';
    end if;
    update public.trades
       set status = 'vetoed', resolved_at = now()
     where id = p_trade_id;
    return jsonb_build_object('ok', true, 'status', 'vetoed');

  elsif v_act = 'accept' then
    if not v_is_commish and v_trade.to_pin <> v_team.pin then
      raise exception 'Only the trade recipient can accept this offer.' using errcode = '42501';
    end if;
    if v_trade.status <> 'pending' then
      raise exception 'Trade is no longer pending.' using errcode = '22023';
    end if;
    update public.trades
       set status = 'accepted_by_player'
     where id = p_trade_id;
    return jsonb_build_object('ok', true, 'status', 'accepted_by_player');

  elsif v_act = 'reject' then
    if not v_is_commish and v_trade.to_pin <> v_team.pin and v_trade.from_pin <> v_team.pin then
      raise exception 'Only a trade participant can decline this offer.' using errcode = '42501';
    end if;
    update public.trades
       set status = 'rejected', resolved_at = now()
     where id = p_trade_id;
    return jsonb_build_object('ok', true, 'status', 'rejected');

  else
    raise exception 'Unknown trade action.' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.resolve_trade(text, integer, text) from public;
grant execute on function public.resolve_trade(text, integer, text) to anon, authenticated;

create or replace function public.counter_trade(
  p_token text,
  p_original_trade_id integer,
  p_offering text[],
  p_requesting text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_orig public.trades%rowtype;
  v_to text;
  v_row public.trades%rowtype;
begin
  v_team := public.require_owner_session(p_token);

  select * into v_orig from public.trades where id = p_original_trade_id;
  if v_orig.id is null then
    raise exception 'Original trade not found.' using errcode = '22023';
  end if;
  if v_orig.to_pin <> v_team.pin and v_orig.from_pin <> v_team.pin then
    raise exception 'Only a trade participant can counter this offer.' using errcode = '42501';
  end if;
  if coalesce(array_length(p_offering, 1), 0) = 0 or coalesce(array_length(p_requesting, 1), 0) = 0 then
    raise exception 'Select at least one wrestler on each side.' using errcode = '22023';
  end if;

  v_to := case when v_orig.from_pin = v_team.pin then v_orig.to_pin else v_orig.from_pin end;

  update public.trades
     set status = 'countered', resolved_at = now()
   where id = p_original_trade_id;

  insert into public.trades (from_pin, to_pin, offering, requesting, status)
  values (v_team.pin, v_to, p_offering, p_requesting, 'pending')
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id);
end;
$$;
revoke all on function public.counter_trade(text, integer, text[], text[]) from public;
grant execute on function public.counter_trade(text, integer, text[], text[]) to anon, authenticated;

-- ============================================================================
-- 2. Foreign Objects RPCs
-- ============================================================================

create or replace function public.award_foreign_object(
  p_token text,
  p_pin text,
  p_fo_type text,
  p_banked boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_pin text := trim(coalesce(p_pin, ''));
  v_type text := trim(coalesce(p_fo_type, ''));
  v_row public.foreign_objects%rowtype;
begin
  perform public.require_commish_session(p_token);
  if v_pin = '' or not exists (select 1 from public.teams where pin = v_pin) then
    raise exception 'Invalid team.' using errcode = '22023';
  end if;
  if v_type = '' then
    raise exception 'Foreign Object type is required.' using errcode = '22023';
  end if;

  insert into public.foreign_objects (pin, fo_type, banked, awarded_at)
  values (v_pin, v_type, coalesce(p_banked, true), now())
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id);
end;
$$;
revoke all on function public.award_foreign_object(text, text, text, boolean) from public;
grant execute on function public.award_foreign_object(text, text, text, boolean) to anon, authenticated;

create or replace function public.remove_held_fo(
  p_token text,
  p_pin text,
  p_fo_type text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  perform public.require_commish_session(p_token);
  if trim(coalesce(p_pin, '')) = '' or trim(coalesce(p_fo_type, '')) = '' then
    raise exception 'Missing team or Foreign Object type.' using errcode = '22023';
  end if;

  delete from public.foreign_objects
   where pin = trim(p_pin) and fo_type = trim(p_fo_type);

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.remove_held_fo(text, text, text) from public;
grant execute on function public.remove_held_fo(text, text, text) to anon, authenticated;

create or replace function public.activate_waiver_disrupter(
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
begin
  v_team := public.require_owner_session(p_token);
  if not exists (
    select 1 from public.foreign_objects
     where pin = v_team.pin and fo_type = 'waiver_disrupter'
  ) then
    raise exception 'You do not hold a Waiver Disrupter.' using errcode = '42501';
  end if;

  delete from public.foreign_objects
   where pin = v_team.pin and fo_type = 'waiver_disrupter';

  insert into public.settings (key, value)
  values ('waiver_disrupter_' || coalesce(v_team.division, ''), v_team.pin)
  on conflict (key) do update set value = excluded.value;

  return jsonb_build_object('ok', true, 'pin', v_team.pin, 'division', v_team.division);
end;
$$;
revoke all on function public.activate_waiver_disrupter(text) from public;
grant execute on function public.activate_waiver_disrupter(text) to anon, authenticated;

-- ============================================================================
-- 3. Commissioner Maintenance RPCs (season reset + wrestler rename/delete in claims)
-- ============================================================================

create or replace function public.commish_reset_season_stage2(
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  perform public.require_commish_session(p_token);

  delete from public.foreign_objects where id > 0;
  update public.trades
     set status = 'cancelled', resolved_at = now()
   where status in ('pending', 'accepted_by_player', 'accepted');
  delete from public.claims where pin <> '';

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_reset_season_stage2(text) from public;
grant execute on function public.commish_reset_season_stage2(text) to anon, authenticated;

create or replace function public.commish_rename_wrestler_in_claims(
  p_token text,
  p_from_name text,
  p_to_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_from text := lower(trim(coalesce(p_from_name, '')));
  v_to text := trim(coalesce(p_to_name, ''));
  v_rec record;
  v_ranked text[];
  v_drop text;
  v_pairs jsonb;
  v_changed boolean;
begin
  perform public.require_commish_session(p_token);
  if v_from = '' or v_to = '' then
    return jsonb_build_object('ok', true, 'updated', 0);
  end if;

  for v_rec in select * from public.claims loop
    v_changed := false;
    select coalesce(array_agg(case when lower(coalesce(w, '')) = v_from then v_to else w end), '{}'::text[])
      into v_ranked
      from unnest(coalesce(v_rec.ranked, '{}'::text[])) as w;
    if v_ranked is distinct from coalesce(v_rec.ranked, '{}'::text[]) then
      v_changed := true;
    end if;

    v_drop := v_rec.drop;
    if v_drop is not null and lower(v_drop) = v_from then
      v_drop := v_to;
      v_changed := true;
    end if;

    v_pairs := v_rec.pairs;
    if v_pairs is not null and jsonb_typeof(v_pairs) = 'array' then
      select coalesce(jsonb_agg(
        jsonb_build_object(
          'add', case when lower(coalesce(elem->>'add', '')) = v_from then v_to else elem->>'add' end,
          'drop', case when elem->>'drop' is not null and lower(elem->>'drop') = v_from then v_to else elem->>'drop' end
        )
      ), '[]'::jsonb)
      into v_pairs
      from jsonb_array_elements(v_rec.pairs) as elem;
      if v_pairs is distinct from v_rec.pairs then
        v_changed := true;
      end if;
    end if;

    if v_changed then
      update public.claims
         set ranked = v_ranked, drop = v_drop, pairs = v_pairs
       where pin = v_rec.pin;
    end if;
  end loop;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_rename_wrestler_in_claims(text, text, text) from public;
grant execute on function public.commish_rename_wrestler_in_claims(text, text, text) to anon, authenticated;

create or replace function public.commish_delete_wrestler_from_claims(
  p_token text,
  p_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_target text := lower(trim(coalesce(p_name, '')));
  v_rec record;
  v_ranked text[];
  v_drop text;
  v_pairs jsonb;
begin
  perform public.require_commish_session(p_token);
  if v_target = '' then
    return jsonb_build_object('ok', true);
  end if;

  for v_rec in select * from public.claims loop
    select coalesce(array_agg(w), '{}'::text[])
      into v_ranked
      from unnest(coalesce(v_rec.ranked, '{}'::text[])) as w
     where lower(coalesce(w, '')) <> v_target;

    v_drop := case when v_rec.drop is not null and lower(v_rec.drop) = v_target then null else v_rec.drop end;

    v_pairs := v_rec.pairs;
    if v_pairs is not null and jsonb_typeof(v_pairs) = 'array' then
      select coalesce(jsonb_agg(
        jsonb_build_object(
          'add', elem->>'add',
          'drop', case when elem->>'drop' is not null and lower(elem->>'drop') = v_target then null else elem->>'drop' end
        )
      ), '[]'::jsonb)
      into v_pairs
      from jsonb_array_elements(v_rec.pairs) as elem
      where lower(coalesce(elem->>'add', '')) <> v_target;
    end if;

    if v_ranked is distinct from coalesce(v_rec.ranked, '{}'::text[])
       or v_drop is distinct from v_rec.drop
       or v_pairs is distinct from v_rec.pairs then
      update public.claims
         set ranked = v_ranked, drop = v_drop, pairs = v_pairs
       where pin = v_rec.pin;
    end if;
  end loop;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_delete_wrestler_from_claims(text, text) from public;
grant execute on function public.commish_delete_wrestler_from_claims(text, text) to anon, authenticated;

-- ============================================================================
-- 4. RLS Lockdown on trades, claims, and foreign_objects (SELECT-only for anon/authenticated)
-- ============================================================================

alter table public.trades enable row level security;
drop policy if exists "read trades" on public.trades;
create policy "read trades" on public.trades
  for select to anon, authenticated using (true);

alter table public.claims enable row level security;
drop policy if exists "read claims" on public.claims;
create policy "read claims" on public.claims
  for select to anon, authenticated using (true);

alter table public.foreign_objects enable row level security;
drop policy if exists "read foreign_objects" on public.foreign_objects;
create policy "read foreign_objects" on public.foreign_objects
  for select to anon, authenticated using (true);

commit;
