import {
  ORDER_EVENTS,
  type AccountLink,
  type AccountLinkRequestedPayload,
  type PasswordChangedPayload,
  type OrderEventPayload,
  type PaymentRefundFailedPayload,
  type StockLowPayload,
  type UserRegisteredPayload,
} from '@bookstore/contracts';
import type { NotificationContent } from './ports.js';

/** Quién atiende las alertas de operación (stock bajo, devoluciones fallidas). */
const OPS_ROLES: ['ADMIN', 'WAREHOUSE'] = ['ADMIN', 'WAREHOUSE'];

/** Referencia corta y legible del pedido: #1A2B3C4D. */
export const orderRef = (orderId: string): string =>
  `#${orderId.slice(0, 8).toUpperCase()}`;

export const formatMoney = (cents: number, currency: string): string =>
  new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(cents / 100);

/** Rutas de la tienda que abren los enlaces de los correos de cuenta. */
export const ACCOUNT_PATHS = {
  VERIFY_EMAIL: '/cuenta/verificar-email',
  RESET_PASSWORD: '/cuenta/restablecer-contrasena',
} as const;

export const accountUrl = (
  appUrl: string,
  path: string,
  token: string,
): string => {
  const url = new URL(path, appUrl);
  url.searchParams.set('token', token);
  return url.toString();
};

/** "13 de diciembre, 6:30 p. m." en hora de Colombia. */
export const formatDeadline = (iso: string): string =>
  new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    day: 'numeric',
    month: 'long',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));

const verifyParagraph = (link: AccountLink) =>
  `Confirma que este email es tuyo para poder comprar. El enlace vale hasta el ${formatDeadline(link.expiresAt)}.`;

export const welcome = (
  user: UserRegisteredPayload,
  appUrl: string,
): NotificationContent => ({
  type: 'WELCOME',
  title: '¡Bienvenido a la Librería!',
  // La bandeja nunca guarda el enlace: solo viaja en el correo.
  body: user.verification
    ? 'Tu cuenta está lista. Confirma tu email con el enlace que te enviamos para poder comprar.'
    : 'Tu cuenta está lista. Ya puedes buscar libros y comprar.',
  data: {},
  recipient: { userId: user.userId },
  email: {
    to: user.email,
    subject: 'Bienvenido a la Librería',
    heading: `Hola, ${user.fullName}`,
    paragraphs: [
      'Tu cuenta está lista. Ya puedes buscar libros y armar tu carrito.',
      ...(user.verification ? [verifyParagraph(user.verification)] : []),
      'Si no creaste esta cuenta, ignora este correo.',
    ],
    ...(user.verification
      ? {
          action: {
            label: 'Confirmar mi email',
            url: accountUrl(
              appUrl,
              ACCOUNT_PATHS.VERIFY_EMAIL,
              user.verification.token,
            ),
          },
        }
      : {}),
  },
});

export const emailVerification = (
  user: AccountLinkRequestedPayload,
  appUrl: string,
): NotificationContent => ({
  type: 'EMAIL_VERIFICATION',
  title: 'Confirma tu email',
  body: 'Te enviamos un nuevo enlace para confirmar tu email.',
  data: {},
  recipient: { userId: user.userId },
  email: {
    to: user.email,
    subject: 'Confirma tu email',
    heading: `Hola, ${user.fullName}`,
    paragraphs: [
      verifyParagraph(user.link),
      'Los enlaces anteriores ya no sirven. Si no pediste este correo, ignóralo.',
    ],
    action: {
      label: 'Confirmar mi email',
      url: accountUrl(appUrl, ACCOUNT_PATHS.VERIFY_EMAIL, user.link.token),
    },
  },
});

export const passwordReset = (
  user: AccountLinkRequestedPayload,
  appUrl: string,
): NotificationContent => ({
  type: 'PASSWORD_RESET',
  title: 'Restablecer tu contraseña',
  body: 'Alguien pidió restablecer tu contraseña. Te enviamos un enlace por correo; si no fuiste tú, ignóralo.',
  data: {},
  recipient: { userId: user.userId },
  email: {
    to: user.email,
    subject: 'Restablecer tu contraseña',
    heading: `Hola, ${user.fullName}`,
    paragraphs: [
      `Recibimos una petición para restablecer tu contraseña. El enlace vale hasta el ${formatDeadline(user.link.expiresAt)} y sirve una sola vez.`,
      'Al cambiarla se cierran todas tus sesiones abiertas.',
      'Si no fuiste tú, ignora este correo: tu contraseña no cambia.',
    ],
    action: {
      label: 'Elegir una contraseña nueva',
      url: accountUrl(appUrl, ACCOUNT_PATHS.RESET_PASSWORD, user.link.token),
    },
  },
});

export const passwordChanged = (
  user: PasswordChangedPayload,
): NotificationContent => {
  const how =
    user.via === 'RESET'
      ? 'con el enlace que te enviamos por correo'
      : 'desde tu cuenta';
  return {
    type: 'PASSWORD_CHANGED',
    title: 'Tu contraseña cambió',
    body: `Tu contraseña se cambió ${how} y se cerraron tus otras sesiones.`,
    data: {},
    recipient: { userId: user.userId },
    email: {
      to: user.email,
      subject: 'Tu contraseña cambió',
      heading: `Hola, ${user.fullName}`,
      paragraphs: [
        `Tu contraseña se cambió ${how}. Por seguridad, cerramos tus otras sesiones.`,
        'Si no fuiste tú, restablece tu contraseña cuanto antes desde "Olvidé mi contraseña".',
      ],
    },
  };
};

