import { EXCHANGES } from '@bookstore/contracts';
import { deadLetterQueueName, withDeadLetter } from './dead-letter.js';

describe('dead letter', () => {
  it('nombra la DLQ a partir de la cola original', () => {
    expect(deadLetterQueueName('orders.payment-events')).toBe(
      'orders.payment-events.dlq',
    );
  });

  it('configura la cola para que sus rechazos vayan al DLX con su propio nombre como routing key', () => {
    expect(withDeadLetter('orders.payment-events')).toEqual({
      durable: true,
      deadLetterExchange: EXCHANGES.DEAD_LETTER,
      deadLetterRoutingKey: 'orders.payment-events',
    });
  });
});
