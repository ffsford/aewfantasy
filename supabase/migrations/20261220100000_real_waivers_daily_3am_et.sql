-- Real waivers, nightly at 3:00 AM Eastern (America/New_York).
-- Branch feat/real-waivers-daily. NOT applied to live until Brian approves.
--
-- What this adds:
--   claims.pairs  jsonb  [{ "add": "<wrestler>", "drop": "<wrestler>" | null }, ...] in priority order.
--                        drop = null means "use an open roster spot".
--   save_waiver_claims(p_token, p_pairs)  owner saves / reorders / clears their own claim list (session token).
--   process_waivers(p_token)              commissioner "Run Waivers Now" (session must be the commissioner).
--   run_scheduled_waivers()               pg_cron entry: runs only during the 3 AM ET hour, once per ET date.
--   waiver_next_run()                     next 3:00 AM ET as timestamptz (for display).
--   waiver_run_at(trigger, now)           internal engine (advisory lock, atomic).
-- The old waiver_deadline / last_processed_deadline gate is no longer read by the new app.

alter table public.claims add column if not exists pairs jsonb;

-- ---------- helpers ----------
create or replace function public.waiver_norm(p text)
returns text language sql immutable as $$ select lower(btrim(coalesce(p, ''))) $$;

create or replace function public.waiver_next_run(p_now timestamptz default now())
returns timestamptz language sql stable as $$
  select case
    when (p_now at time zone 'America/New_York') < date_trunc('day', p_now at time zone 'America/New_York') + interval '3 hours'
      then (date_trunc('day', p_now at time zone 'America/New_York') + interval '3 hours') at time zone 'America/New_York'
    else (date_trunc('day', p_now at time zone 'America/New_York') + interval '1 day 3 hours') at time zone 'America/New_York'
  end
$$;

-- Old-format claim (ranked adds + drop pool) -> pairs, best effort, only used for claims saved
-- by an old cached page. Each add is paired with the drop at the same position when there is one.
create or replace function public.waiver_claim_pairs(c public.claims)
returns jsonb language plpgsql stable as $$
declare
  v jsonb := '[]'::jsonb;
  n int := coalesce(array_length(c.ranked, 1), 0);
  nd int := coalesce(array_length(c.drops, 1), 0);
  i int;
  d text;
begin
  if c.pairs is not null and jsonb_typeof(c.pairs) = 'array' then
    return c.pairs;
  end if;
  for i in 1..n loop
    d := null;
    if nd > 0 then
      if i <= nd then d := c.drops[i];
      elsif nd = 1 and n = 1 then d := c.drops[1];
      end if;
    elsif c.drop is not null then
      d := c.drop;
    end if;
    if d is not null and btrim(d) = '' then d := null; end if;
    v := v || jsonb_build_array(jsonb_build_object('add', c.ranked[i], 'drop', d));
  end loop;
  return v;
end $$;

