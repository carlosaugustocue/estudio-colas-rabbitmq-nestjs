import type { Book } from '@bookstore/contracts';
import { withAvailability } from './book-availability.js';

const book = (id: string): Book => ({
  id,
  isbn: '9780307474728',
  title: `Libro ${id}`,
  authors: ['Autor'],
  publisher: null,
  categories: ['novela'],
  description: null,
  priceCents: 100,
  currency: 'COP',
  publishedYear: null,
  cover: null,
  active: true,
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

describe('withAvailability', () => {
  it('une cada libro con su disponibilidad', () => {
    const [view] = withAvailability(
      [book('a')],
      [{ bookId: 'a', available: 7, inStock: true }],
    );
    expect(view.availability).toEqual({ available: 7, inStock: true });
  });

  it('un libro que inventory aún no conoce aparece sin stock', () => {
    const [view] = withAvailability([book('nuevo')], []);
    expect(view.availability).toEqual({ available: 0, inStock: false });
  });

  it('si inventory no respondió, la disponibilidad queda en null', () => {
    const views = withAvailability([book('a'), book('b')], null);
    expect(views.map((v) => v.availability)).toEqual([null, null]);
  });
});
