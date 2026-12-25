import { book, bookId, pagination } from '../../src/books/book';

describe('pagination', () => {
  it('defaults to the first 20 books', () => {
    expect(pagination.parse({})).toEqual({ limit: 20, offset: 0 });
  });

  it.each(['1', '100'])('accepts boundary limit %s', limit => {
    expect(pagination.parse({ limit, offset: '6' })).toEqual({ limit: Number(limit), offset: 6 });
  });

  it.each([
    { limit: '0' }, { limit: '101' }, { limit: '1.5' }, { limit: '-1' },
    { offset: '-1' }, { offset: '' }, { offset: '2e3' }, { offset: ' 2' },
    { offset: '9007199254740992' }, { limit: ['2', '3'] },
  ])('rejects %j', query => {
    expect(pagination.safeParse(query).success).toBe(false);
  });
});

describe('book input', () => {
  it.each(['b01', 'b99', 'b123'])('accepts %s', id => {
    expect(bookId.safeParse(id).success).toBe(true);
  });

  it.each(['', 'b', 'B01', 'c01', 'b1x', 'b' + '1'.repeat(33)])('rejects %s', id => {
    expect(bookId.safeParse(id).success).toBe(false);
  });

  it('rejects blank text before seeding', () => {
    expect(book.safeParse({ id: 'b01', title: ' ', author: 'A', summary: 'B' }).success).toBe(false);
  });
});
