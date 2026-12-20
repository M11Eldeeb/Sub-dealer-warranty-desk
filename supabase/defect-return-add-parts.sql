-- Applied as migration "defect_return_add_parts": the warranty officers (dealer, admin) can add parts to a defected parts
-- return that already exists, for parts that came in the shipment but were not listed. The same parts qualify as for a new
-- return, and only from the return's own branch. A checked return opens again until the added parts are checked.
create or replace function public.add_defect_return_parts(p_return uuid, p_part_ids uuid[])
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  rt defect_returns;
  who_role text := coalesce(my_role(), '');
  who_name text;
  n int := coalesce(array_length(p_part_ids, 1), 0);
  bad int;
  added int;
  names text;
  old record;
  pending_left int;
begin
  if who_role not in ('dealer', 'admin') then raise exception 'Only the warranty officers add parts to a return.'; end if;
  if n = 0 then raise exception 'Choose at least one part.'; end if;
  if n > 300 then raise exception 'Too many parts at once.'; end if;
  select * into rt from defect_returns where id = p_return for update;
  if not found then raise exception 'Return request not found.'; end if;
  if rt.status = 'cancelled' then raise exception 'This request was cancelled.'; end if;

  select count(*) into bad from unnest(p_part_ids) as pid
  where not exists (
    select 1 from claim_parts p join claims c on c.id = p.claim_id
    where p.id = pid and c.branch_id = rt.branch_id and c.kind = 'claim' and defect_return_part_ok(c.status, p.status, c.parts_received_at)
      and p.defected_arrived_at is null
      and not exists (select 1 from defect_return_items i join defect_returns r on r.id = i.return_id
                      where i.part_id = p.id and (i.return_id = p_return or (r.status = 'submitted' and i.decision = 'pending')))
  );
  if bad > 0 then raise exception 'Some parts cannot be added (already returned, already in a request, or not ready).'; end if;

  select full_name into who_name from profiles where id = auth.uid();
  insert into defect_return_items (return_id, claim_id, part_id)
  select p_return, p.claim_id, p.id from claim_parts p where p.id = any (p_part_ids);
  get diagnostics added = row_count;

  -- a part an earlier request marked "not received" leaves that request, so each part sits in exactly one request
  for old in
    select i.id as item_id, i.return_id, i.claim_id, r.return_number, p.name as part_name, c.status as claim_status
    from defect_return_items i
    join defect_returns r on r.id = i.return_id
    join claim_parts p on p.id = i.part_id
    join claims c on c.id = i.claim_id
    where i.part_id = any (p_part_ids) and i.return_id <> p_return and i.decision = 'not_received' and r.branch_id = rt.branch_id
  loop
    delete from defect_return_items where id = old.item_id;
    insert into defect_return_comments (return_id, author_id, author_name, author_role, body)
    values (old.return_id, auth.uid(), coalesce(who_name, 'Unknown'), who_role,
      coalesce(old.part_name, 'A part') || ' was not received here, so it was moved to ' || rt.return_number || '.');
    select count(*) into pending_left from defect_return_items where return_id = old.return_id and decision = 'pending';
    if pending_left = 0 then
      update defect_returns set status = 'completed', completed_at = coalesce(completed_at, now()) where id = old.return_id and status = 'submitted';
    end if;
  end loop;

  insert into claim_status_log (claim_id, from_status, to_status, actor_name, note)
  select c.id, c.status, c.status, coalesce(who_name, 'Unknown'),
    'Defected part added to return ' || rt.return_number || ' by the dealer: ' || coalesce(p.name, 'part') || '.'
  from claim_parts p join claims c on c.id = p.claim_id where p.id = any (p_part_ids);

  select string_agg(coalesce(p.name, 'part') || ' (' || c.claim_number || ')', ', ' order by c.claim_number) into names
  from claim_parts p join claims c on c.id = p.claim_id where p.id = any (p_part_ids);
  insert into defect_return_comments (return_id, author_id, author_name, author_role, body)
  values (p_return, auth.uid(), coalesce(who_name, 'Unknown'), who_role, left('Added to this request: ' || names, 2000));

  update defect_returns set status = 'submitted', completed_at = null where id = p_return and status = 'completed';
  return added;
end;
$$;

revoke all on function public.add_defect_return_parts(uuid, uuid[]) from public, anon;
grant execute on function public.add_defect_return_parts(uuid, uuid[]) to authenticated;
