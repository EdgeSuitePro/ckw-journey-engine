alter table public.reservations
  add column locker_id text,
  add column locker_code text,
  add column locker_placed_at timestamptz,
  add constraint locker_assignment_complete check (
    (locker_id is null) = (locker_code is null)
    and (locker_placed_at is null or locker_id is not null)
  );

-- The placement, audit event and existing outbox commit together. Compare the
-- assignment staff saw before confirming so a concurrent reassignment can't
-- put instructions for a different locker in the outbox.
create function public.confirm_locker_placement(
  p_id uuid, p_locker text, p_code text, p_actor text, p_messages jsonb
) returns boolean
language plpgsql
set search_path = public
as $$
declare
  order_row public.reservations;
  event_id bigint;
begin
  select * into order_row from public.reservations where id = p_id for update;
  if not found or order_row.status <> 'ready' or order_row.payment_status <> 'paid'
    or order_row.paid_at is null or order_row.locker_id is distinct from p_locker
    or order_row.locker_code is distinct from p_code or order_row.locker_id is null then
    return false;
  end if;
  if order_row.locker_placed_at is not null then
    return true;
  end if;

  update public.reservations set locker_placed_at = now() where id = p_id;
  insert into public.journey_events (type, stage, customer_id, reservation_id, actor, idempotency_key)
    values ('reservation.locker_placed', 'experience', order_row.customer_id, p_id, p_actor,
      'reservation:' || p_id || ':locker_placed')
    returning id into event_id;

  insert into public.messages (
    reservation_id, customer_id, caused_by_event, template, stage, channel, recipient,
    subject, body, guard, quiet_hours, dedupe_key
  )
  select p_id, order_row.customer_id, event_id, 'ready', 'experience', m.channel,
    case m.channel when 'sms' then c.phone else c.email end,
    m.subject, m.body, 'locker_pickup', m.channel = 'sms',
    'res:' || p_id || ':locker_pickup:' || m.channel
  from jsonb_to_recordset(p_messages) as m(channel public.message_channel, subject text, body text)
  join public.customers c on c.id = order_row.customer_id
  where (m.channel = 'sms' and c.phone is not null and c.sms_opt_in)
     or (m.channel = 'email' and c.email is not null)
  on conflict (dedupe_key) do nothing;

  return true;
end;
$$;

revoke execute on function public.confirm_locker_placement(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.confirm_locker_placement(uuid, text, text, text, jsonb) to service_role;

-- Quo cannot deduplicate a POST whose response was lost. Treat an interrupted
-- pickup delivery as failed for staff follow-up instead of replaying it.
create or replace function public.requeue_stuck_messages()
returns integer
language sql
security definer
set search_path = public
as $$
  with r as (
    update public.messages
       set status = case when guard = 'locker_pickup' then 'failed'::public.message_status else 'queued'::public.message_status end,
           last_error = case when guard = 'locker_pickup' then 'Delivery uncertain. Verify with provider before contacting customer.'
                             else 'requeued after stuck send' end
     where status = 'sending' and (attempts < 5 or guard = 'locker_pickup')
       and claimed_at < now() - interval '15 minutes'
    returning 1
  ) select count(*)::int from r;
$$;
