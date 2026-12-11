import { z } from "zod";

/**
 * The success envelope every enveloped API response uses. `data` is checked
 * separately against the endpoint's own schema (see requestData).
 */
export const apiSuccessSchema = z.object({
  status: z.literal("success"),
  message: z.string(),
  data: z.unknown(),
  // Lenient: the API adds rels as features grow, and links are optional hints.
  _links: z.record(z.string(), z.unknown()).optional(),
});

/** The error envelope (`data.code` is the number clients branch on). */
export const apiErrorSchema = z.object({
  status: z.literal("error"),
  message: z.string(),
  data: z
    .object({
      statusCode: z.number(),
      code: z.number().optional(),
      details: z.record(z.string(), z.unknown()).optional(),
    })
    .loose(),
});

export type ApiErrorBody = z.infer<typeof apiErrorSchema>;
