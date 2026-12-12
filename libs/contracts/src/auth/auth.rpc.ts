import { z } from 'zod';
import { ROLES, type Role } from './roles.js';

/** Routing keys de bookstore.rpc atendidas por el servicio auth. */
export const AUTH_RPC = {
  REGISTER: 'auth.register',
  LOGIN: 'auth.login',
  REFRESH: 'auth.refresh',
  LOGOUT: 'auth.logout',
  GET_USER: 'auth.get-user',
  CHANGE_ROLE: 'auth.change-role',
} as const;

const email = z
  .email()
  .max(254)
  .transform((value) => value.trim().toLowerCase());

/** Mínimo 10 caracteres, con mayúscula, minúscula y número. Máximo 128 para no hashear textos enormes. */
export const passwordSchema = z
  .string()
  .min(10)
  .max(128)
  .regex(/[a-z]/, 'debe tener una minúscula')
  .regex(/[A-Z]/, 'debe tener una mayúscula')
  .regex(/[0-9]/, 'debe tener un número');

export const registerRequestSchema = z.object({
  email,
  password: passwordSchema,
  fullName: z.string().trim().min(2).max(120),
});

export const loginRequestSchema = z.object({
  email,
  password: z.string().min(1).max(128),
});

export const refreshRequestSchema = z.object({
  refreshToken: z.string().min(32).max(256),
});

export const getUserRequestSchema = z.object({ userId: z.uuid() });

export const changeRoleRequestSchema = z.object({
  /** Quien pide el cambio: auth verifica en su BD que sea ADMIN (defensa en profundidad). */
  actorId: z.uuid(),
  userId: z.uuid(),
  role: z.enum(ROLES),
});

export type RegisterRequest = z.infer<typeof registerRequestSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type RefreshRequest = z.infer<typeof refreshRequestSchema>;
export type GetUserRequest = z.infer<typeof getUserRequestSchema>;
export type ChangeRoleRequest = z.infer<typeof changeRoleRequestSchema>;

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  createdAt: string;
}

export interface TokenPair {
  accessToken: string;
  /** Segundos hasta que vence el access token. */
  expiresIn: number;
  refreshToken: string;
}

export interface AuthSession extends TokenPair {
  user: PublicUser;
}
