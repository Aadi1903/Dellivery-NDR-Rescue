import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

const envSchema = z.object({
  DATABASE_URL: z.string().default('postgresql://postgres:postgres@localhost:5432/dellivery_rescue?schema=public'),
  TMS_BASE_URL: z.string().url().default('https://d2fx6o52qv8n2b.cloudfront.net'),
  TMS_API_KEY: z.string().optional().default(''),
  GEMINI_API_KEY: z.string().optional().default(''),
  LLM_PROVIDER: z.enum(['gemini', 'fallback']).default('gemini'),
  ENABLE_EVAL_API: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v.toLowerCase() === 'true'),
  REMINDER_DELAY_MINUTES: z.coerce.number().int().positive().default(30),
  RTO_COST_INR: z.coerce.number().int().positive().default(175),
  APP_BASE_URL: z.string().default('http://localhost:5173'),
  PORT: z.coerce.number().int().positive().default(4000),
  DEMO_OPS_EMAIL: z.string().default('ops@dellivery.in'),
  DEMO_OPS_PASSWORD: z.string().default('dellivery123'),
  JWT_SECRET: z.string().default('dev-secret-change-me'),
});

export const config = envSchema.parse(process.env);
