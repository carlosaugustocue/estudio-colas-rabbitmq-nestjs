import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import {
  MAX_UNITS_PER_LINE,
  ORDER_STATUSES,
  ORDERS_RPC,
  fulfillmentActionSchema,
  paginationSchema,
  shippingAddressSchema,
  couponCodeSchema,
  paymentMethodSchema,
  type AccessTokenClaims,
  type Address,
  type Cart,
  type Order,
  type OrderSummary,
  type Page,
} from '@bookstore/contracts';
import { CorrelationId, CurrentUser, Roles } from '../auth/decorators.js';
import { actorOf } from '../catalog/books.controller.js';
import { RpcClient } from '../rpc/rpc-client.js';

const uuidParam = { schema: z.uuid() };

const cartItemBodySchema = z.object({
  quantity: z.number().int().min(0).max(MAX_UNITS_PER_LINE),
});

/**
 * El cliente tokeniza la tarjeta directamente en la pasarela y solo nos
 * manda el token (más, con Wompi, los tokens de aceptación de sus términos).
 * El email sale del token de sesión, no del cuerpo: nadie cobra a nombre de otro.
 */
const checkoutBodySchema = z.object({
  payment: paymentMethodSchema,
  couponCode: couponCodeSchema.nullable().default(null),
  /** Una de tus direcciones (GET /addresses). */
  addressId: z.uuid(),
});

/**
 * ?coupon=CODIGO muestra cómo quedaría el carrito con ese cupón (no lo aparta).
 * ?addressId= suma el envío a esa dirección.
 */
const cartQuerySchema = z.object({
  coupon: couponCodeSchema.optional(),
  addressId: z.uuid().optional(),
});

const listOrdersQuerySchema = paginationSchema.extend({
  status: z.enum(ORDER_STATUSES).optional(),
});

/** Carrito del usuario autenticado (cualquier rol). */
@Controller('cart')
export class CartController {
  constructor(private readonly rpc: RpcClient) {}

