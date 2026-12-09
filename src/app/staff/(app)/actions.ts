'use server';

import { revalidatePath } from 'next/cache';
import { lockerReady } from '@/engine/orderStatus';
import { email, sms } from '@/engine/templates';
import { accessToken } from '@/lib/codes';
import { edgePassEnabled, lockerLocation } from '@/lib/config';
import { admin } from '@/lib/supabase/admin';
import { dispatchDue, JourneyError } from '@/engine/engine';
import { advance, markPaid } from '@/engine/operations';
import type { EventType, Reservation } from '@/engine/types';
import { requireStaff } from '@/lib/supabase/server';

export type ActionResult = { ok: true } | { ok: false; error: string };

const ALLOWED: EventType[] = [
  'reservation.checked_in',
  'reservation.in_service',
  'reservation.ready',
  'reservation.picked_up',
  'reservation.cancelled',
  'reservation.no_show',
];

function toCents(value: FormDataEntryValue | null): number | undefined {
  if (value == null || value === '') return undefined;
  const n = Math.round(Number(String(value).replace(/[^0-9.]/g, '')) * 100);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export async function advanceAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const staff = await requireStaff();
  const id = String(form.get('reservationId'));
  const type = String(form.get('event')) as EventType;
  if (!ALLOWED.includes(type)) return { ok: false, error: 'Unknown action' };
  try {
    await advance(id, type, `staff:${staff.id}`, {
      amountCents: toCents(form.get('amount')),
      confirmedHandoff: form.get('received') === 'yes',
      expectedLocker: String(form.get('expectedLocker') ?? '') || undefined,
    });
    revalidatePath('/staff');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof JourneyError ? err.message : 'Something went wrong' };
  }
}

export async function markPaidAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const staff = await requireStaff();
  const id = String(form.get('reservationId'));
  const method = String(form.get('method')) as 'card_in_person' | 'cash' | 'check' | 'comped';
  if (!['card_in_person', 'cash', 'check', 'comped'].includes(method)) return { ok: false, error: 'Pick a payment method' };
  const amountCents = method === 'comped' ? 0 : toCents(form.get('amount'));
  if (amountCents == null) return { ok: false, error: 'Enter the amount collected' };
  try {
    await markPaid(id, `staff:${staff.id}`, { method, amountCents });
    revalidatePath('/staff');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof JourneyError ? err.message : 'Something went wrong' };
  }
}

export async function updatePickupAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const staff = await requireStaff();
  if (!edgePassEnabled()) return { ok: false, error: 'EdgePass is off' };

  const db = admin();
  const id = String(form.get('reservationId'));
  const action = form.get('pickupAction');
  const changed = { ok: false, error: 'The order changed. Refresh the board and try again.' } as const;

  if (action === 'rotate') {
    const { data } = await db.from('reservations').update({ access_token: accessToken() }).eq('id', id).select('id');
    if (!data?.length) return changed;
    revalidatePath('/staff/customers/[id]', 'page');
  } else if (action === 'assign' || action === 'direct') {
    const locker = String(form.get('locker') ?? '').trim();
    const code = String(form.get('lockerCode') ?? '').trim();
    if (action === 'assign' && (!/^[a-z0-9-]{1,20}$/i.test(locker) || !/^[a-z0-9-]{1,20}$/i.test(code))) {
      return { ok: false, error: 'Enter a locker number and access code using letters, numbers or hyphens' };
    }
    const { data } = await db.from('reservations')
      .update({ locker_id: action === 'assign' ? locker : null, locker_code: action === 'assign' ? code : null })
      .eq('id', id).eq('status', 'ready').is('locker_placed_at', null).select('id');
    if (!data?.length) return changed;
  } else if (action === 'placed') {
    const locker = String(form.get('locker') ?? '');
    const code = String(form.get('lockerCode') ?? '');
    const { data: row } = await db.from('reservations').select('*, customer:customers(*)').eq('id', id).maybeSingle();
    if (!row || row.locker_id !== locker || row.locker_code !== code) return changed;
    const order = { ...row, locker_placed_at: new Date().toISOString() } as Reservation;
    if (!lockerReady(order)) return { ok: false, error: 'Record payment and assign a locker before confirming placement' };
    if (!lockerLocation()) return { ok: false, error: 'Set the full pickup address before confirming locker placement' };
    const mail = email.ready(row.customer, order);
    const { data, error } = await db.rpc('confirm_locker_placement', {
      p_id: id,
      p_locker: locker,
      p_code: code,
      p_actor: `staff:${staff.id}`,
      p_messages: [
        { channel: 'sms', body: sms.ready(row.customer, order) },
        { channel: 'email', subject: mail.subject, body: mail.html },
      ],
    });
    if (error || !data) return changed;
    await dispatchDue(10).catch((err) => console.error('[journey] inline dispatch failed', err));
  } else {
    return { ok: false, error: 'Unknown pickup action' };
  }

  revalidatePath('/staff');
  return { ok: true };
}
