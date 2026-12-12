import { buildRabbitUri } from './rabbitmq-uri.js';

describe('buildRabbitUri', () => {
  it('arma la URI AMQP con usuario, host, puerto y vhost', () => {
    expect(
      buildRabbitUri({
        user: 'orders',
        password: 'secret',
        host: 'localhost',
        port: 5672,
        vhost: 'bookstore',
      }),
    ).toBe('amqp://orders:secret@localhost:5672/bookstore');
  });

  it('escapa caracteres especiales para que no rompan la URI', () => {
    expect(
      buildRabbitUri({
        user: 'orders',
        password: 'p@ss/w:rd',
        host: 'rabbit',
        port: 5672,
        vhost: '/',
      }),
    ).toBe('amqp://orders:p%40ss%2Fw%3Ard@rabbit:5672/%2F');
  });
});
