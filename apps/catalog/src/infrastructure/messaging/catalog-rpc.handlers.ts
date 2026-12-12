import { Injectable, Logger } from '@nestjs/common';
import { RabbitRPC } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  CATALOG_RPC,
  createBookRequestSchema,
  getBookRequestSchema,
  searchBooksRequestSchema,
  setBookStatusRequestSchema,
  updateBookRequestSchema,
  type Book,
  type Page,
  type RpcResult,
} from '@bookstore/contracts';
import {
  correlationIdOf,
  handleRpc,
  rpcSubscription,
} from '@bookstore/messaging';
import { CatalogService } from '../../domain/catalog.service.js';

/** Puerta de entrada RPC de catalog. Vuelve a validar cada petición. */
@Injectable()
export class CatalogRpcHandlers {
  private readonly logger = new Logger(CatalogRpcHandlers.name);

  constructor(private readonly catalog: CatalogService) {}

  @RabbitRPC(rpcSubscription(CATALOG_RPC.CREATE_BOOK))
  create(payload: unknown, msg: ConsumeMessage): Promise<RpcResult<Book>> {
    return handleRpc(
      this.logger,
      CATALOG_RPC.CREATE_BOOK,
      createBookRequestSchema,
      payload,
      (req) => this.catalog.create(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(CATALOG_RPC.UPDATE_BOOK))
  update(payload: unknown, msg: ConsumeMessage): Promise<RpcResult<Book>> {
    return handleRpc(
      this.logger,
      CATALOG_RPC.UPDATE_BOOK,
      updateBookRequestSchema,
      payload,
      (req) => this.catalog.update(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(CATALOG_RPC.SET_BOOK_STATUS))
  setStatus(payload: unknown, msg: ConsumeMessage): Promise<RpcResult<Book>> {
    return handleRpc(
      this.logger,
      CATALOG_RPC.SET_BOOK_STATUS,
      setBookStatusRequestSchema,
      payload,
      (req) => this.catalog.setStatus(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(CATALOG_RPC.GET_BOOK))
  get(payload: unknown): Promise<RpcResult<Book>> {
    return handleRpc(
      this.logger,
      CATALOG_RPC.GET_BOOK,
      getBookRequestSchema,
      payload,
      (req) => this.catalog.get(req),
    );
  }

  @RabbitRPC(rpcSubscription(CATALOG_RPC.SEARCH_BOOKS))
  search(payload: unknown): Promise<RpcResult<Page<Book>>> {
    return handleRpc(
      this.logger,
      CATALOG_RPC.SEARCH_BOOKS,
      searchBooksRequestSchema,
      payload,
      (req) => this.catalog.search(req),
    );
  }
}
