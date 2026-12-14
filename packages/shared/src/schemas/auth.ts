import { z } from 'zod';

export const PasswordSchema = z
  .string()
  .min(8, '密码长度至少为 8 位')
  .max(128, '密码长度不能超过 128 位');

export const SetupRequestSchema = z.object({
  password: PasswordSchema,
});

export type SetupRequest = z.infer<typeof SetupRequestSchema>;

export const LoginRequestSchema = z.object({
  password: z.string().min(1, '请输入密码').max(128),
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const AuthStatusResponseSchema = z.object({
  initialized: z.boolean(),
  authenticated: z.boolean(),
  csrfToken: z.string().optional(),
});

export type AuthStatusResponse = z.infer<typeof AuthStatusResponseSchema>;

export const AuthMeResponseSchema = z.object({
  authenticated: z.literal(true),
  sessionCreatedAt: z.number().int(),
  sessionExpiresAt: z.number().int(),
});

export type AuthMeResponse = z.infer<typeof AuthMeResponseSchema>;

export const LogoutResponseSchema = z.object({
  ok: z.literal(true),
});

export type LogoutResponse = z.infer<typeof LogoutResponseSchema>;
