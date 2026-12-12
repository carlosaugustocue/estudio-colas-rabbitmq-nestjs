import { z } from 'zod';
import { ROLES } from '../auth/roles.js';

export const USER_EVENTS = {
  REGISTERED: 'user.registered',
  ROLE_CHANGED: 'user.role-changed',
} as const;

export const userRegisteredSchema = z.object({
  userId: z.uuid(),
  email: z.email(),
  fullName: z.string(),
});

export const userRoleChangedSchema = z.object({
  userId: z.uuid(),
  previousRole: z.enum(ROLES),
  newRole: z.enum(ROLES),
  changedBy: z.uuid(),
});

export type UserRegisteredPayload = z.infer<typeof userRegisteredSchema>;
export type UserRoleChangedPayload = z.infer<typeof userRoleChangedSchema>;

export const USER_EVENTS_SCHEMA_VERSION = 1;
