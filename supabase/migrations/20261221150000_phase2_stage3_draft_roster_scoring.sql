-- Phase 2, Stage 3: Token-checked RPCs & RLS lockdown for drafts, draft_picks,
-- master_roster, wrestler_points, wrestler_portraits, and show_imports.
-- Zero UX changes. make_draft_pick() and nightly cron jobs are SECURITY DEFINER owned by postgres.

begin;

-- ============================================================================
-- 1. Draft Admin RPCs (commissioner only)
-- ============================================================================

create or replace function public.commish_ensure_divisions(
  p_token text,
  p_slugs text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_slug text;
begin
  perform public.require_commish_session(p_token);
  foreach v_slug in array coalesce(p_slugs, '{}'::text[]) loop
    if trim(coalesce(v_slug, '')) <> '' then
      insert into public.drafts (division, status)
      values (trim(v_slug), 'idle')
      on conflict (division) do nothing;
    end if;
  end loop;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_ensure_divisions(text, text[]) from public;
grant execute on function public.commish_ensure_divisions(text, text[]) to anon, authenticated;

create or replace function public.commish_lock_draft_order(
  p_token text,
  p_division text,
  p_order_pins text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_div text := trim(coalesce(p_division, ''));
  v_exists boolean;
  v_saved boolean := false;
begin
  perform public.require_commish_session(p_token);
  if v_div = '' then
    raise exception 'Missing division.' using errcode = '22023';
  end if;

  select exists(select 1 from public.drafts where division = v_div) into v_exists;
  if not v_exists then
    insert into public.drafts (division, status, order_pins, order_locked, current_pick, updated_at)
    values (v_div, 'idle', coalesce(p_order_pins, '{}'::text[]), true, 0, now());
    v_saved := true;
  else
    update public.drafts
       set order_pins = coalesce(p_order_pins, '{}'::text[]),
           order_locked = true,
           current_pick = 0,
           updated_at = now()
     where division = v_div
       and (status is null or status = 'idle')
       and order_locked is not true;
    v_saved := found;
  end if;

  return jsonb_build_object('ok', true, 'saved', v_saved);
end;
$$;
revoke all on function public.commish_lock_draft_order(text, text, text[]) from public;
grant execute on function public.commish_lock_draft_order(text, text, text[]) to anon, authenticated;

create or replace function public.commish_start_draft(
  p_token text,
  p_division text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_div text := trim(coalesce(p_division, ''));
begin
  perform public.require_commish_session(p_token);
  if v_div = '' then
    raise exception 'Missing division.' using errcode = '22023';
  end if;

  delete from public.draft_picks where division = v_div;
  update public.drafts
     set status = 'active',
         current_pick = 0,
         started_at = now(),
         updated_at = now()
   where division = v_div;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_start_draft(text, text) from public;
grant execute on function public.commish_start_draft(text, text) to anon, authenticated;

create or replace function public.commish_set_draft_status(
  p_token text,
  p_division text,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_div text := trim(coalesce(p_division, ''));
  v_status text := trim(coalesce(p_status, ''));
  v_from text;
begin
  perform public.require_commish_session(p_token);
  if v_status not in ('active', 'paused') then
    raise exception 'Invalid draft status.' using errcode = '22023';
  end if;
  v_from := case when v_status = 'active' then 'paused' else 'active' end;

  update public.drafts
     set status = v_status,
         updated_at = now()
   where division = v_div and status = v_from;

  return jsonb_build_object('ok', true, 'updated', found);
end;
$$;
revoke all on function public.commish_set_draft_status(text, text, text) from public;
grant execute on function public.commish_set_draft_status(text, text, text) to anon, authenticated;

create or replace function public.commish_set_draft_schedule(
  p_token text,
  p_division text,
  p_scheduled_at timestamptz,
  p_reset boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_div text := trim(coalesce(p_division, ''));
begin
  perform public.require_commish_session(p_token);
  if v_div = '' or p_scheduled_at is null then
    raise exception 'Missing division or schedule time.' using errcode = '22023';
  end if;

  if coalesce(p_reset, false) then
    update public.drafts
       set status = 'idle',
           order_pins = '{}'::text[],
           order_locked = false,
           current_pick = 0,
           started_at = null,
           scheduled_at = p_scheduled_at,
           updated_at = now()
     where division = v_div
       and (status is null or status in ('idle', 'complete'));
    if not found then
      return jsonb_build_object('ok', true, 'reset', false);
    end if;
    delete from public.draft_picks where division = v_div;
    return jsonb_build_object('ok', true, 'reset', true);
  else
    insert into public.drafts (division, status, scheduled_at, updated_at)
    values (v_div, 'idle', p_scheduled_at, now())
    on conflict (division) do update
      set scheduled_at = excluded.scheduled_at,
          updated_at = now();
    return jsonb_build_object('ok', true, 'reset', false);
  end if;
end;
$$;
revoke all on function public.commish_set_draft_schedule(text, text, timestamptz, boolean) from public;
grant execute on function public.commish_set_draft_schedule(text, text, timestamptz, boolean) to anon, authenticated;

create or replace function public.commish_reset_season_drafts(
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_div text;
begin
  perform public.require_commish_session(p_token);
  for v_div in
    update public.drafts
       set status = 'idle',
           order_pins = '{}'::text[],
           order_locked = false,
           current_pick = 0,
           started_at = null,
           scheduled_at = null,
           updated_at = now()
     where status is null or status in ('idle', 'complete')
    returning division
  loop
    delete from public.draft_picks where division = v_div;
  end loop;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_reset_season_drafts(text) from public;
grant execute on function public.commish_reset_season_drafts(text) to anon, authenticated;

-- ============================================================================
-- 2. Master Roster, Portraits & Wrestler Points RPCs (commissioner only)
-- ============================================================================

create or replace function public.commish_save_portrait(
  p_token text,
  p_name text,
  p_image_url text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_name text := trim(coalesce(p_name, ''));
begin
  perform public.require_commish_session(p_token);
  if v_name = '' or coalesce(p_image_url, '') = '' then
    raise exception 'Name and image URL are required.' using errcode = '22023';
  end if;

  insert into public.wrestler_portraits (name, image_url, updated_at)
  values (v_name, p_image_url, now())
  on conflict (name) do update
    set image_url = excluded.image_url,
        updated_at = now();

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_save_portrait(text, text, text) from public;
grant execute on function public.commish_save_portrait(text, text, text) to anon, authenticated;

create or replace function public.commish_save_master_roster(
  p_token text,
  p_names text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_n integer := coalesce(array_length(p_names, 1), 0);
  v_name text;
begin
  perform public.require_commish_session(p_token);
  if v_n < 8 then
    raise exception 'Refusing to save — roster list has fewer than 8 names.' using errcode = '22023';
  end if;

  delete from public.master_roster where id <> 0;
  foreach v_name in array p_names loop
    if trim(coalesce(v_name, '')) <> '' then
      insert into public.master_roster (name) values (trim(v_name)) on conflict (name) do nothing;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'count', v_n);
end;
$$;
revoke all on function public.commish_save_master_roster(text, text[]) from public;
grant execute on function public.commish_save_master_roster(text, text[]) to anon, authenticated;

create or replace function public.commish_add_master_wrestler(
  p_token text,
  p_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_name text := trim(coalesce(p_name, ''));
begin
  perform public.require_commish_session(p_token);
  if v_name = '' then
    raise exception 'Wrestler name is required.' using errcode = '22023';
  end if;
  insert into public.master_roster (name) values (v_name);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_add_master_wrestler(text, text) from public;
grant execute on function public.commish_add_master_wrestler(text, text) to anon, authenticated;

create or replace function public.commish_archive_wrestler_points(
  p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_has_nonzero boolean;
  v_cnt integer := 0;
begin
  perform public.require_commish_session(p_token);
  select exists(select 1 from public.wrestler_points where coalesce(points, 0) <> 0) into v_has_nonzero;
  if not v_has_nonzero then
    return jsonb_build_object('ok', true, 'skipped', true, 'saved', 0);
  end if;

  update public.wrestler_points
     set prior_points = coalesce(points, 0),
         points = 0,
         updated_at = now();
  get diagnostics v_cnt = row_count;
  return jsonb_build_object('ok', true, 'skipped', false, 'saved', v_cnt);
end;
$$;
revoke all on function public.commish_archive_wrestler_points(text) from public;
grant execute on function public.commish_archive_wrestler_points(text) to anon, authenticated;

create or replace function public.commish_upsert_wrestler_points(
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
  v_name text;
  v_existing_name text;
  v_existing_pts integer;
  v_delta integer;
  v_cnt integer := 0;
begin
  perform public.require_commish_session(p_token);
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Expected JSON array of wrestler point rows.' using errcode = '22023';
  end if;

  for v_elem in select * from jsonb_array_elements(p_rows) loop
    v_name := trim(coalesce(v_elem->>'name', ''));
    if v_name = '' then continue; end if;

    select name, coalesce(points, 0)
      into v_existing_name, v_existing_pts
      from public.wrestler_points
     where lower(trim(name)) = lower(v_name)
     order by updated_at desc nulls last
     limit 1;

    if v_elem ? 'delta' then
      v_delta := (v_elem->>'delta')::integer;
      if v_existing_name is not null then
        update public.wrestler_points
           set points = v_existing_pts + v_delta, updated_at = now()
         where name = v_existing_name;
      else
        insert into public.wrestler_points (name, points, updated_at)
        values (v_name, v_delta, now());
      end if;
    elsif v_elem ? 'prior_points' then
      if v_existing_name is not null then
        update public.wrestler_points
           set prior_points = (v_elem->>'prior_points')::integer,
               points = case when v_elem ? 'points' then (v_elem->>'points')::integer else points end,
               updated_at = now()
         where name = v_existing_name;
      else
        insert into public.wrestler_points (name, points, prior_points, updated_at)
        values (v_name, coalesce((v_elem->>'points')::integer, 0), (v_elem->>'prior_points')::integer, now());
      end if;
    else
      if v_existing_name is not null then
        update public.wrestler_points
           set points = (v_elem->>'points')::integer, updated_at = now()
         where name = v_existing_name;
      else
        insert into public.wrestler_points (name, points, updated_at)
        values (v_name, (v_elem->>'points')::integer, now());
      end if;
    end if;
    v_cnt := v_cnt + 1;
  end loop;

  return jsonb_build_object('ok', true, 'saved', v_cnt);
end;
$$;
revoke all on function public.commish_upsert_wrestler_points(text, jsonb) from public;
grant execute on function public.commish_upsert_wrestler_points(text, jsonb) to anon, authenticated;

create or replace function public.commish_rename_wrestler_stage3(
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
  v_from_pts record;
  v_to_pts record;
  v_port record;
begin
  perform public.require_commish_session(p_token);
  if v_from = '' or v_to = '' then
    return jsonb_build_object('ok', true);
  end if;

  -- master_roster
  delete from public.master_roster where lower(name) = v_from;
  if not exists (select 1 from public.master_roster where lower(name) = lower(v_to)) then
    insert into public.master_roster (name) values (v_to) on conflict (name) do nothing;
  end if;

  -- wrestler_points
  select name, coalesce(points, 0) as points into v_from_pts
    from public.wrestler_points where lower(name) = v_from limit 1;
  if found then
    select name, coalesce(points, 0) as points into v_to_pts
      from public.wrestler_points where lower(name) = lower(v_to) and name <> v_from_pts.name limit 1;
    if found then
      update public.wrestler_points
         set points = greatest(v_to_pts.points, v_from_pts.points), updated_at = now()
       where name = v_to_pts.name;
      delete from public.wrestler_points where name = v_from_pts.name;
    else
      update public.wrestler_points set name = v_to, updated_at = now() where name = v_from_pts.name;
    end if;
  end if;

  -- wrestler_portraits
  for v_port in select name, image_url from public.wrestler_portraits where lower(name) = v_from loop
    delete from public.wrestler_portraits where name = v_port.name;
    insert into public.wrestler_portraits (name, image_url, updated_at)
    values (v_to, v_port.image_url, now())
    on conflict (name) do update set image_url = excluded.image_url, updated_at = now();
  end loop;

  -- draft_picks
  update public.draft_picks set wrestler = v_to where lower(coalesce(wrestler, '')) = v_from;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_rename_wrestler_stage3(text, text, text) from public;
grant execute on function public.commish_rename_wrestler_stage3(text, text, text) to anon, authenticated;

create or replace function public.commish_delete_wrestler_stage3(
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
begin
  perform public.require_commish_session(p_token);
  if v_target = '' then
    return jsonb_build_object('ok', true);
  end if;

  delete from public.master_roster where lower(name) = v_target;
  delete from public.wrestler_points where lower(name) = v_target;
  delete from public.wrestler_portraits where lower(name) = v_target;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.commish_delete_wrestler_stage3(text, text) from public;
grant execute on function public.commish_delete_wrestler_stage3(text, text) to anon, authenticated;

-- ============================================================================
-- 3. Show Imports RPC (commissioner only)
-- ============================================================================

create or replace function public.commish_log_show_import(
  p_token text,
  p_show_label text,
  p_show_date date default null,
  p_source text default 'paste',
  p_raw_json jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_team public.teams%rowtype;
  v_row public.show_imports%rowtype;
begin
  v_team := public.require_commish_session(p_token);
  insert into public.show_imports (show_label, show_date, source, status, approved_at, approved_by, raw_json)
  values (coalesce(nullif(trim(p_show_label), ''), 'Show Import'), p_show_date, coalesce(p_source, 'paste'), 'approved', now(), v_team.pin, p_raw_json)
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id);
end;
$$;
revoke all on function public.commish_log_show_import(text, text, date, text, jsonb) from public;
grant execute on function public.commish_log_show_import(text, text, date, text, jsonb) to anon, authenticated;

-- ============================================================================
-- 4. RLS Lockdown on all 6 Stage 3 tables (SELECT-only for anon/authenticated)
-- ============================================================================

alter table public.drafts enable row level security;
drop policy if exists "read drafts" on public.drafts;
create policy "read drafts" on public.drafts
  for select to anon, authenticated using (true);

alter table public.draft_picks enable row level security;
drop policy if exists "read draft_picks" on public.draft_picks;
create policy "read draft_picks" on public.draft_picks
  for select to anon, authenticated using (true);

alter table public.master_roster enable row level security;
drop policy if exists "read master_roster" on public.master_roster;
create policy "read master_roster" on public.master_roster
  for select to anon, authenticated using (true);

alter table public.wrestler_points enable row level security;
drop policy if exists "read wrestler_points" on public.wrestler_points;
create policy "read wrestler_points" on public.wrestler_points
  for select to anon, authenticated using (true);

drop policy if exists "write portraits" on public.wrestler_portraits;
drop policy if exists "read portraits" on public.wrestler_portraits;
create policy "read portraits" on public.wrestler_portraits
  for select to anon, authenticated using (true);

drop policy if exists "show_imports_all" on public.show_imports;
drop policy if exists "read show_imports" on public.show_imports;
create policy "read show_imports" on public.show_imports
  for select to anon, authenticated using (true);

commit;
