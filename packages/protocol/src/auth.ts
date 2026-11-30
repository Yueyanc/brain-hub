import { z } from 'zod';

export const AuthStatusSchema = z.object({
  authRequired: z.boolean(),
  authenticated: z.boolean()
});
export type AuthStatus = z.infer<typeof AuthStatusSchema>;

export const LoginInputSchema = z.object({
  password: z.string().min(1, '请输入访问密码')
});
export type LoginInput = z.infer<typeof LoginInputSchema>;
