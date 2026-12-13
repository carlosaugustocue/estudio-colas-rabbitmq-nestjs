import { timerQueueName } from './retry-policy.js';
describe('timerQueueName', () => {
  it('pone el plazo en el nombre: una cola por plazo', () => {
    expect(timerQueueName('orders.payment-deadline-timers', 60_000)).toBe(
      'orders.payment-deadline-timers.60000ms',
    );
    expect(timerQueueName('orders.payment-deadline-timers', 900_000)).not.toBe(
      timerQueueName('orders.payment-deadline-timers', 60_000),
    );
  });
});
