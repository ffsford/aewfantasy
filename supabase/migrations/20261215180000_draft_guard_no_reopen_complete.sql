-- Completed drafts can't be reopened by Resume/Pause (only reset to idle). Data unchanged.
CREATE OR REPLACE FUNCTION public.drafts_write_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if current_setting('aew.make_draft_pick', true) = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(new.current_pick, 0) <> 0 or new.status = 'complete' then
      raise exception 'New drafts must start at pick 0 and not complete'
        using errcode = '42501', hint = 'Picks are made only through make_draft_pick().';
    end if;
    return new;
  end if;
  -- A finished draft can only go back to idle (new season / new schedule), never reopen.
  if old.status = 'complete' and new.status in ('active', 'paused') then
    raise exception 'A completed draft cannot be resumed or paused'
      using errcode = '42501', hint = 'Reset it for a new season instead.';
  end if;
  -- UPDATE: resetting the counter to 0 is fine (Start Draft / resets); moving it anywhere else is not.
  if new.current_pick is distinct from old.current_pick and coalesce(new.current_pick, 0) <> 0 then
    raise exception 'drafts.current_pick can only advance through make_draft_pick()'
      using errcode = '42501';
  end if;
  if new.status = 'complete' and old.status is distinct from 'complete' then
    raise exception 'A draft is marked complete only by its last pick (make_draft_pick())'
      using errcode = '42501';
  end if;
  return new;
end;
$function$
;