-- ---------- save / clear own claims ----------
create or replace function public.save_waiver_claims(p_token text, p_pairs jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  t public.teams;
  v jsonb := '[]'::jsonb;
  e jsonb;
  a text; d text;
  adds text[] := '{}';
  ranked text[] := '{}';
  drops text[] := '{}';
begin
  t := public.aew_session_team(p_token);
  if t.pin is null then return jsonb_build_object('ok', false, 'code', 'no_session', 'message', 'Please log in again.'); end if;
  if coalesce(t.purged, false) then return jsonb_build_object('ok', false, 'code', 'purged', 'message', 'This team is purged.'); end if;
  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array' then p_pairs := '[]'::jsonb; end if;
  if jsonb_array_length(p_pairs) > 20 then return jsonb_build_object('ok', false, 'code', 'too_many', 'message', 'Up to 20 claims.'); end if;

  for e in select * from jsonb_array_elements(p_pairs) loop
    a := btrim(coalesce(e->>'add', ''));
    d := nullif(btrim(coalesce(e->>'drop', '')), '');
    if a = '' then continue; end if;
    if public.waiver_norm(a) = any (select public.waiver_norm(x) from unnest(adds) x) then
      return jsonb_build_object('ok', false, 'code', 'duplicate', 'message', a || ' is already on your claim list.');
    end if;
    if not exists (select 1 from public.master_roster m where public.waiver_norm(m.name) = public.waiver_norm(a)) then
      return jsonb_build_object('ok', false, 'code', 'unknown', 'message', a || ' is not in the wrestler pool.');
    end if;
    if d is not null and not exists (select 1 from unnest(coalesce(t.roster, '{}')) r where public.waiver_norm(r) = public.waiver_norm(d)) then
      return jsonb_build_object('ok', false, 'code', 'drop_not_on_roster', 'message', d || ' is not on your roster.');
    end if;
    adds := adds || a;
    ranked := ranked || a;
    if d is not null then drops := drops || d; end if;
    v := v || jsonb_build_array(jsonb_build_object('add', a, 'drop', d));
  end loop;

  if jsonb_array_length(v) = 0 then
    delete from public.claims where pin = t.pin;
    delete from public.settings where key = 'claim_drops_' || t.pin;
    return jsonb_build_object('ok', true, 'pairs', '[]'::jsonb, 'cleared', true);
  end if;

  insert into public.claims (pin, ranked, drop, drops, pairs, submitted_at)
  values (t.pin, ranked, drops[1], drops, v, now())
  on conflict (pin) do update set ranked = excluded.ranked, drop = excluded.drop, drops = excluded.drops,
    pairs = excluded.pairs, submitted_at = excluded.submitted_at;
  delete from public.settings where key = 'claim_drops_' || t.pin;
  return jsonb_build_object('ok', true, 'pairs', v, 'cleared', false);
end $$;

-- ---------- the engine ----------
create or replace function public.waiver_run_at(p_trigger text, p_now timestamptz)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_et timestamp := p_now at time zone 'America/New_York';
  v_date date := (p_now at time zone 'America/New_York')::date;
  v_last text;
  v_shared boolean;
  v_setup jsonb;
  ngroups int;
  g int;
  glabel text;
  rec record;
  tm record;
  v_order text[];
  v_order_txt text;
  v_ties text;
  v_tie_pts int;
  v_tie_names text[];
  v_disr text;
  v_pass int;
  v_won int;
  v_total_won int := 0;
  cl record;
  v_add text; v_drop text; v_canon text;
  v_roster text[]; v_max int; v_cnt int;
  v_reason text;
  v_taken boolean; v_locked boolean;
  lines text[] := '{}';
  det text[] := '{}';
  report text;
  v_claims jsonb;
  k text;
begin
  -- One waiver run at a time, ever (cron, commissioner button, anything else).
  perform pg_advisory_xact_lock(hashtext('aew_process_waivers'));

  if p_trigger = 'scheduled' then
    if extract(hour from v_et) <> 3 then
      return jsonb_build_object('ok', true, 'skipped', true, 'reason', 'not_3am_et');
    end if;
    select value into v_last from public.settings where key = 'last_waiver_run_date_et';
    if v_last = v_date::text then
      return jsonb_build_object('ok', true, 'skipped', true, 'reason', 'already_ran_today_et');
    end if;
  end if;

  -- Pool mode: shared = one league-wide pool, otherwise each division is its own pool.
  select value into k from public.settings where key = 'roster_mode';
  begin v_setup := (select value::jsonb from public.settings where key = 'division_setup'); exception when others then v_setup := null; end;
  v_shared := lower(coalesce(k, 'separate')) = 'shared'
              or coalesce(jsonb_array_length(v_setup->'names'), 0) = 1;

  -- Divisions: setup order first, then any other division teams use.
  create temp table if not exists _wv_div (slug text primary key, label text, ord int) on commit drop;
  delete from _wv_div;
  if v_setup is not null and jsonb_typeof(v_setup->'names') = 'array' then
    insert into _wv_div
    select lower(x->>'slug'), coalesce(nullif(x->>'name', ''), x->>'slug'), o::int
      from jsonb_array_elements(v_setup->'names') with ordinality as a(x, o)
     where x->>'slug' is not null
    on conflict do nothing;
  end if;
  insert into _wv_div
  select distinct lower(t.division), initcap(lower(t.division)), 1000
    from public.teams t where t.division is not null and not coalesce(t.purged, false)
  on conflict do nothing;

  -- groups: shared pool = one group (gid 0) holding every division; otherwise one group per division.
  create temp table if not exists _wv_grp (gid int, slug text) on commit drop;
  create temp table if not exists _wv_gl (gid int, label text, ord int) on commit drop;
  delete from _wv_grp; delete from _wv_gl;
  if v_shared then
    insert into _wv_grp select 0, slug from _wv_div;
    insert into _wv_gl values (0, 'LEAGUE', 0);
  else
    insert into _wv_grp select (row_number() over (order by ord, slug))::int, slug from _wv_div;
    insert into _wv_gl select (row_number() over (order by ord, slug))::int, label, ord from _wv_div;
  end if;

  -- Working copies
  create temp table if not exists _wv_team (pin text primary key, name text, division text, pts int, roster text[], maxr int, rnd float8, claims jsonb, disr boolean) on commit drop;
  create temp table if not exists _wv_claim (pin text, idx int, add text, drop text, status text, reason text, pass int) on commit drop;
  create temp table if not exists _wv_lock (grp int, w text) on commit drop;
  delete from _wv_team; delete from _wv_claim; delete from _wv_lock;

  lines := lines || ('WAIVER RUN (' || case when p_trigger = 'scheduled' then 'automatic 3:00 AM ET' else 'commissioner Run Waivers Now' end || ') - '
           || to_char(v_et, 'Dy Mon DD, YYYY HH12:MI AM') || ' ET');

  for g, glabel in select gid, label from _wv_gl order by ord, gid loop

    -- Snapshot active teams, reverse standings (fewest points first); ties = random draw at run time.
    insert into _wv_team
    select t.pin, t.name, lower(t.division), coalesce(t.points, 0), coalesce(t.roster, '{}'), coalesce(t.max_roster, 8), random(),
           case when c.pin is null then '[]'::jsonb else public.waiver_claim_pairs(c) end, false
      from public.teams t left join public.claims c on c.pin = t.pin
     where lower(t.division) in (select slug from _wv_grp where gid = g) and not coalesce(t.purged, false)
    on conflict (pin) do nothing;

    -- Waiver Disrupter: settings 'waiver_disrupter_<division>' = activator's team pin.
    -- Everyone else in that division loses claim #1 only.
    for k in select slug from _wv_grp where gid = g loop
      select value into v_disr from public.settings where key = 'waiver_disrupter_' || k;
      if v_disr is not null and v_disr <> '' then
        update _wv_team set disr = true where division = k and pin <> v_disr;
      end if;
    end loop;

    insert into _wv_claim
    select w.pin, e.o::int, btrim(e.x->>'add'), nullif(btrim(coalesce(e.x->>'drop', '')), ''), 'pending', null, null
      from _wv_team w, jsonb_array_elements(w.claims) with ordinality as e(x, o)
     where w.division in (select slug from _wv_grp where gid = g) and coalesce(btrim(e.x->>'add'), '') <> '';

    update _wv_claim c set status = 'failed', reason = 'blocked by Waiver Disrupter (claim #1 only)'
      from _wv_team w where w.pin = c.pin and w.disr and c.idx = 1 and w.division in (select slug from _wv_grp where gid = g);

    -- Priority order text
    v_order := array(select pin from _wv_team where division in (select slug from _wv_grp where gid = g) order by pts, rnd);
    v_order_txt := array_to_string(array(select w.name || ' ' || w.pts from _wv_team w where w.division in (select slug from _wv_grp where gid = g) order by w.pts, w.rnd), ', ');
    v_ties := '';
    for rec in select pts from _wv_team where division in (select slug from _wv_grp where gid = g) group by pts having count(*) > 1 order by pts loop
      v_tie_names := array(select name from _wv_team where division in (select slug from _wv_grp where gid = g) and pts = rec.pts order by rnd);
      v_ties := v_ties || case when v_ties = '' then '' else '; ' end || array_to_string(v_tie_names, ', ') || ' drawn in that order at ' || rec.pts;
    end loop;
    lines := lines || ('🔢 ' || upper(glabel) || ' priority order (reverse standings, lowest points first): ' || coalesce(v_order_txt, 'no teams')
             || case when v_ties <> '' then ' (ties broken by random draw: ' || v_ties || ')' else '' end);

    -- Round-robin passes
    v_pass := 0;
    loop
      v_pass := v_pass + 1;
      v_won := 0;
      foreach k in array v_order loop
        select * into tm from _wv_team where pin = k;
        -- walk this team's remaining claims in rank order until one succeeds
        for cl in select * from _wv_claim where pin = k and status = 'pending' order by idx loop
          v_add := cl.add; v_drop := cl.drop; v_reason := null;
          select roster, maxr into v_roster, v_max from _wv_team where pin = k;
          v_cnt := coalesce(array_length(v_roster, 1), 0);

          select m.name into v_canon from public.master_roster m where public.waiver_norm(m.name) = public.waiver_norm(v_add) limit 1;
          v_taken := exists (select 1 from public.teams t where not coalesce(t.purged, false)
                              and (v_shared or lower(t.division) in (select slug from _wv_grp where gid = g))
                              and exists (select 1 from unnest(coalesce(t.roster, '{}')) r where public.waiver_norm(r) = public.waiver_norm(v_add)));
          v_locked := exists (select 1 from _wv_lock l where l.grp = g and public.waiver_norm(l.w) = public.waiver_norm(v_add));

          if v_canon is null then v_reason := v_add || ' is not in the wrestler pool';
          elsif v_locked then v_reason := v_canon || ' was dropped earlier in this run and is locked until the next nightly run';
          elsif v_taken then v_reason := v_canon || ' is already on a roster (claimed by another team or not available)';
          elsif v_drop is not null and not exists (select 1 from unnest(v_roster) r where public.waiver_norm(r) = public.waiver_norm(v_drop)) then
            v_reason := 'drop ' || v_drop || ' is no longer on the roster';
          elsif v_drop is null and v_cnt >= v_max then v_reason := 'roster full (' || v_cnt || '/' || v_max || ') and no drop chosen';
          elsif v_drop is not null and v_cnt > v_max then v_reason := 'roster would still be over the limit';
          end if;

          if v_reason is not null then
            update _wv_claim set status = 'failed', reason = v_reason, pass = v_pass where pin = k and idx = cl.idx;
            continue;
          end if;

          -- success
          if v_drop is not null then
            v_roster := array(select r from unnest(v_roster) with ordinality as u(r, o) where public.waiver_norm(r) <> public.waiver_norm(v_drop) order by o);
          end if;
          v_roster := v_roster || v_canon;
          update public.teams set roster = v_roster where pin = k;
          update _wv_team set roster = v_roster where pin = k;
          if v_drop is not null then insert into _wv_lock values (g, v_drop); end if;
          update _wv_claim set status = 'won', pass = v_pass where pin = k and idx = cl.idx;
          -- later claims of this team that add the same wrestler are moot; harmless, they fail as taken.
          v_won := v_won + 1;
          lines := lines || ('✅ ' || tm.name || ' claimed ' || v_canon || case when v_drop is null then ' (open roster spot)' else ' (dropped ' || v_drop || ')' end
                   || ' [claim #' || cl.idx || ', pass ' || v_pass || ']');
          exit;
        end loop;
      end loop;
      exit when v_won = 0 or v_pass > 50;
    end loop;
    v_total_won := v_total_won + (select count(*) from _wv_claim c join _wv_team w on w.pin = c.pin where c.status = 'won' and w.division in (select slug from _wv_grp where gid = g));

    -- details: claims that did not go through, plus teams whose later claims were not needed
    for rec in
      select w.name, c.idx, c.add, c.drop, c.status, c.reason
        from _wv_claim c join _wv_team w on w.pin = c.pin
       where w.division in (select slug from _wv_grp where gid = g) and c.status <> 'won'
       order by array_position(v_order, c.pin), c.idx
    loop
      if rec.status = 'failed' then
        det := det || ('❌ ' || rec.name || ' #' || rec.idx || ' ' || rec.add || coalesce(' (drop ' || rec.drop || ')', ' (open spot)') || ' - ' || rec.reason);
      end if;
    end loop;
  end loop;

  -- Everyone starts fresh for the next nightly run.
  delete from public.claims where pin is not null;
  delete from public.settings where key like 'claim_drops_%';
  delete from public.settings where key like 'waiver_disrupter_%';

  if p_trigger = 'scheduled' then
    insert into public.settings (key, value) values ('last_waiver_run_date_et', v_date::text)
    on conflict (key) do update set value = excluded.value;
  end if;
  insert into public.settings (key, value) values ('last_waiver_run_at', p_now::text)
  on conflict (key) do update set value = excluded.value;

  report := array_to_string(lines, E'\n') || case when array_length(det, 1) > 0 then E'\n\nNOT AWARDED\n' || array_to_string(det, E'\n') else '' end;
  insert into public.waiver_reports (division, report) values ('both', report);

  -- Commissioner RED ALERT
  insert into public.broadcasts (from_pin, target, message)
  select 'system', t.pin, 'WAIVER WIRE REPORT' || E'\n\n' || report from public.teams t where t.is_commissioner order by t.pin limit 1;

  return jsonb_build_object('ok', true, 'skipped', false, 'moves', v_total_won, 'report', report);
end $$;

-- ---------- commissioner "Run Waivers Now" ----------
create or replace function public.process_waivers(p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare t public.teams;
begin
  t := public.aew_session_team(p_token);
  if t.pin is null then return jsonb_build_object('ok', false, 'code', 'no_session', 'message', 'Please log in again.'); end if;
  if not coalesce(t.is_commissioner, false) then return jsonb_build_object('ok', false, 'code', 'not_commissioner', 'message', 'Only the commissioner can run waivers.'); end if;
  return public.waiver_run_at('manual', clock_timestamp());
end $$;

-- ---------- nightly 3:00 AM ET (called by pg_cron at 07:00 and 08:00 UTC) ----------
create or replace function public.run_scheduled_waivers()
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  return public.waiver_run_at('scheduled', clock_timestamp());
end $$;

revoke all on function public.waiver_run_at(text, timestamptz) from public, anon, authenticated;
revoke all on function public.run_scheduled_waivers() from public, anon, authenticated;
revoke all on function public.waiver_claim_pairs(public.claims) from public, anon, authenticated;
grant execute on function public.save_waiver_claims(text, jsonb) to anon, authenticated;
grant execute on function public.process_waivers(text) to anon, authenticated;
grant execute on function public.waiver_next_run(timestamptz) to anon, authenticated;

-- ---------- schedule (pg_cron). 07:00 UTC = 3 AM EDT, 08:00 UTC = 3 AM EST; the function
-- itself checks the ET hour and the ET date, so it runs exactly once per ET day at 3 AM ET. ----------
do $cron$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    if exists (select 1 from cron.job where jobname = 'aew-nightly-waivers-3am-et') then
      perform cron.unschedule('aew-nightly-waivers-3am-et');
    end if;
    perform cron.schedule('aew-nightly-waivers-3am-et', '0 7,8 * * *', 'select public.run_scheduled_waivers()');
  else
    raise notice 'pg_cron not available here; schedule skipped';
  end if;
end
$cron$;
