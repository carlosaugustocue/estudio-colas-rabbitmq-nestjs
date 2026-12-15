import { z } from 'zod';
import { actorSchema, paginationSchema } from '../common/common.schemas.js';
import { isValidIsbn13, normalizeIsbn } from './isbn.js';

/** Routing keys de bookstore.rpc atendidas por el servicio catalog. */
export const CATALOG_RPC = {
  CREATE_BOOK: 'catalog.create-book',
  UPDATE_BOOK: 'catalog.update-book',
  SET_BOOK_STATUS: 'catalog.set-book-status',
  GET_BOOK: 'catalog.get-book',
  SEARCH_BOOKS: 'catalog.search-books',
  CREATE_COVER_UPLOAD: 'catalog.create-cover-upload',
  ATTACH_COVER: 'catalog.attach-cover',
  REMOVE_COVER: 'catalog.remove-cover',
} as const;

export const CURRENCY = 'COP';

/** Precio máximo: 10 millones de pesos, en centavos. */
const MAX_PRICE_CENTS = 1_000_000_000;

export const isbnSchema = z
  .string()
  .transform(normalizeIsbn)
  .refine(isValidIsbn13, 'ISBN-13 inválido');

/** Slug de categoría: minúsculas, números y guiones ("ciencia-ficcion"). */
export const categorySlugSchema = z
  .string()
  .min(2)
  .max(40)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug inválido');

/** Campos editables de un libro. El ISBN es su identidad: no se cambia. */
const editableBookFields = {
  title: z.string().trim().min(1).max(300),
  authors: z.array(z.string().trim().min(1).max(120)).min(1).max(10),
  publisher: z.string().trim().min(1).max(120).nullable(),
  categories: z.array(categorySlugSchema).min(1).max(5),
  description: z.string().trim().max(4000).nullable(),
  /** Siempre en centavos y como entero: el dinero nunca va en coma flotante. */
  priceCents: z.number().int().positive().max(MAX_PRICE_CENTS),
  publishedYear: z.number().int().min(1450).max(2100).nullable(),
};

export const newBookSchema = z.object({
  isbn: isbnSchema,
  ...editableBookFields,
  publisher: editableBookFields.publisher.default(null),
  description: editableBookFields.description.default(null),
  publishedYear: editableBookFields.publishedYear.default(null),
});

export const bookChangesSchema = z
  .object(editableBookFields)
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'No hay cambios',
  });

export const createBookRequestSchema = z.object({
  actor: actorSchema,
  book: newBookSchema,
});

/**
 * `version` es el bloqueo optimista: hay que mandar la versión que se leyó.
 * Si otro admin guardó antes, la versión ya no coincide y se rechaza.
 */
export const updateBookRequestSchema = z.object({
  actor: actorSchema,
  bookId: z.uuid(),
  version: z.number().int().positive(),
  changes: bookChangesSchema,
});

export const setBookStatusRequestSchema = z.object({
  actor: actorSchema,
  bookId: z.uuid(),
  version: z.number().int().positive(),
  active: z.boolean(),
});

export const getBookRequestSchema = z.object({
  bookId: z.uuid(),
  includeInactive: z.boolean().default(false),
});

export const searchBooksRequestSchema = paginationSchema.extend({
  q: z.string().trim().min(1).max(100).optional(),
  category: categorySlugSchema.optional(),
  includeInactive: z.boolean().default(false),
});

/** Portadas: formatos que se aceptan al subir y tamaño máximo del original. */
export const COVER_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const COVER_MAX_BYTES = 2 * 1024 * 1024;

/** El admin declara tipo y tamaño: la URL firmada solo acepta exactamente eso. */
export const createCoverUploadRequestSchema = z.object({
  actor: actorSchema,
  bookId: z.uuid(),
  contentType: z.enum(COVER_CONTENT_TYPES),
  contentLength: z.number().int().positive().max(COVER_MAX_BYTES),
});

export const attachCoverRequestSchema = z.object({
  actor: actorSchema,
  bookId: z.uuid(),
  version: z.number().int().positive(),
  uploadId: z.uuid(),
});

export const removeCoverRequestSchema = z.object({
  actor: actorSchema,
  bookId: z.uuid(),
  version: z.number().int().positive(),
});

export type NewBook = z.infer<typeof newBookSchema>;
export type BookChanges = z.infer<typeof bookChangesSchema>;
export type CreateBookRequest = z.infer<typeof createBookRequestSchema>;
export type UpdateBookRequest = z.infer<typeof updateBookRequestSchema>;
export type SetBookStatusRequest = z.infer<typeof setBookStatusRequestSchema>;
export type GetBookRequest = z.infer<typeof getBookRequestSchema>;
export type SearchBooksRequest = z.infer<typeof searchBooksRequestSchema>;
export type CreateCoverUploadRequest = z.infer<
  typeof createCoverUploadRequestSchema
>;
export type AttachCoverRequest = z.infer<typeof attachCoverRequestSchema>;
export type RemoveCoverRequest = z.infer<typeof removeCoverRequestSchema>;

/** Portada ya procesada: WebP sin metadatos, en dos tamaños. */
export interface BookCover {
  /** 200 px de ancho, para listados y carrito. */
  thumbUrl: string;
  /** 600 px de ancho, para la ficha del libro. */
  detailUrl: string;
}

/** Lo que recibe el cliente para subir el archivo: `PUT url` con `headers` tal cual. */
export interface CoverUpload {
  uploadId: string;
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresAt: string;
}

export interface Book {
  id: string;
  isbn: string;
  title: string;
  authors: string[];
  publisher: string | null;
  categories: string[];
  description: string | null;
  priceCents: number;
  currency: typeof CURRENCY;
  publishedYear: number | null;
  cover: BookCover | null;
  active: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