type Shipment = OrderEventPayload['shipment'];

interface OrderMessage {
  type: NotificationContent['type'];
  title: string;
  body: (
    ref: string,
    total: string,
    reason: string | null,
    shipment: Shipment,
  ) => string;
  /** Recibir el pedido solo se avisa por push; el resto también por correo. */
  email: boolean;
}

const ORDER_MESSAGES: Record<string, OrderMessage> = {
  [ORDER_EVENTS.PLACED]: {
    type: 'ORDER_PLACED',
    title: 'Recibimos tu pedido',
    body: (ref, total) =>
      `Tu pedido ${ref} por ${total} está en proceso. Te avisamos cuando se confirme el pago.`,
    email: false,
  },
  [ORDER_EVENTS.CONFIRMED]: {
    type: 'ORDER_CONFIRMED',
    title: 'Pedido confirmado',
    body: (ref, total) =>
      `Recibimos el pago de tu pedido ${ref} por ${total}. ¡Gracias por tu compra!`,
    email: true,
  },
  [ORDER_EVENTS.PAYMENT_FAILED]: {
    type: 'ORDER_PAYMENT_FAILED',
    title: 'No pudimos cobrar tu pedido',
    body: (ref, _total, reason) =>
      `El pago del pedido ${ref} fue rechazado${reason ? ` (${reason})` : ''}. No se te cobró nada; puedes intentar con otro medio de pago.`,
    email: true,
  },
  [ORDER_EVENTS.REJECTED]: {
    type: 'ORDER_REJECTED',
    title: 'No pudimos completar tu pedido',
    body: (ref, _total, reason) =>
      `El pedido ${ref} no se pudo procesar${reason ? `: ${reason}` : ''}. No se te cobró nada.`,
    email: true,
  },
  [ORDER_EVENTS.EXPIRED]: {
    type: 'ORDER_EXPIRED',
    title: 'Tu pedido venció',
    body: (ref) =>
      `El pago del pedido ${ref} no se completó a tiempo y lo cancelamos. No se te cobró nada.`,
    email: true,
  },
  [ORDER_EVENTS.CANCELLED]: {
    type: 'ORDER_CANCELLED',
    title: 'Pedido cancelado',
    body: (ref, total) =>
      `Cancelamos tu pedido ${ref}. Si ya lo habías pagado, te devolvemos ${total} al mismo medio de pago.`,
    email: true,
  },
  [ORDER_EVENTS.PREPARING]: {
    type: 'ORDER_PREPARING',
    title: 'Estamos alistando tu pedido',
    body: (ref) =>
      `Tu pedido ${ref} está en bodega y lo estamos empacando. Te avisamos cuando salga.`,
    email: false,
  },
  [ORDER_EVENTS.SHIPPED]: {
    type: 'ORDER_SHIPPED',
    title: 'Tu pedido va en camino',
    body: (ref, _total, _reason, shipment) =>
      shipment
        ? `Tu pedido ${ref} salió con ${shipment.carrier}. Número de guía: ${shipment.trackingNumber}.`
        : `Tu pedido ${ref} salió de bodega.`,
    email: true,
  },
  [ORDER_EVENTS.DELIVERED]: {
    type: 'ORDER_DELIVERED',
    title: 'Pedido entregado',
    body: (ref) =>
      `Tu pedido ${ref} fue entregado. ¡Que disfrutes la lectura!`,
    email: true,
  },
};

/** null si el evento no se notifica. */
export const orderUpdate = (
  event: string,
  order: OrderEventPayload,
): NotificationContent | null => {
  const message = ORDER_MESSAGES[event];
  if (!message) {
    return null;
  }
  const ref = orderRef(order.orderId);
  const body = message.body(
    ref,
    formatMoney(order.totalCents, order.currency),
    order.reason,
    order.shipment ?? null,
  );
  const to = order.customerEmail ?? null;
  return {
    type: message.type,
    title: message.title,
    body,
    data: { orderId: order.orderId },
    recipient: { userId: order.customerId },
    email:
      message.email && to
        ? {
            to,
            subject: `${message.title} ${ref}`,
            heading: message.title,
            paragraphs: [body],
          }
        : null,
  };
};

export const stockLow = (
  stock: StockLowPayload,
  opsEmail: string | null,
): NotificationContent => {
  const body = `"${stock.title}" (ISBN ${stock.isbn}) bajó a ${stock.available} unidades disponibles; el mínimo es ${stock.threshold}.`;
  return {
    type: 'STOCK_LOW',
    title: 'Stock bajo',
    body,
    data: { bookId: stock.bookId },
    recipient: { roles: OPS_ROLES },
    email: opsEmail
      ? {
          to: opsEmail,
          subject: `Stock bajo: ${stock.title}`,
          heading: 'Hay que reponer un libro',
          paragraphs: [body],
        }
      : null,
  };
};

export const refundFailed = (
  refund: PaymentRefundFailedPayload,
  opsEmail: string | null,
): NotificationContent => {
  const ref = orderRef(refund.orderId);
  const body = `La pasarela no pudo devolver el pago del pedido ${ref} (${refund.reason}). Hay que hacer la devolución a mano.`;
  return {
    type: 'REFUND_FAILED',
    title: 'Devolución fallida',
    body,
    data: { orderId: refund.orderId, paymentId: refund.paymentId },
    recipient: { roles: ['ADMIN'] },
    email: opsEmail
      ? {
          to: opsEmail,
          subject: `Devolución fallida del pedido ${ref}`,
          heading: 'Una devolución necesita intervención manual',
          paragraphs: [body],
        }
      : null,
  };
};
