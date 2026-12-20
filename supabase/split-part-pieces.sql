-- Applied as migration "split_part_pieces": once a part is replaced (repair done, claim closed, or rejected after the parts
-- arrived) a line with quantity N becomes N lines of 1, so each old part can be returned to the dealer on its own.
-- Cancelled lines and lines already listed in a defected parts return are left as they are.
create or replace function public.split_claim_part_pieces(p_claim uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare p claim_parts;
begin
  if not exists (
    select 1 from claims c where c.id = p_claim and c.kind = 'claim'
      and case when c.status = 'rejected' then c.parts_received_at is not null
               else c.status in ('repair_submitted', 'repair_returned', 'closed') or c.repair_completed_at is not null end
  ) then return; end if;

  for p in
    select * from claim_parts x where x.claim_id = p_claim and x.qty > 1 and x.status <> 'Cancelled'
      and not exists (select 1 from defect_return_items i where i.part_id = x.id)
    for update
  loop
    insert into claim_parts (claim_id, name, part_number, qty, status, created_at, tracking_number, eta, supplying_location, superseding_part_number, defected_arrived_at, return_received_at)
    select p.claim_id, p.name, p.part_number, 1, p.status, p.created_at, p.tracking_number, p.eta, p.supplying_location, p.superseding_part_number, p.defected_arrived_at, p.return_received_at
    from generate_series(2, p.qty);
    update claim_parts set qty = 1 where id = p.id;
  end loop;
end;
$$;
revoke all on function public.split_claim_part_pieces(uuid) from public, anon, authenticated;

create or replace function public.split_pieces_on_claim()
returns trigger language plpgsql security definer set search_path to 'public'
as $$ begin perform split_claim_part_pieces(new.id); return null; end; $$;

create or replace function public.split_pieces_on_part()
returns trigger language plpgsql security definer set search_path to 'public'
as $$ begin perform split_claim_part_pieces(new.claim_id); return null; end; $$;

drop trigger if exists claims_split_part_pieces on public.claims;
create trigger claims_split_part_pieces after update of status, parts_received_at, repair_completed_at on public.claims
for each row execute function split_pieces_on_claim();

drop trigger if exists claim_parts_split_pieces on public.claim_parts;
create trigger claim_parts_split_pieces after insert or update of qty on public.claim_parts
for each row when (new.qty > 1) execute function split_pieces_on_part();

-- lines that were replaced before this existed
select split_claim_part_pieces(claim_id) from (select distinct claim_id from claim_parts where qty > 1) x;
