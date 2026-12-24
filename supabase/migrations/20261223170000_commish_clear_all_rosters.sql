-- Clear All Rosters (commissioner only): empties every team's roster column and nothing else.
-- Commissioner-only SECURITY DEFINER RPC, same pattern as the other commish_* functions.

create or replace function public.commish_clear_all_rosters(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_running text;
  v_teams integer;
  v_wrestlers integer;
begin
  perform public.require_commish_session(p_token);

  select d.division into v_running
    from public.drafts d
   where d.status in ('active', 'paused')
   limit 1;
  if v_running is not null then
    raise exception 'The % draft is running. Finish or reset it before clearing rosters.', upper(v_running)
      using errcode = 'P0001';
  end if;

  select count(*) filter (where coalesce(array_length(t.roster, 1), 0) > 0),
         coalesce(sum(coalesce(array_length(t.roster, 1), 0)), 0)
    into v_teams, v_wrestlers
    from public.teams t;

  update public.teams
     set roster = '{}'::text[]
   where roster is distinct from '{}'::text[];

  return jsonb_build_object('ok', true, 'teams_cleared', v_teams, 'wrestlers_cleared', v_wrestlers);
end;
$$;

revoke all on function public.commish_clear_all_rosters(text) from public;
grant execute on function public.commish_clear_all_rosters(text) to anon, authenticated;
