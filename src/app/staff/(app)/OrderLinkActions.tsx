'use client';

import { useActionState } from 'react';
import type { Reservation } from '@/engine/types';
import { updatePickupAction, type ActionResult } from './actions';

export function OrderLinkActions({ order }: { order: Pick<Reservation, 'id' | 'access_token'> }) {
  const [state, update, pending] = useActionState<ActionResult | null, FormData>(updatePickupAction, null);

  return (
    <form action={update} className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs">
      <input type="hidden" name="reservationId" value={order.id} />
      <input type="hidden" name="pickupAction" value="rotate" />
      <a href={`/o/${order.access_token}`} className="underline">Order status link</a>
      <button className="underline" disabled={pending}>Revoke and replace link</button>
      {state && !state.ok && <p className="w-full text-danger">{state.error}</p>}
    </form>
  );
}
