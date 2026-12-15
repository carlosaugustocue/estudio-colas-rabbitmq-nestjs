import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const books = pgTable(
  'books',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    isbn: text('isbn').notNull(),
    title: text('title').notNull(),
    authors: text('authors').array().notNull(),
    publisher: text('publisher'),
    /** Slugs de categoría. Las promociones por categoría (fase 5) se apoyan en ellos. */
    categories: text('categories').array().notNull(),
    description: text('description'),
    /** Centavos, entero: el dinero nunca va en coma flotante. */
    priceCents: integer('price_cents').notNull(),
    publishedYear: integer('published_year'),
    /** Base de las claves de la portada en el almacenamiento; null sin portada. */
    coverKey: text('cover_key'),
    active: boolean('active').notNull().default(true),
    /** Bloqueo optimista: sube en cada cambio y viaja en los eventos. */
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('books_isbn_unique').on(t.isbn),
    index('books_title_idx').on(t.title),
    index('books_categories_idx').using('gin', t.categories),
    check('books_price_positive', sql`${t.priceCents} > 0`),
  ],
);
