export const ROLES = ['CUSTOMER', 'ADMIN', 'WAREHOUSE'] as const;

export type Role = (typeof ROLES)[number];

/** Claims del access token (JWT RS256). Los firma auth; los verifica el gateway. */
export interface AccessTokenClaims {
  sub: string;
  email: string;
  role: Role;
}

export const JWT_ISSUER = 'bookstore-auth';
export const JWT_AUDIENCE = 'bookstore';
