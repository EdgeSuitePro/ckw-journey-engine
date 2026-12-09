import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkGuard } from './guards';
import { lockerReady, orderStatus } from './orderStatus';
import { planForEvent } from './planner';
import { email, sms } from './templates';
import type { Customer, Reservation } from './types';

const order = {
  id: 'fictional-order', window_start: '2026-12-09T17:00:00Z', status: 'ready', payment_status: 'paid', paid_at: '2026-12-09T18:00:00Z',
  locker_id: 'B4', locker_code: '8642', locker_placed_at: '2026-12-09T18:15:00Z',
} as Reservation;
const customer = { full_name: 'Fictional Customer', sms_opt_in: true, phone: '+17635550101', email: 'review@example.test' } as Customer;

afterEach(() => vi.unstubAllEnvs());

describe('EdgePass pickup', () => {
  it.each([
    { payment_status: 'unpaid' },
    { payment_status: 'comped' },
    { paid_at: null },
    { locker_placed_at: null },
    { locker_id: null, locker_code: null, locker_placed_at: null },
    { status: 'picked_up' },
  ] satisfies Partial<Reservation>[])('blocks pickup instructions for %j', (patch) => {
    vi.stubEnv('EDGE_PASS_ENABLED', 'true');
    const reservation = { ...order, ...patch };
    expect(lockerReady(reservation)).toBe(false);
    expect(orderStatus(reservation, '').label).not.toBe('Ready for pickup');
    expect(checkGuard('locker_pickup', {
      now: new Date(), channel: 'sms', customer, reservation, newerReservationCount: 0,
    }).ok).toBe(false);
  });

  it('uses the existing ready templates with self-contained instructions and keeps the code off the status view', () => {
    vi.stubEnv('EDGE_PASS_ENABLED', 'true');
    vi.stubEnv('EDGE_PASS_LOCKER_LOCATION', '100 Example Lane, north entry');
    expect(orderStatus(order, '').label).toBe('Ready for pickup');
    expect(orderStatus(order, '').next).not.toContain('8642');
    expect(checkGuard('locker_pickup', {
      now: new Date(), channel: 'sms', customer, reservation: order, newerReservationCount: 0,
    }).ok).toBe(true);
    for (const message of [sms.ready(customer, order), email.ready(customer, order).html]) {
      expect(message).toContain('100 Example Lane, north entry');
      expect(message).toContain('locker B4 with code 8642');
      expect(message).not.toContain('/o/');
    }
  });

  it('queues no pickup notice when sharpening finishes or a direct handoff completes', () => {
    vi.stubEnv('EDGE_PASS_ENABLED', 'true');
    const direct = { ...order, locker_id: null, locker_code: null, locker_placed_at: null };
    for (const type of ['reservation.ready', 'reservation.picked_up'] as const) {
      const plan = planForEvent({
        event: { type, occurredAt: new Date(), payload: {} },
        reservation: direct, customer,
      });
      expect(plan.messages.some((message) => ['ready', 'pickup_nudge'].includes(message.template))).toBe(false);
    }
  });
});
