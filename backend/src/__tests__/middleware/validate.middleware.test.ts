/**
 * Tests for validate.middleware — the Zod request-validation factory.
 *
 * IT MUTATES THE REQUEST, WHICH IS THE POINT AND THE RISK
 * On success the parsed (coerced) data REPLACES `req.body` / `req.query` /
 * `req.params`, so handlers receive `page: 1` rather than `page: "1"`. Under
 * Express 5 `req.query` is defined as a getter on the prototype, and assigning
 * to it is exactly the kind of thing that works in one minor version and stops
 * working in the next. The tests below assert the coercion is actually visible
 * to the handler for each target, so a silent regression is caught here rather
 * than as a NaN in a SQL LIMIT.
 *
 * PARTIAL REPLACEMENT ON FAILURE
 * Each target is parsed independently, and a successful target is replaced even
 * when a sibling fails and the request 400s. Harmless today (the handler never
 * runs) but it means the middleware is not atomic — pinned so nobody relies on
 * it being so.
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  DateRangeSchema,
  IdParamSchema,
  MarketplaceParamSchema,
  PaginationSchema,
  validate,
} from '../../middleware/validate.middleware.js';
import { mockNext, mockRequest, mockResponse } from '../helpers/express.js';

const errorsOf = (res: ReturnType<typeof mockResponse>) =>
  (res.body as { errors: Array<{ field: string; message: string }> }).errors;

describe('validate — success', () => {
  it('calls next() and leaves the response untouched', () => {
    const req = mockRequest({ body: { email: 'user@example.com' } });
    const res = mockResponse();
    const next = mockNext();

    validate({ body: z.object({ email: z.string().email() }) })(req, res as never, next);

    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('replaces req.body with the COERCED data', () => {
    const req = mockRequest({ body: { count: '42' } });
    validate({ body: z.object({ count: z.coerce.number() }) })(
      req,
      mockResponse() as never,
      mockNext(),
    );
    expect(req.body).toEqual({ count: 42 });
    expect(typeof req.body.count).toBe('number');
  });

  it('replaces req.query with the coerced data — the Express 5 getter case', () => {
    // If assigning to req.query ever becomes a no-op, the handler keeps the raw
    // strings and a `LIMIT "50"` reaches MySQL. This is the assertion that
    // catches that.
    const req = mockRequest({ query: { page: '3', limit: '25' } });
    validate({ query: PaginationSchema })(req, mockResponse() as never, mockNext());

    expect(req.query).toEqual({ page: 3, limit: 25 });
    expect(typeof (req.query as unknown as { page: unknown }).page).toBe('number');
  });

  it('replaces req.params with the coerced data', () => {
    const req = mockRequest({ params: { id: '7' } });
    validate({ params: IdParamSchema })(req, mockResponse() as never, mockNext());
    expect(req.params).toEqual({ id: 7 });
  });

  it('applies schema defaults', () => {
    const req = mockRequest({ query: {} });
    validate({ query: PaginationSchema })(req, mockResponse() as never, mockNext());
    expect(req.query).toEqual({ page: 1, limit: 50 });
  });

  it('STRIPS unknown keys — a Zod object is not passthrough', () => {
    // Consequence worth knowing: a handler cannot read a field its schema does
    // not declare, so adding a query param means adding it to the schema too.
    const req = mockRequest({ body: { known: 'x', unknown: 'y' } });
    validate({ body: z.object({ known: z.string() }) })(req, mockResponse() as never, mockNext());
    expect(req.body).toEqual({ known: 'x' });
    expect(req.body).not.toHaveProperty('unknown');
  });

  it('validates several targets in one call', () => {
    const req = mockRequest({ body: { name: 'x' }, query: { page: '2' }, params: { id: '5' } });
    const next = mockNext();
    validate({
      body: z.object({ name: z.string() }),
      query: PaginationSchema,
      params: IdParamSchema,
    })(req, mockResponse() as never, next);

    expect(next).toHaveBeenCalledOnce();
    expect(req.params).toEqual({ id: 5 });
    expect((req.query as unknown as { page: number }).page).toBe(2);
  });

  it('leaves a target alone when no schema is supplied for it', () => {
    const req = mockRequest({ body: { a: 1 }, query: { raw: 'untouched' } });
    validate({ body: z.object({ a: z.number() }) })(req, mockResponse() as never, mockNext());
    expect(req.query).toEqual({ raw: 'untouched' });
  });

  it('an empty schema set passes everything through', () => {
    const req = mockRequest({ body: { anything: true } });
    const next = mockNext();
    validate({})(req, mockResponse() as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.body).toEqual({ anything: true });
  });
});

describe('validate — failure', () => {
  it('400s with the documented envelope', () => {
    const req = mockRequest({ body: { email: 'not-an-email' } });
    const res = mockResponse();
    const next = mockNext();

    validate({ body: z.object({ email: z.string().email() }) })(req, res as never, next);

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ success: false, message: 'Validation failed' });
    expect(next).not.toHaveBeenCalled();
  });

  it('names the failing field', () => {
    const req = mockRequest({ body: { email: 'nope' } });
    const res = mockResponse();
    validate({ body: z.object({ email: z.string().email() }) })(req, res as never, mockNext());
    expect(errorsOf(res)[0]!.field).toBe('email');
  });

  it('reports one error per failing field', () => {
    const req = mockRequest({ body: { email: 'nope', age: 'abc' } });
    const res = mockResponse();
    validate({ body: z.object({ email: z.string().email(), age: z.number() }) })(
      req,
      res as never,
      mockNext(),
    );
    expect(errorsOf(res).map((e) => e.field).sort()).toEqual(['age', 'email']);
  });

  it('reports only the FIRST message per field', () => {
    // `(messages as string[])[0]`. A field failing three rules surfaces one
    // message, so the client cannot show a complete list for that field.
    const req = mockRequest({ body: { pw: 'x' } });
    const res = mockResponse();
    validate({ body: z.object({ pw: z.string().min(8).regex(/\d/).regex(/[A-Z]/) }) })(
      req,
      res as never,
      mockNext(),
    );
    expect(errorsOf(res).filter((e) => e.field === 'pw')).toHaveLength(1);
  });

  it('accumulates errors across TARGETS', () => {
    const req = mockRequest({ body: { a: 'bad' }, params: { id: 'bad' } });
    const res = mockResponse();
    validate({ body: z.object({ a: z.number() }), params: IdParamSchema })(
      req,
      res as never,
      mockNext(),
    );
    expect(errorsOf(res).map((e) => e.field).sort()).toEqual(['a', 'id']);
  });

  it('files a form-level error under the target name', () => {
    // A top-level refinement has no field, so `flat.formErrors` is attributed
    // to 'body'/'query'/'params' rather than being dropped.
    const schema = z.object({ a: z.number() }).refine(() => false, { message: 'whole thing bad' });
    const req = mockRequest({ body: { a: 1 } });
    const res = mockResponse();
    validate({ body: schema })(req, res as never, mockNext());

    expect(errorsOf(res)).toEqual([{ field: 'body', message: 'whole thing bad' }]);
  });

  it('400s when a required target is not an object at all', () => {
    const req = mockRequest({ body: undefined as never });
    const res = mockResponse();
    validate({ body: z.object({ a: z.number() }) })(req, res as never, mockNext());
    expect(res.statusCode).toBe(400);
  });

  it('NOT ATOMIC: a passing target is replaced even though the request 400s', () => {
    // Parsing and assignment happen per-target inside the loop, before the
    // error check. Harmless because the handler never runs — but it means the
    // middleware is not all-or-nothing, and a later refactor relying on that
    // would be wrong.
    const req = mockRequest({ query: { page: '3' }, body: { a: 'bad' } });
    const res = mockResponse();
    validate({ query: PaginationSchema, body: z.object({ a: z.number() }) })(
      req,
      res as never,
      mockNext(),
    );

    expect(res.statusCode).toBe(400);
    expect((req.query as unknown as { page: unknown }).page).toBe(3);
  });

  it('sends the body exactly once', () => {
    const req = mockRequest({ body: { a: 'bad' } });
    const res = mockResponse();
    validate({ body: z.object({ a: z.number() }) })(req, res as never, mockNext());
    expect(res.json).toHaveBeenCalledOnce();
  });
});

describe('PaginationSchema', () => {
  const parse = (query: unknown) => PaginationSchema.safeParse(query);

  it('defaults to page 1, limit 50', () => {
    expect(parse({}).data).toEqual({ page: 1, limit: 50 });
  });

  it('coerces numeric strings', () => {
    expect(parse({ page: '3', limit: '10' }).data).toEqual({ page: 3, limit: 10 });
  });

  it('rejects page 0 and negatives — positive only', () => {
    expect(parse({ page: '0' }).success).toBe(false);
    expect(parse({ page: '-1' }).success).toBe(false);
  });

  it('rejects a fractional page or limit', () => {
    expect(parse({ page: '1.5' }).success).toBe(false);
    expect(parse({ limit: '10.5' }).success).toBe(false);
  });

  it('accepts limit 1 and 500 — both boundaries inclusive', () => {
    expect(parse({ limit: '1' }).data?.limit).toBe(1);
    expect(parse({ limit: '500' }).data?.limit).toBe(500);
  });

  it('REJECTS an over-cap limit rather than clamping it', () => {
    // Deliberate divergence from pagination.util.buildPagination, which silently
    // clamps 501 → 500. This schema 400s instead. Both are defensible; a caller
    // must know which layer it is behind.
    expect(parse({ limit: '501' }).success).toBe(false);
  });

  it('rejects a non-numeric value', () => {
    expect(parse({ page: 'abc' }).success).toBe(false);
  });
});

describe('MarketplaceParamSchema', () => {
  it('accepts a non-empty marketplace_id', () => {
    expect(MarketplaceParamSchema.safeParse({ marketplace_id: 'ATVPDKIKX0DER' }).success).toBe(true);
  });

  it('rejects empty and missing, with a named message', () => {
    const empty = MarketplaceParamSchema.safeParse({ marketplace_id: '' });
    expect(empty.success).toBe(false);
    expect(empty.error?.flatten().fieldErrors.marketplace_id?.[0]).toBe('marketplace_id is required');
    expect(MarketplaceParamSchema.safeParse({}).success).toBe(false);
  });

  it('does NOT validate the id against the real marketplace list', () => {
    // Any non-empty string passes; an unknown id fails later at the query layer.
    expect(MarketplaceParamSchema.safeParse({ marketplace_id: 'NOT_A_REAL_ID' }).success).toBe(true);
  });
});

describe('DateRangeSchema', () => {
  it('accepts a well-formed range', () => {
    expect(
      DateRangeSchema.safeParse({ start_date: '2026-01-01', end_date: '2026-01-31' }).success,
    ).toBe(true);
  });

  it('requires both dates', () => {
    expect(DateRangeSchema.safeParse({ start_date: '2026-01-01' }).success).toBe(false);
    expect(DateRangeSchema.safeParse({ end_date: '2026-01-31' }).success).toBe(false);
  });

  it('rejects other date formats', () => {
    for (const start_date of ['2026-1-1', '01/01/2026', '2026-01-01T00:00:00Z', '20260101', '']) {
      expect(
        DateRangeSchema.safeParse({ start_date, end_date: '2026-01-31' }).success,
        start_date,
      ).toBe(false);
    }
  });

  it('is a SHAPE check only — it accepts an impossible date', () => {
    // The regex does not know about calendars, so 2026-02-31 and 2026-13-45
    // pass. Downstream SQL treats them as invalid dates. Pinned so nobody
    // assumes this schema guarantees a real day.
    expect(DateRangeSchema.safeParse({ start_date: '2026-02-31', end_date: '2026-13-45' }).success).toBe(true);
  });

  it('does NOT check that start precedes end', () => {
    expect(
      DateRangeSchema.safeParse({ start_date: '2026-12-31', end_date: '2026-01-01' }).success,
    ).toBe(true);
  });

  it('names each field in its message', () => {
    const result = DateRangeSchema.safeParse({ start_date: 'x', end_date: 'y' });
    const fields = result.error?.flatten().fieldErrors;
    expect(fields?.start_date?.[0]).toBe('start_date must be YYYY-MM-DD');
    expect(fields?.end_date?.[0]).toBe('end_date must be YYYY-MM-DD');
  });
});

describe('IdParamSchema', () => {
  it('coerces a route-param string to a number', () => {
    expect(IdParamSchema.safeParse({ id: '42' }).data).toEqual({ id: 42 });
  });

  it('rejects 0, negatives, fractions and non-numerics', () => {
    for (const id of ['0', '-1', '1.5', 'abc', '']) {
      expect(IdParamSchema.safeParse({ id }).success, id).toBe(false);
    }
  });

  it('rejects a missing id', () => {
    expect(IdParamSchema.safeParse({}).success).toBe(false);
  });

  it('accepts a large id', () => {
    expect(IdParamSchema.safeParse({ id: '2147483647' }).data).toEqual({ id: 2147483647 });
  });
});
