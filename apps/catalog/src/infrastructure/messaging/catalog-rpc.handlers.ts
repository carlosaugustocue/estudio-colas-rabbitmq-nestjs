import { Injectable, Logger } from '@nestjs/common';
import { RabbitRPC } from '@golevelup/nestjs-rabbitmq';
import type { ConsumeMessage } from 'amqplib';
import {
  CATALOG_RPC,
  attachCoverRequestSchema,
  createBookRequestSchema,
  createCoverUploadRequestSchema,
  removeCoverRequestSchema,
  getBookRequestSchema,
  searchBooksRequestSchema,
  setBookStatusRequestSchema,
  updateBookRequestSchema,
  type Book,
  type CoverUpload,
  type Page,
  type RpcResult,
} from '@bookstore/contracts';
import {
  correlationIdOf,
  handleRpc,
  rpcSubscription,
} from '@bookstore/messaging';
import { CatalogService } from '../../domain/catalog.service.js';
import { CoverService } from '../../domain/cover.service.js';

/** Puerta de entrada RPC de catalog. Vuelve a validar cada petición. */
@Injectable()
export class CatalogRpcHandlers {
  private readonly logger = new Logger(CatalogRpcHandlers.name);

  constructor(
    private readonly catalog: CatalogService,
    private readonly covers: CoverService,
  ) {}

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

  @RabbitRPC(rpcSubscription(CATALOG_RPC.CREATE_COVER_UPLOAD))
  createCoverUpload(payload: unknown): Promise<RpcResult<CoverUpload>> {
    return handleRpc(
      this.logger,
      CATALOG_RPC.CREATE_COVER_UPLOAD,
      createCoverUploadRequestSchema,
      payload,
      (req) => this.covers.createUpload(req),
    );
  }

  @RabbitRPC(rpcSubscription(CATALOG_RPC.ATTACH_COVER))
  attachCover(payload: unknown, msg: ConsumeMessage): Promise<RpcResult<Book>> {
    return handleRpc(
      this.logger,
      CATALOG_RPC.ATTACH_COVER,
      attachCoverRequestSchema,
      payload,
      (req) => this.covers.attach(req, correlationIdOf(msg)),
    );
  }

  @RabbitRPC(rpcSubscription(CATALOG_RPC.REMOVE_COVER))
  removeCover(payload: unknown, msg: ConsumeMessage): Promise<RpcResult<Book>> {
    return handleRpc(
      this.logger,
      CATALOG_RPC.REMOVE_COVER,
      removeCoverRequestSchema,
      payload,
      (req) => this.covers.remove(req, correlationIdOf(msg)),
    );
  }
}
