import { z } from 'zod';
import { BUCKETS } from './domain/cricket';

export const emailSchema = z
  .string({ error: 'Email is required.' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Enter a valid email address.' }).max(254));

export const passwordSchema = z
  .string({ error: 'Password is required.' })
  .min(6, { error: 'Password must be at least 6 characters.' })
  .max(72, { error: 'Password must be at most 72 characters.' });

export const nameSchema = z
  .string({ error: 'Name is required.' })
  .trim()
  .min(1, { error: 'Name is required.' })
  .max(60, { error: 'Name must be at most 60 characters.' });

export const signupSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  name: nameSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string({ error: 'Password is required.' }).min(1, { error: 'Password is required.' }),
});

export const predictionSchema = z.object({
  innings: z
    .number({ error: 'innings must be 1 or 2.' })
    .int({ error: 'innings must be 1 or 2.' })
    .min(1, { error: 'innings must be 1 or 2.' })
    .max(2, { error: 'innings must be 1 or 2.' }),
  over: z
    .number({ error: 'over must be an integer from 0 to 19.' })
    .int({ error: 'over must be an integer from 0 to 19.' })
    .min(0, { error: 'over must be an integer from 0 to 19.' })
    .max(19, { error: 'over must be an integer from 0 to 19.' }),
  bucket: z.enum(BUCKETS, { error: 'bucket must be one of 0-5, 6-10, 11+.' }),
});

export const chatSchema = z.object({
  text: z.string({ error: 'text must be a string.' }),
});

export const askSchema = z.object({
  question: z.string({ error: 'question must be a string.' }),
});

export const simulateSchema = z.object({
  count: z
    .number({ error: 'count must be an integer from 1 to 20.' })
    .int({ error: 'count must be an integer from 1 to 20.' })
    .min(1, { error: 'count must be an integer from 1 to 20.' })
    .max(20, { error: 'count must be an integer from 1 to 20.' })
    .optional(),
});

export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string({ error: 'endpoint is required.' })
    .trim()
    .min(1, { error: 'endpoint is required.' })
    .max(2048, { error: 'endpoint is too long.' })
    .refine((value) => /^https:\/\/\S+$/i.test(value), {
      error: 'endpoint must be an https URL.',
    }),
  keys: z.object({
    p256dh: z
      .string({ error: 'keys.p256dh is required.' })
      .trim()
      .min(1, { error: 'keys.p256dh is required.' })
      .max(512),
    auth: z
      .string({ error: 'keys.auth is required.' })
      .trim()
      .min(1, { error: 'keys.auth is required.' })
      .max(512),
  }),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z
    .string({ error: 'endpoint is required.' })
    .trim()
    .min(1, { error: 'endpoint is required.' })
    .max(2048),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type PredictionInput = z.infer<typeof predictionSchema>;
