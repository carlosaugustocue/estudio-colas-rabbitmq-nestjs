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
  ORDERS_RPC,
  paginationSchema,
  couponCodeSchema,
  paymentMethodSchema,
  type AccessTokenClaims,
  type Cart,
  type Order,
  type OrderSummary,
  type Page,
  type Pagination,
} from '@bookstore/contracts';
import { CorrelationId, CurrentUser } from '../auth/decorators.js';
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
});

/** ?coupon=CODIGO muestra cómo quedaría el carrito con ese cupón (no lo aparta). */
const cartQuerySchema = z.object({
  coupon: couponCodeSchema.optional(),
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
      { actor: actorOf(user), couponCode: query.coupon ?? null },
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
      },
      correlationId,
    );
  }

  @Get()
  list(
    @CurrentUser() user: AccessTokenClaims,
    @Query({ schema: paginationSchema }) query: Pagination,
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
