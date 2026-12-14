import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import {
  CATALOG_RPC,
  bookChangesSchema,
  categorySlugSchema,
  newBookSchema,
  paginationSchema,
  type AccessTokenClaims,
  type Actor,
  type Book,
  type BookChanges,
  type NewBook,
  type Page,
} from '@bookstore/contracts';
import {
  CorrelationId,
  CurrentUser,
  Public,
  Roles,
} from '../auth/decorators.js';
import { RpcClient } from '../rpc/rpc-client.js';
import { BookAvailability, type BookView } from './book-availability.js';

const searchQuerySchema = paginationSchema.extend({
  q: z.string().trim().min(1).max(100).optional(),
  category: categorySlugSchema.optional(),
});

const versionSchema = z.number().int().positive();

const updateBodySchema = z.object({
  version: versionSchema,
  changes: bookChangesSchema,
});

const statusBodySchema = z.object({
  version: versionSchema,
  active: z.boolean(),
});

const bookIdParam = { schema: z.uuid() };

export const actorOf = (user: AccessTokenClaims): Actor => ({
  id: user.sub,
  role: user.role,
  emailVerified: user.emailVerified,
});

/** Catálogo público (lectura) y gestión de libros (solo ADMIN). */
@Controller('books')
export class BooksController {
  constructor(
    private readonly rpc: RpcClient,
    private readonly availability: BookAvailability,
  ) {}

  @Public()
  @Get()
  async search(
    @Query({ schema: searchQuerySchema })
    query: z.infer<typeof searchQuerySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Page<BookView>> {
    const page = await this.rpc.call<Page<Book>>(
      CATALOG_RPC.SEARCH_BOOKS,
      { ...query, includeInactive: false },
      correlationId,
    );
    return {
      ...page,
      items: await this.availability.enrich(page.items, correlationId),
    };
  }

  @Public()
  @Get(':id')
  async get(
    @Param('id', bookIdParam) bookId: string,
    @CorrelationId() correlationId?: string,
  ): Promise<BookView> {
    const book = await this.rpc.call<Book>(
      CATALOG_RPC.GET_BOOK,
      { bookId, includeInactive: false },
      correlationId,
    );
    const [view] = await this.availability.enrich([book], correlationId);
    return view;
  }

  @Roles('ADMIN')
  @Post()
  create(
    @Body({ schema: newBookSchema }) book: NewBook,
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<Book> {
    return this.rpc.call(
      CATALOG_RPC.CREATE_BOOK,
      { actor: actorOf(user), book },
      correlationId,
    );
  }

  @Roles('ADMIN')
  @Patch(':id')
  update(
    @Param('id', bookIdParam) bookId: string,
    @Body({ schema: updateBodySchema })
    body: { version: number; changes: BookChanges },
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<Book> {
    return this.rpc.call(
      CATALOG_RPC.UPDATE_BOOK,
      { actor: actorOf(user), bookId, ...body },
      correlationId,
    );
  }

  @Roles('ADMIN')
  @Patch(':id/status')
  setStatus(
    @Param('id', bookIdParam) bookId: string,
    @Body({ schema: statusBodySchema })
    body: { version: number; active: boolean },
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<Book> {
    return this.rpc.call(
      CATALOG_RPC.SET_BOOK_STATUS,
      { actor: actorOf(user), bookId, ...body },
      correlationId,
    );
  }
}

/** Vista de administración: incluye libros desactivados. */
@Controller('admin/books')
@Roles('ADMIN')
export class AdminBooksController {
  constructor(private readonly rpc: RpcClient) {}

  @Get()
  search(
    @Query({ schema: searchQuerySchema })
    query: z.infer<typeof searchQuerySchema>,
    @CorrelationId() correlationId?: string,
  ): Promise<Page<Book>> {
    return this.rpc.call(
      CATALOG_RPC.SEARCH_BOOKS,
      { ...query, includeInactive: true },
      correlationId,
    );
  }

  @Get(':id')
  get(
    @Param('id', bookIdParam) bookId: string,
    @CorrelationId() correlationId?: string,
  ): Promise<Book> {
    return this.rpc.call(
      CATALOG_RPC.GET_BOOK,
      { bookId, includeInactive: true },
      correlationId,
    );
  }
}
