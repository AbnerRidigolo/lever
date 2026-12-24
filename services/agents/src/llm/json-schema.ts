import { transformJSONSchema } from '@anthropic-ai/sdk/lib/transform-json-schema';
import { z } from 'zod';

/** JSON Schema accepted by structured outputs and strict tools, from a Zod schema. */
export function toProviderSchema(schema: z.ZodType): ReturnType<typeof transformJSONSchema> {
  return transformJSONSchema(z.toJSONSchema(schema));
}
