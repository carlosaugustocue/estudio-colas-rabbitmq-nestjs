import { Injectable, Logger } from '@nestjs/common';
import { RabbitRPC } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  ORDERS_RPC,
  cancelOrderRequestSchema,
  checkoutRequestSchema,
  clearCartRequestSchema,
  deleteAddressRequestSchema,
  fulfillOrderRequestSchema,
  getCartRequestSchema,
  listAddressesRequestSchema,
  saveAddressRequestSchema,
  type Address,
  getOrderRequestSchema,
  listOrdersRequestSchema,
  setCartItemRequestSchema,
  type Cart,
  type Order,
  type OrderSummary,
  type Page,
  type RpcResult,
} from '@bookstore/contracts';
import {
  correlationIdOf,
  handleRpc,
  rpcSubscription,
} from '@bookstore/messaging';
import { AddressesService } from '../../domain/addresses.service.js';
import { FulfillmentService } from '../../domain/fulfillment.service.js';
import { OrdersService } from '../../domain/orders.service.js';

/** Puerta de entrada RPC de orders. Vuelve a validar cada petición. */
@Injectable()
export class OrdersRpcHandlers {
  private readonly logger = new Logger(OrdersRpcHandlers.name);

  constructor(
    private readonly orders: OrdersService,
    private readonly addresses: AddressesService,
    private readonly fulfillment: FulfillmentService,
  ) {}

  @RabbitRPC(rpcSubscription(ORDERS_RPC.GET_CART))
  getCart(payload: unknown): Promise<RpcResult<Cart>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.GET_CART,
      getCartRequestSchema,
      payload,
      (req) => this.orders.getCart(req),
    );
  }

  @RabbitRPC(rpcSubscription(ORDERS_RPC.SET_CART_ITEM))
  setCartItem(payload: unknown): Promise<RpcResult<Cart>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.SET_CART_ITEM,
      setCartItemRequestSchema,
      payload,
      (req) => this.orders.setCartItem(req),
    );
  }

  @RabbitRPC(rpcSubscription(ORDERS_RPC.CLEAR_CART))
  clearCart(payload: unknown): Promise<RpcResult<Cart>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.CLEAR_CART,
      clearCartRequestSchema,
      payload,
      (req) => this.orders.clearCart(req.actor),
    );
  }

  @RabbitRPC(rpcSubscription(ORDERS_RPC.CHECKOUT))
  checkout(payload: unknown, msg: ConsumeMessage): Promise<RpcResult<Order>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.CHECKOUT,
      checkoutRequestSchema,
      payload,
      (req) => this.orders.checkout(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(ORDERS_RPC.GET_ORDER))
  getOrder(payload: unknown): Promise<RpcResult<Order>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.GET_ORDER,
      getOrderRequestSchema,
      payload,
      (req) => this.orders.getOrder(req),
    );
  }

  @RabbitRPC(rpcSubscription(ORDERS_RPC.LIST_ORDERS))
  listOrders(payload: unknown): Promise<RpcResult<Page<OrderSummary>>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.LIST_ORDERS,
      listOrdersRequestSchema,
      payload,
      (req) => this.orders.listOrders(req),
    );
  }

  @RabbitRPC(rpcSubscription(ORDERS_RPC.CANCEL_ORDER))
  cancelOrder(
    payload: unknown,
    msg: ConsumeMessage,
  ): Promise<RpcResult<Order>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.CANCEL_ORDER,
      cancelOrderRequestSchema,
      payload,
      (req) => this.orders.cancelOrder(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(ORDERS_RPC.FULFILL_ORDER))
  fulfill(payload: unknown, msg: ConsumeMessage): Promise<RpcResult<Order>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.FULFILL_ORDER,
      fulfillOrderRequestSchema,
      payload,
      (req) => this.fulfillment.fulfill(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(ORDERS_RPC.LIST_ADDRESSES))
  listAddresses(payload: unknown): Promise<RpcResult<Address[]>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.LIST_ADDRESSES,
      listAddressesRequestSchema,
      payload,
      (req) => this.addresses.list(req.actor),
    );
  }

  @RabbitRPC(rpcSubscription(ORDERS_RPC.SAVE_ADDRESS))
  saveAddress(payload: unknown): Promise<RpcResult<Address>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.SAVE_ADDRESS,
      saveAddressRequestSchema,
      payload,
      (req) => this.addresses.save(req),
    );
  }

  @RabbitRPC(rpcSubscription(ORDERS_RPC.DELETE_ADDRESS))
  deleteAddress(payload: unknown): Promise<RpcResult<{ id: string }>> {
    return handleRpc(
      this.logger,
      ORDERS_RPC.DELETE_ADDRESS,
      deleteAddressRequestSchema,
      payload,
      (req) => this.addresses.delete(req),
    );
  }
}
