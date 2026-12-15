import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import {
  CATALOG_RPC,
  COVER_CONTENT_TYPES,
  COVER_MAX_BYTES,
  bookChangesSchema,
  categorySlugSchema,
  newBookSchema,
  paginationSchema,
  type AccessTokenClaims,
  type Actor,
  type Book,
  type BookChanges,
  type CoverUpload,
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

const coverUploadBodySchema = z.object({
  contentType: z.enum(COVER_CONTENT_TYPES),
  /** Bytes exactos del archivo: la URL firmada solo acepta ese tamaño. */
  contentLength: z.number().int().positive().max(COVER_MAX_BYTES),
});

const attachCoverBodySchema = z.object({
  uploadId: z.uuid(),
  version: versionSchema,
});

const removeCoverQuerySchema = z.object({
  version: z.coerce.number().int().positive(),
});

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

  /**
   * Paso 1 de 3: URL firmada (10 min) para subir el original directo al
   * almacenamiento con `PUT` y los headers indicados. JPG, PNG o WebP, ≤ 2 MB.
   */
  @Roles('ADMIN')
  @Post(':id/cover/upload')
  createCoverUpload(
    @Param('id', bookIdParam) bookId: string,
    @Body({ schema: coverUploadBodySchema })
    body: z.infer<typeof coverUploadBodySchema>,
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<CoverUpload> {
    return this.rpc.call(
      CATALOG_RPC.CREATE_COVER_UPLOAD,
      { actor: actorOf(user), bookId, ...body },
      correlationId,
    );
  }

  /** Paso 3 de 3: catalog valida la imagen, la reprocesa sin metadatos y la publica. */
  @Roles('ADMIN')
  @Put(':id/cover')
  attachCover(
    @Param('id', bookIdParam) bookId: string,
    @Body({ schema: attachCoverBodySchema })
    body: z.infer<typeof attachCoverBodySchema>,
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<Book> {
    return this.rpc.call(
      CATALOG_RPC.ATTACH_COVER,
      { actor: actorOf(user), bookId, ...body },
      correlationId,
    );
  }

  @Roles('ADMIN')
  @Delete(':id/cover')
  @HttpCode(HttpStatus.OK)
  removeCover(
    @Param('id', bookIdParam) bookId: string,
    @Query({ schema: removeCoverQuerySchema })
    query: z.infer<typeof removeCoverQuerySchema>,
    @CurrentUser() user: AccessTokenClaims,
    @CorrelationId() correlationId?: string,
  ): Promise<Book> {
    return this.rpc.call(
      CATALOG_RPC.REMOVE_COVER,
      { actor: actorOf(user), bookId, version: query.version },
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