  @Get()
  get(
    @CurrentUser() user: AccessTokenClaims,
    @Query({ schema: cartQuerySchema }) query: z.infer<typeof cartQuerySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Cart> {
    return this.rpc.call(
      ORDERS_RPC.GET_CART,
      {
        actor: actorOf(user),
        couponCode: query.coupon ?? null,
        addressId: query.addressId ?? null,
      },
      correlationId,
    );
  }

  /** quantity 0 quita el libro. PUT porque fija la cantidad (repetirlo da lo mismo). */
  @Put('items/:bookId')
  setItem(
    @CurrentUser() user: AccessTokenClaims,
    @Param('bookId', uuidParam) bookId: string,
    @Body({ schema: cartItemBodySchema })
    body: z.infer<typeof cartItemBodySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Cart> {
    return this.rpc.call(
      ORDERS_RPC.SET_CART_ITEM,
      { actor: actorOf(user), bookId, quantity: body.quantity },
      correlationId,
    );
  }

  @Delete()
  clear(
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<Cart> {
    return this.rpc.call(
      ORDERS_RPC.CLEAR_CART,
      { actor: actorOf(user) },
      correlationId,
    );
  }
}

@Controller('orders')
export class OrdersController {
  constructor(private readonly rpc: RpcClient) {}

  /**
   * 202 Accepted: el pedido queda registrado (PENDING) y el resto ocurre por
   * colas. El cliente consulta GET /orders/:id para ver cómo avanza.
   */
  @Post('checkout')
  @HttpCode(HttpStatus.ACCEPTED)
  checkout(
    @CurrentUser() user: AccessTokenClaims,
    @Body({ schema: checkoutBodySchema })
    body: z.infer<typeof checkoutBodySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Order> {
    return this.rpc.call(
      ORDERS_RPC.CHECKOUT,
      {
        actor: actorOf(user),
        customerEmail: user.email,
        payment: body.payment,
        couponCode: body.couponCode,
        addressId: body.addressId,
      },
      correlationId,
    );
  }

  /** Los tuyos. ADMIN y WAREHOUSE ven todos; ?status=CONFIRMED es la cola de despacho. */
  @Get()
  list(
    @CurrentUser() user: AccessTokenClaims,
    @Query({ schema: listOrdersQuerySchema })
    query: z.infer<typeof listOrdersQuerySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Page<OrderSummary>> {
    return this.rpc.call(
      ORDERS_RPC.LIST_ORDERS,
      { actor: actorOf(user), ...query },
      correlationId,
    );
  }

  @Get(':id')
  get(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', uuidParam) orderId: string,
    @CorrelationId() correlationId?: string,
  ): Promise<Order> {
    return this.rpc.call(
      ORDERS_RPC.GET_ORDER,
      { actor: actorOf(user), orderId },
      correlationId,
    );
  }

  /**
   * Cancela el pedido. Si ya estaba pagado, se devuelve el dinero y las
   * unidades vuelven a bodega (por colas, de forma asíncrona).
   */
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', uuidParam) orderId: string,
    @CorrelationId() correlationId?: string,
  ): Promise<Order> {
    return this.rpc.call(
      ORDERS_RPC.CANCEL_ORDER,
      { actor: actorOf(user), orderId },
      correlationId,
    );
  }
}

/** Tu libreta de direcciones de envío. */
@Controller('addresses')
export class AddressesController {
  constructor(private readonly rpc: RpcClient) {}

  @Get()
  list(
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<Address[]> {
    return this.rpc.call(
      ORDERS_RPC.LIST_ADDRESSES,
      { actor: actorOf(user) },
      correlationId,
    );
  }

  @Post()
  create(
    @CurrentUser() user: AccessTokenClaims,
    @Body({ schema: shippingAddressSchema })
    address: z.infer<typeof shippingAddressSchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Address> {
    return this.rpc.call(
      ORDERS_RPC.SAVE_ADDRESS,
      { actor: actorOf(user), id: null, address },
      correlationId,
    );
  }

  /** Reemplaza la dirección. Los pedidos ya hechos conservan la que tenían. */
  @Put(':id')
  update(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', uuidParam) id: string,
    @Body({ schema: shippingAddressSchema })
    address: z.infer<typeof shippingAddressSchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Address> {
    return this.rpc.call(
      ORDERS_RPC.SAVE_ADDRESS,
      { actor: actorOf(user), id, address },
      correlationId,
    );
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', uuidParam) id: string,
    @CorrelationId() correlationId?: string,
  ): Promise<{ id: string }> {
    return this.rpc.call(
      ORDERS_RPC.DELETE_ADDRESS,
      { actor: actorOf(user), id },
      correlationId,
    );
  }
}

const shipBodySchema = fulfillmentActionSchema.options[1].omit({ kind: true });

/**
 * Despacho: bodega lleva el pedido pagado hasta el cliente.
 * CONFIRMED → PREPARING → SHIPPED (con guía) → DELIVERED.
 */
@Controller('admin/orders')
@Roles('ADMIN', 'WAREHOUSE')
export class FulfillmentController {
  constructor(private readonly rpc: RpcClient) {}

  @Post(':id/prepare')
  @HttpCode(HttpStatus.OK)
  prepare(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', uuidParam) orderId: string,
    @CorrelationId() correlationId?: string,
  ): Promise<Order> {
    return this.fulfill(user, orderId, { kind: 'PREPARE' }, correlationId);
  }

  @Post(':id/ship')
  @HttpCode(HttpStatus.OK)
  ship(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', uuidParam) orderId: string,
    @Body({ schema: shipBodySchema }) body: z.infer<typeof shipBodySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Order> {
    return this.fulfill(user, orderId, { kind: 'SHIP', ...body }, correlationId);
  }

  @Post(':id/deliver')
  @HttpCode(HttpStatus.OK)
  deliver(
    @CurrentUser() user: AccessTokenClaims,
    @Param('id', uuidParam) orderId: string,
    @CorrelationId() correlationId?: string,
  ): Promise<Order> {
    return this.fulfill(user, orderId, { kind: 'DELIVER' }, correlationId);
  }

  private fulfill(
    user: AccessTokenClaims,
    orderId: string,
    action: z.infer<typeof fulfillmentActionSchema>,
    correlationId?: string,
  ): Promise<Order> {
    return this.rpc.call(
      ORDERS_RPC.FULFILL_ORDER,
      { actor: actorOf(user), orderId, action },
      correlationId,
    );
  }
}
