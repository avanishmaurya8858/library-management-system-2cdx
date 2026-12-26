import type { Express } from 'express';
import DataLoader from 'dataloader';
import {
  buildSchema, execute, getArgumentValues, getVariableValues, GraphQLError, Kind,
  NoSchemaIntrospectionCustomRule, parse, specifiedRules, validate, type SelectionSetNode,
} from 'graphql';
import { z } from 'zod';
import {
  book, bookId, bookPage, discoveryResult, pageArgs, recommendationArgs, searchArgs, semanticArgs,
  type Book, type SearchArgs,
} from '@library/contracts';

const schema = buildSchema(`
  type Book { id: ID!, title: String!, author: String!, summary: String! }
  type BookPage { items: [Book!]!, total: Int! }
  enum RetrievalMode { VECTOR KEYWORD }
  type Discovery { items: [Book!]!, mode: RetrievalMode!, model: String }
  type Query {
    book(id: ID!): Book
    semanticSearch(query: String!, limit: Int = 3): Discovery
    recommendations(bookId: ID!, limit: Int = 3): Discovery
    books(limit: Int = 20, offset: Int = 0): BookPage
    searchBooks(query: String, author: String, title: String, limit: Int = 20, offset: Int = 0): BookPage
  }
`);

const pageSchemas = {
  books: pageArgs, searchBooks: searchArgs, semanticSearch: semanticArgs, recommendations: recommendationArgs,
};

const envelope = z.strictObject({
  query: z.string().min(1).max(4096),
  variables: z.record(z.string(), z.unknown()).nullish(),
  operationName: z.string().nullish(),
});

function problem(code: string, message: string) {
  return new GraphQLError(message, { extensions: { code } });
}

export function prepare(input: unknown) {
  const { query, variables, operationName } = envelope.parse(input);
  const document = parse(query, { maxTokens: 400 });
  const operations = document.definitions.filter(node => node.kind === Kind.OPERATION_DEFINITION);
  const operation = operations[0];
  if (operations.length !== 1 || operation?.operation !== 'query' ||
      (operationName != null && operationName !== operation.name?.value)) {
    throw problem('INVALID_OPERATION', 'Provide one read-only query');
  }
  const errors = validate(schema, document, [...specifiedRules, NoSchemaIntrospectionCustomRule], { maxErrors: 5 });
  if (errors.length) throw problem('INVALID_QUERY', 'Query does not match the book schema');
  const args = getVariableValues(schema, operation.variableDefinitions ?? [], variables ?? {});
  if (args.errors) throw problem('INVALID_VARIABLES', 'Invalid query variables');

  // Count every alias and fragment expansion, including conditional selections.
  const fragments = new Map(document.definitions.filter(node => node.kind === Kind.FRAGMENT_DEFINITION)
    .map(node => [node.name.value, node.selectionSet]));
  const roots = schema.getQueryType()!.getFields();
  let selections = 0;
  let calls = 0;
  let records = 0;
  const limit = () => problem('QUERY_LIMIT', 'Query exceeds the selection, depth or page budget');
  function check(set: SelectionSetNode, depth: number) {
    for (const node of set.selections) {
      if (++selections > 80 || depth > 3) throw limit();
      if (node.kind === Kind.FRAGMENT_SPREAD) {
        check(fragments.get(node.name.value)!, depth);
      } else if (node.kind === Kind.INLINE_FRAGMENT) {
        check(node.selectionSet, depth);
      } else {
        const name = node.name.value;
        if (depth === 1 && name !== '__typename') {
          const values = getArgumentValues(roots[name]!, node, args.coerced);
          if (name === 'book') {
            bookId.parse(values.id);
            records++;
          } else {
            records += pageSchemas[name as keyof typeof pageSchemas].parse(values).limit;
          }
          if (++calls > 10 || records > 200) throw limit();
        }
        if (node.selectionSet) check(node.selectionSet, depth + 1);
      }
    }
  }
  check(operation.selectionSet, 1);
  return { document, variableValues: variables ?? {} };
}

function clients(catalog: string, search: string, requestId: string) {
  async function read<T>(service: 'catalog' | 'search', path: string, shape: z.ZodType<T>) {
    try {
      const response = await fetch((service === 'catalog' ? catalog : search) + path, {
        headers: { 'x-request-id': requestId }, signal: AbortSignal.timeout(3000), redirect: 'error',
      });
      const data = await response.json();
      if (response.status === 404 && data?.error?.code === 'BOOK_NOT_FOUND') return shape.parse(null);
      if (!response.ok) throw new Error();
      return shape.parse(data);
    } catch {
      if (service === 'search') throw problem('SEARCH_UNAVAILABLE', path.startsWith('/v1/search?')
        ? 'Keyword search is temporarily unavailable' : 'Search is temporarily unavailable');
      throw problem('CATALOG_UNAVAILABLE', 'Catalog is temporarily unavailable');
    }
  }

  // A new loader per request batches aliases without caching across librarian edits.
  const byId = new DataLoader<string, Book | null>(async ids => {
    const { items } = await read('catalog', '/internal/books/batch?ids=' + ids.join(','),
      z.object({ items: book.array() }));
    const found = new Map(items.map(item => [item.id, item]));
    return ids.map(id => found.get(id) ?? null);
  });
  return {
    book: ({ id }: { id: string }) => byId.load(id),
    books: ({ limit, offset }: z.infer<typeof pageArgs>) =>
      read('catalog', '/v1/books?limit=' + limit + '&offset=' + offset, bookPage),
    semanticSearch: ({ query, limit }: z.infer<typeof semanticArgs>) =>
      read('search', '/v1/search/semantic?' + new URLSearchParams({ q: query, limit: String(limit) }), discoveryResult),
    recommendations: ({ bookId, limit }: z.infer<typeof recommendationArgs>) =>
      read('search', '/v1/recommendations?bookId=' + bookId + '&limit=' + limit, discoveryResult.nullable()),
    searchBooks: ({ query, author, title, limit, offset }: SearchArgs) => {
      const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
      if (query) params.set('q', query);
      if (author) params.set('author', author);
      if (title) params.set('title', title);
      return read('search', '/v1/search?' + params, bookPage);
    },
  };
}

export function registerGraphql(app: Express, catalog: string, search: string) {
  app.post('/graphql', async (req, res) => {
    let prepared;
    try {
      prepared = prepare(req.body);
    } catch (error) {
      const safe = error instanceof GraphQLError && error.extensions.code
        ? error : problem('INVALID_QUERY', 'Malformed query, arguments or variables');
      return res.status(400).json({ errors: [safe] });
    }
    const rootValue = clients(catalog, search, String(res.getHeader('X-Request-Id')));
    res.json(await execute({ schema, rootValue, ...prepared }));
  });
}
