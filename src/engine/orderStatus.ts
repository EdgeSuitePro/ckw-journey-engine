import { BUSINESS, lockerLocation } from '@/lib/config';
import type { Reservation } from './types';

type Fulfillment = Pick<Reservation, 'status' | 'payment_status' | 'paid_at' | 'locker_id' | 'locker_code' | 'locker_placed_at'>;

export function lockerReady(order: Fulfillment): boolean {
  return order.status === 'ready' && order.payment_status === 'paid' && !!order.paid_at &&
    !!order.locker_id && !!order.locker_code && !!order.locker_placed_at;
}

export function lockerInstructions(order: Pick<Reservation, 'locker_id' | 'locker_code'>): string {
  const help = BUSINESS.phoneDisplay ? ` Need help? Call ${BUSINESS.phoneDisplay}.` : '';
  return `Go to ${lockerLocation()}. Open locker ${order.locker_id} with code ${order.locker_code}. Take your order and close the locker.${help}`;
}

export function orderStatus(order: Fulfillment, dropOff: string) {
  switch (order.status) {
    case 'booked': return { label: 'Booked', next: `Bring your wrapped knives to ${BUSINESS.address} during your drop-off window, ${dropOff}.` };
    case 'checked_in': return { label: 'Checked in', next: 'We have your order. Sharpening is next.' };
    case 'in_service': return { label: 'Sharpening', next: 'We’re working on your order.' };
    case 'ready':
      if (lockerReady(order)) return { label: 'Ready for pickup', next: 'Follow the locker instructions we sent. Contact the shop if you need help.' };
      if (order.locker_id) return {
        label: 'Preparing your pickup',
        next: order.payment_status === 'paid' ? 'Wait for locker instructions before heading to the shop.' : 'Arrange payment with the shop. We’ll send locker instructions once your order is in the locker.',
      };
      return { label: 'Sharpening complete', next: 'Contact the shop to arrange a handoff or payment in person.' };
    case 'picked_up': return { label: 'Picked up', next: 'Your order is complete.' };
    case 'cancelled': return { label: 'Cancelled', next: 'Contact the shop if you’d like to rebook.' };
    case 'no_show': return { label: 'Drop-off missed', next: 'Contact the shop to arrange a new time.' };
  }
}
