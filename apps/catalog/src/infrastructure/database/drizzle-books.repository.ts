import { Injectable } from '@nestjs/common';
import {
  and,
  arrayContains,
  asc,
  count,
  eq,
  ilike,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { TransactionContext, isUniqueViolation } from '@bookstore/common';
import { normalizeIsbn, type NewBook } from '@bookstore/contracts';
import {
  IsbnTakenError,
  type BookRecord,
  type BookSearchCriteria,
  type BookUpdate,
  type BooksRepository,
} from '../../domain/ports.js';
import * as schema from './schema.js';

const { books } = schema;

/** Escapa los comodines de LIKE para que "%" o "_" del usuario se busquen literalmente. */
export const escapeLike = (text: string): string =>
  text.replace(/[\\%_]/g, '\\$&');

@Injectable()
export class DrizzleBooksRepository implements BooksRepository {
  constructor(private readonly transactions: TransactionContext) {}

  /** La transacción de la unidad de trabajo en curso, o la base si no hay. */
  private get db(): NodePgDatabase<typeof schema> {
    return this.transactions.db as NodePgDatabase<typeof schema>;
  }

  async create(book: NewBook): Promise<BookRecord> {
    try {
      const [row] = await this.db.insert(books).values(book).returning();
      return row;
    } catch (error: unknown) {
      if (isUniqueViolation(error)) throw new IsbnTakenError();
      throw error;
    }
  }

  async findById(id: string): Promise<BookRecord | null> {
    return (
      (await this.db.query.books.findFirst({ where: eq(books.id, id) })) ?? null
    );
  }

  async updateIfVersion(
    id: string,
    expectedVersion: number,
    update: BookUpdate,
  ): Promise<BookRecord | null> {
    // Un solo UPDATE condicional: la comprobación y la escritura son atómicas.
    const [row] = await this.db
      .update(books)
      .set({
        ...update,
        version: sql`${books.version} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(books.id, id), eq(books.version, expectedVersion)))
      .returning();
    return row ?? null;
  }

  async search(
    criteria: BookSearchCriteria,
  ): Promise<{ items: BookRecord[]; total: number }> {
    const where = and(...this.conditions(criteria));
    const [items, [totalRow]] = await Promise.all([
      this.db
        .select()
        .from(books)
        .where(where)
        .orderBy(asc(books.title), asc(books.id))
        .limit(criteria.pageSize)
        .offset((criteria.page - 1) * criteria.pageSize),
      this.db.select({ value: count() }).from(books).where(where),
    ]);
    return { items, total: totalRow?.value ?? 0 };
  }

  private conditions(criteria: BookSearchCriteria): SQL[] {
    const conditions: SQL[] = [];
    if (!criteria.includeInactive) {
      conditions.push(eq(books.active, true));
    }
    if (criteria.category) {
      conditions.push(arrayContains(books.categories, [criteria.category]));
    }
    if (criteria.q) {
      const pattern = `%${escapeLike(criteria.q)}%`;
      const byText = or(
        ilike(books.title, pattern),
        sql`array_to_string(${books.authors}, ' ') ILIKE ${pattern}`,
        eq(books.isbn, normalizeIsbn(criteria.q)),
      );
      if (byText) conditions.push(byText);
    }
    return conditions;
  }
}
