import { Injectable, Logger } from '@nestjs/common';
import {
  INVENTORY_RPC,
  type Availability,
  type Book,
} from '@bookstore/contracts';
import { RpcClient } from '../rpc/rpc-client.js';

/** Corto a propósito: si inventory tarda, se muestra el libro sin disponibilidad en vez de hacer esperar al cliente. */
const AVAILABILITY_TIMEOUT_MS = 1_500;

export type PublicAvailability = Pick<Availability, 'available' | 'inStock'>;

/** null = no se pudo consultar inventory (degradación elegante). */
export type BookView = Book & { availability: PublicAvailability | null };

/**
 * Une cada libro con su disponibilidad. Un libro que inventory aún no
 * conoce (el evento book.created todavía no llegó) se muestra sin stock.
 */
export function withAvailability(
  books: readonly Book[],
  availability: readonly Availability[] | null,
): BookView[] {
  const byId = new Map(availability?.map((a) => [a.bookId, a]));
  return books.map((book) => {
    if (!availability) {
      return { ...book, availability: null };
    }
    const found = byId.get(book.id);
    return {
      ...book,
      availability: found
        ? { available: found.available, inStock: found.inStock }
        : { available: 0, inStock: false },
    };
  });
}

/**
 * Composición en el gateway: catalog sabe del libro, inventory de sus
 * unidades. El gateway pide a cada uno lo suyo y lo junta en una respuesta.
 */
@Injectable()
export class BookAvailability {
  private readonly logger = new Logger(BookAvailability.name);

  constructor(private readonly rpc: RpcClient) {}

  async enrich(
    books: readonly Book[],
    correlationId?: string,
  ): Promise<BookView[]> {
    if (books.length === 0) {
      return [];
    }
    try {
      const availability = await this.rpc.call<Availability[]>(
        INVENTORY_RPC.GET_AVAILABILITY,
        { bookIds: books.map((b) => b.id) },
        correlationId,
        AVAILABILITY_TIMEOUT_MS,
      );
      return withAvailability(books, availability);
    } catch (error: unknown) {
      this.logger.warn({
        msg: 'Inventory no respondió; libros sin disponibilidad',
        correlationId,
        err: error,
      });
      return withAvailability(books, null);
    }
  }
}
