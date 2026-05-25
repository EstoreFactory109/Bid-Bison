/**
 * validate.middleware.ts
 *
 * Zod-based request validation middleware factory.
 *
 * Usage — apply to any route that needs runtime type checking:
 *
 *   import { validate } from '../middleware/validate.middleware.js';
 *   import { z } from 'zod';
 *
 *   const LoginSchema = z.object({
 *     email:    z.string().email(),
 *     password: z.string().min(6),
 *   });
 *
 *   router.post('/login', validate({ body: LoginSchema }), handler);
 *
 * validate() checks body, query, and params independently — pass only the
 * schemas you need.  Validated (and coerced) values replace the raw req
 * properties so the handler always works with clean typed data.
 *
 * On failure a 400 is returned immediately with structured error detail:
 *   {
 *     success: false,
 *     message: "Validation failed",
 *     errors: [{ field: "email", message: "Invalid email" }]
 *   }
 */

import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';

type AnyZodObject = z.ZodTypeAny;

interface ValidateSchemas {
  body?:   AnyZodObject;
  query?:  AnyZodObject;
  params?: AnyZodObject;
}

export function validate(schemas: ValidateSchemas) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const errors: Array<{ field: string; message: string }> = [];

    for (const [target, schema] of Object.entries(schemas) as [keyof ValidateSchemas, AnyZodObject][]) {
      const result = schema.safeParse(req[target]);

      if (!result.success) {
        // Flatten Zod error tree into a simple list of { field, message }
        const flat = result.error.flatten();

        for (const [field, messages] of Object.entries(flat.fieldErrors)) {
          errors.push({
            field,
            message: (messages as string[])[0] ?? 'Invalid value',
          });
        }

        if (flat.formErrors.length) {
          errors.push({
            field: target,
            message: flat.formErrors[0] ?? 'Invalid value',
          });
        }
      } else {
        // Replace raw data with coerced/parsed data (e.g. string "123" → number 123)
        (req as unknown as Record<string, unknown>)[target] = result.data as unknown;
      }
    }

    if (errors.length) {
      res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors,
      });
      return;
    }

    next();
  };
}

// ── Common reusable schemas ───────────────────────────────────────────────────

/** Pagination query params — page and limit with sensible defaults. */
export const PaginationSchema = z.object({
  page:  z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

/** Marketplace query param — required string. */
export const MarketplaceParamSchema = z.object({
  marketplace_id: z.string().min(1, 'marketplace_id is required'),
});

/** Date range query params — both required, ISO format YYYY-MM-DD. */
export const DateRangeSchema = z.object({
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'start_date must be YYYY-MM-DD'),
  end_date:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'end_date must be YYYY-MM-DD'),
});

/** Numeric route param — coerces ":id" string to number. */
export const IdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});
