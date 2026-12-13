import { describe, expect, it } from 'vitest';
import { ORDER_EVENTS, type OrderEventPayload } from '@bookstore/contracts';
import {
  formatMoney,
  orderRef,
  orderUpdate,
  refundFailed,
  stockLow,
  welcome,
} from './content.js';

const ORDER_ID = '1a2b3c4d-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';

const order = (over: Partial<OrderEventPayload> = {}): OrderEventPayload => ({
  orderId: ORDER_ID,
  customerId: CUSTOMER,
  status: 'CONFIRMED',
  totalCents: 7_000_000,
  currency: 'COP',
  reason: null,
  customerEmail: 'lectora@libros.co',
  ...over,
});

describe('contenido de los avisos', () => {
  it('formatea pesos sin decimales y una referencia corta del pedido', () => {
    expect(formatMoney(7_000_000, 'COP').replace(/\s/g, ' ')).toBe('$ 70.000');
    expect(orderRef(ORDER_ID)).toBe('#1A2B3C4D');
  });

  it('bienvenida: aviso al usuario y correo con su nombre', () => {
    const content = welcome({
      userId: CUSTOMER,
      email: 'lectora@libros.co',
      fullName: 'Ana <script>',
    });
    expect(content.recipient).toEqual({ userId: CUSTOMER });
    // El nombre va tal cual: el adaptador de correo lo escapa al maquetar.
    expect(content.email?.heading).toBe('Hola, Ana <script>');
  });

  it('pedido confirmado: push y correo con el total', () => {
    const content = orderUpdate(ORDER_EVENTS.CONFIRMED, order());
    expect(content?.type).toBe('ORDER_CONFIRMED');
    expect(content?.data).toEqual({ orderId: ORDER_ID });
    expect(content?.body).toContain('#1A2B3C4D');
    expect(content?.body).toContain('70.000');
    expect(content?.email?.to).toBe('lectora@libros.co');
  });

  it('pedido recibido: solo push, sin correo', () => {
    const content = orderUpdate(ORDER_EVENTS.PLACED, order());
    expect(content?.type).toBe('ORDER_PLACED');
    expect(content?.email).toBeNull();
  });

  it('pago rechazado: incluye el motivo', () => {
    const content = orderUpdate(
      ORDER_EVENTS.PAYMENT_FAILED,
      order({ reason: 'insufficient_funds' }),
    );
    expect(content?.body).toContain('insufficient_funds');
  });

  it('sin email en el evento (eventos viejos) solo hay push', () => {
    const content = orderUpdate(
      ORDER_EVENTS.CANCELLED,
      order({ customerEmail: undefined }),
    );
    expect(content?.email).toBeNull();
    expect(content?.recipient).toEqual({ userId: CUSTOMER });
  });

  it('un evento de pedido que no se notifica devuelve null', () => {
    expect(orderUpdate('order.otra-cosa', order())).toBeNull();
  });

  it('el aviso de despacho lleva transportadora y guía, por push y por correo', () => {
    const content = orderUpdate(ORDER_EVENTS.SHIPPED, {
      ...order(),
      shipment: { carrier: 'Servientrega', trackingNumber: 'SV-123456' },
    });
    expect(content).toMatchObject({
      type: 'ORDER_SHIPPED',
      body: expect.stringContaining('Servientrega. Número de guía: SV-123456'),
      email: { subject: expect.stringContaining('Tu pedido va en camino') },
    });
    // "Preparando" solo va por push: no hace falta un correo por cada paso.
    expect(orderUpdate(ORDER_EVENTS.PREPARING, order())?.email).toBeNull();
  });

  it('stock bajo: a ADMIN y WAREHOUSE; correo solo si hay buzón de operación', () => {
    const payload = {
      bookId: '00000000-0000-4000-8000-0000000000b1',
      isbn: '9780000000001',
      title: 'Cien años',
      available: 2,
      threshold: 5,
    };
    expect(stockLow(payload, null).email).toBeNull();
    const content = stockLow(payload, 'bodega@libreria.local');
    expect(content.recipient).toEqual({ roles: ['ADMIN', 'WAREHOUSE'] });
    expect(content.email?.to).toBe('bodega@libreria.local');
  });

  it('devolución fallida: alerta solo para ADMIN', () => {
    const content = refundFailed(
      {
        paymentId: '00000000-0000-4000-8000-0000000000a1',
        orderId: ORDER_ID,
        reason: 'gateway_down',
      },
      null,
    );
    expect(content.recipient).toEqual({ roles: ['ADMIN'] });
    expect(content.body).toContain('gateway_down');
  });
});
