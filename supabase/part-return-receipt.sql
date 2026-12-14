-- "Confirm receipt" for a new part sent back by a sub-dealer (not wanted, or the wrong part), and returns raised by the officers.
--  * not needed: the line becomes Cancelled with return_received_at set ("Returned"), so it drops out of defected parts, counts and
--    reminders. A partial quantity only lowers the line's quantity.
--  * send the correct part: the line goes back to Waiting Action and the claim back to Awaiting Parts.
alter table public.claim_parts add column if not exists return_received_at timestamptz;

-- A cancelled part was never fitted, so no defective part is owed for it.
create or replace function public.defect_return_part_ok(claim_status text, part_status text, received timestamptz)
returns boolean language sql immutable as $$
  select (claim_status = 'closed' and part_status <> 'Cancelled')
      or (claim_status = 'rejected' and part_status = 'Supplied to Sub-Dealer' and received is not null)
$$;

create or replace function public.refresh_claim_defected(p_claim uuid)
returns void language plpgsql security definer set search_path to 'public' as $$
declare total int; got int; rej boolean;
begin
  select status = 'rejected' into rej from claims where id = p_claim;
  select count(*), count(defected_arrived_at) into total, got from claim_parts
  where claim_id = p_claim and status <> 'Cancelled'
    and (not coalesce(rej, false) or status = 'Supplied to Sub-Dealer' or defected_arrived_at is not null);
  update claims set defected_part_arrived = (total > 0 and total = got) where id = p_claim and defected_part_arrived is distinct from (total > 0 and total = got);
end;
$$;

-- The dealer may raise a return too (admin already has full access).
drop policy if exists "dealer create return requests" on public.part_return_requests;
create policy "dealer create return requests" on public.part_return_requests for insert with check (my_role() = 'dealer');

create or replace function public.confirm_part_return(p_part uuid, p_needs_replacement boolean)
returns void language plpgsql security definer set search_path to 'public' as $$
declare
  p claim_parts;
  c claims;
  who text;
  asked int;
  back int;
begin
  if coalesce(my_role(), '') not in ('dealer', 'admin', 'parts_team') then raise exception 'You cannot confirm a returned part.'; end if;
  select * into p from claim_parts where id = p_part for update;
  if not found then raise exception 'Part not found.'; end if;
  select * into c from claims where id = p.claim_id for update;
  select coalesce(sum(qty), 0) into asked from part_return_requests where claim_part_id = p.id and not resolved;
  if p.status <> 'Parts Return' and asked = 0 then raise exception 'This part is not waiting to be returned.'; end if;
  back := case when p.status = 'Parts Return' or asked >= p.qty then p.qty else asked end;
  select full_name into who from profiles where id = auth.uid();

  if p_needs_replacement then
    update claim_parts set status = 'Waiting Action', tracking_number = null, eta = null, return_received_at = null where id = p.id;
  elsif back >= p.qty then
    update claim_parts set status = 'Cancelled', return_received_at = now() where id = p.id;
  else
    update claim_parts set qty = p.qty - back, status = 'Supplied to Sub-Dealer' where id = p.id;
  end if;
  update part_return_requests set resolved = true where claim_part_id = p.id and not resolved;

  insert into claim_status_log (claim_id, from_status, to_status, actor_name, note)
  values (c.id, c.status, c.status, coalesce(who, 'Unknown'),
    'Return received: ' || p.name || ' (' || back || ' of ' || p.qty || '). ' ||
    case when p_needs_replacement then 'The correct part will be supplied.' else 'Not needed, removed from the claim.' end);

  -- back to Awaiting Parts once nothing is left to return (or at once when a replacement is due and the parts had "arrived")
  if (c.status = 'parts_return' or (p_needs_replacement and c.status = 'parts_arrived'))
     and not exists (select 1 from part_return_requests where claim_id = c.id and not resolved)
     and not exists (select 1 from claim_parts where claim_id = c.id and status = 'Parts Return') then
    update claims set status = 'awaiting_parts' where id = c.id;
    insert into claim_status_log (claim_id, from_status, to_status, actor_name, note)
    values (c.id, c.status, 'awaiting_parts', coalesce(who, 'Unknown'), 'All returned parts resolved — claim back to Awaiting Parts.');
  end if;

  if c.status in ('closed', 'rejected') then perform refresh_claim_defected(c.id); end if;
end;
$$;

revoke all on function public.confirm_part_return(uuid, boolean) from public, anon;
grant execute on function public.confirm_part_return(uuid, boolean) to authenticated;
