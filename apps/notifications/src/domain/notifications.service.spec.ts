import { passthroughUnitOfWork } from '@bookstore/common';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '@bookstore/contracts';
import { NotificationsService } from './notifications.service.js';
import { PermanentDeliveryError, type NotificationDraft } from './ports.js';
import { FakeMail, FakePush, InMemoryNotifications } from './testing/fakes.js';

const ANA: Actor = {
  id: '00000000-0000-4000-8000-0000000000a1',
  role: 'CUSTOMER',
};
const BETO: Actor = {
  id: '00000000-0000-4000-8000-0000000000b2',
  role: 'CUSTOMER',
};
const ADMIN: Actor = {
  id: '00000000-0000-4000-8000-0000000000ad',
  role: 'ADMIN',
};
const BODEGA: Actor = {
  id: '00000000-0000-4000-8000-0000000000e1',
  role: 'WAREHOUSE',
};
const TRACE = { correlationId: 'c-1', causationId: 'm-1' };

const draft = (over: Partial<NotificationDraft> = {}): NotificationDraft => ({
  sourceMessageId: 'm-1',
  type: 'ORDER_CONFIRMED',
  title: 'Pedido confirmado',
  body: 'Recibimos el pago',
  data: { orderId: 'o-1' },
  recipient: { userId: ANA.id },
  email: {
    to: 'ana@libros.co',
    subject: 'Pedido confirmado',
    heading: 'Pedido confirmado',
    paragraphs: ['Recibimos el pago'],
  },
  ...over,
});

describe('NotificationsService', () => {
  let repo: InMemoryNotifications;
  let push: FakePush;
  let mail: FakeMail;
  let service: NotificationsService;

  beforeEach(() => {
    repo = new InMemoryNotifications();
    push = new FakePush();
    mail = new FakeMail();
    service = new NotificationsService(repo, push, mail, passthroughUnitOfWork);
  });

  describe('entrega', () => {
    it('guarda el aviso, lo empuja y envía el correo', async () => {
      expect(await service.deliver(draft(), TRACE)).toBe('notified+email');
      const [row] = repo.rows;
      expect(push.published).toHaveLength(1);
      expect(push.published[0]?.trace).toEqual(TRACE);
      expect(mail.sent).toHaveLength(1);
      // La clave de idempotencia del correo es el id del aviso: un reenvío lleva el mismo Message-ID.
      expect(mail.sent[0]?.idempotencyKey).toBe(row?.notification.id);
      expect(row?.emailStatus).toBe('SENT');
    });

    it('sin correo: solo bandeja y push', async () => {
      expect(await service.deliver(draft({ email: null }), TRACE)).toBe(
        'notified',
      );
      expect(mail.sent).toHaveLength(0);
      expect(repo.rows[0]?.emailStatus).toBe('SKIPPED');
    });

    it('el mismo evento entregado dos veces no duplica aviso, push ni correo', async () => {
      await service.deliver(draft(), TRACE);
      expect(await service.deliver(draft(), TRACE)).toBe('duplicate');
      expect(repo.rows).toHaveLength(1);
      expect(push.published).toHaveLength(1);
      expect(mail.sent).toHaveLength(1);
    });

    it('correo con error transitorio: lanza para que la cola reintente, sin repetir el push', async () => {
      mail.failNext = new Error('ECONNREFUSED');
      await expect(service.deliver(draft(), TRACE)).rejects.toThrow(
        'ECONNREFUSED',
      );
      expect(repo.rows[0]?.emailStatus).toBe('PENDING');

      expect(await service.deliver(draft(), TRACE)).toBe('notified+email');
      expect(push.published).toHaveLength(1);
      expect(mail.sent).toHaveLength(1);
      expect(repo.rows[0]?.emailStatus).toBe('SENT');
    });

    it('correo rechazado para siempre: queda FAILED y no se reintenta', async () => {
      mail.failNext = new PermanentDeliveryError('550 buzón inexistente');
      expect(await service.deliver(draft(), TRACE)).toBe('email-rejected');
      expect(repo.rows[0]?.emailStatus).toBe('FAILED');
      expect(repo.rows[0]?.emailError).toBe('550 buzón inexistente');
      expect(await service.deliver(draft(), TRACE)).toBe('duplicate');
      expect(mail.sent).toHaveLength(0);
    });

    it('si falla el push, el reintento lo vuelve a intentar', async () => {
      push.failNext = new Error('canal cerrado');
      await expect(service.deliver(draft(), TRACE)).rejects.toThrow(
        'canal cerrado',
      );
      expect(repo.rows[0]?.pushed).toBe(false);
      await service.deliver(draft(), TRACE);
      expect(push.published).toHaveLength(1);
      expect(repo.rows[0]?.pushed).toBe(true);
    });
  });

  describe('bandeja', () => {
    beforeEach(async () => {
      await service.deliver(draft({ sourceMessageId: 'm-ana-1' }), TRACE);
      await service.deliver(
        draft({ sourceMessageId: 'm-ana-2', email: null }),
        TRACE,
      );
      await service.deliver(
        draft({ sourceMessageId: 'm-beto', recipient: { userId: BETO.id } }),
        TRACE,
      );
      await service.deliver(
        draft({
          sourceMessageId: 'm-stock',
          type: 'STOCK_LOW',
          recipient: { roles: ['ADMIN', 'WAREHOUSE'] },
          email: null,
        }),
        TRACE,
      );
    });

    it('cada usuario ve solo lo suyo, lo más nuevo primero', async () => {
      const result = await service.list({
        actor: ANA,
        page: 1,
        pageSize: 20,
        unreadOnly: false,
      });
      expect(result.ok && result.data.items.map((n) => n.type)).toEqual([
        'ORDER_CONFIRMED',
        'ORDER_CONFIRMED',
      ]);
      expect(result.ok && result.data.unreadCount).toBe(2);
    });

    it('los avisos por rol los ve cualquiera con ese rol', async () => {
      for (const actor of [ADMIN, BODEGA]) {
        const result = await service.list({
          actor,
          page: 1,
          pageSize: 20,
          unreadOnly: false,
        });
        expect(result.ok && result.data.items.map((n) => n.type)).toEqual([
          'STOCK_LOW',
        ]);
      }
    });

    it('leído es por usuario: que el admin lo lea no lo marca para bodega', async () => {
      const id =
        repo.rows.find((r) => r.sourceMessageId === 'm-stock')?.notification
          .id ?? '';
      const read = await service.markRead({ actor: ADMIN, id });
      expect(read.ok && read.data.readAt).not.toBeNull();
      const bodega = await service.list({
        actor: BODEGA,
        page: 1,
        pageSize: 20,
        unreadOnly: true,
      });
      expect(bodega.ok && bodega.data.total).toBe(1);
      const admin = await service.list({
        actor: ADMIN,
        page: 1,
        pageSize: 20,
        unreadOnly: true,
      });
      expect(admin.ok && admin.data.total).toBe(0);
    });

    it('no se puede marcar el aviso de otro: NOT_FOUND', async () => {
      const id =
        repo.rows.find((r) => r.sourceMessageId === 'm-beto')?.notification
          .id ?? '';
      const result = await service.markRead({ actor: ANA, id });
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error.code).toBe('NOT_FOUND');
    });

    it('marcar todo como leído deja el contador en cero', async () => {
      const marked = await service.markAllRead({ actor: ANA });
      expect(marked.ok && marked.data.marked).toBe(2);
      const result = await service.list({
        actor: ANA,
        page: 1,
        pageSize: 20,
        unreadOnly: false,
      });
      expect(result.ok && result.data.unreadCount).toBe(0);
    });
  });
});
