import { z } from 'zod';
import { ROLES } from '../auth/roles.js';

export const USER_EVENTS = {
  REGISTERED: 'user.registered',
  ROLE_CHANGED: 'user.role-changed',
  EMAIL_VERIFICATION_REQUESTED: 'user.email-verification-requested',
  PASSWORD_RESET_REQUESTED: 'user.password-reset-requested',
  PASSWORD_CHANGED: 'user.password-changed',
} as const;

/**
 * Enlace de un solo uso que solo debe llegar al buzón del usuario. Viaja en
 * el evento porque notifications arma el correo, pero nunca se guarda en la
 * bandeja de avisos ni se registra en los logs.
 */
export const accountLinkSchema = z.object({
  token: z.string().min(32).max(64),
  expiresAt: z.iso.datetime(),
});

export const userRegisteredSchema = z.object({
  userId: z.uuid(),
  email: z.email(),
  fullName: z.string(),
  /** El correo de bienvenida trae el enlace para confirmar el email. */
  verification: accountLinkSchema.optional(),
});

/** user.email-verification-requested y user.password-reset-requested. */
export const accountLinkRequestedSchema = z.object({
  userId: z.uuid(),
  email: z.email(),
  fullName: z.string(),
  link: accountLinkSchema,
});

export const PASSWORD_CHANGE_KINDS = ['RESET', 'CHANGE'] as const;

export const passwordChangedSchema = z.object({
  userId: z.uuid(),
  email: z.email(),
  fullName: z.string(),
  via: z.enum(PASSWORD_CHANGE_KINDS),
});

export const userRoleChangedSchema = z.object({
  userId: z.uuid(),
  previousRole: z.enum(ROLES),
  newRole: z.enum(ROLES),
  changedBy: z.uuid(),
});

export type UserRegisteredPayload = z.infer<typeof userRegisteredSchema>;
export type UserRoleChangedPayload = z.infer<typeof userRoleChangedSchema>;
export type AccountLink = z.infer<typeof accountLinkSchema>;
export type AccountLinkRequestedPayload = z.infer<
  typeof accountLinkRequestedSchema
>;
export type PasswordChangedPayload = z.infer<typeof passwordChangedSchema>;

export const USER_EVENTS_SCHEMA_VERSION = 1;
