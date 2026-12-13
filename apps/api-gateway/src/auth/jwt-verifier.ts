import { AccessTokenVerifier } from '@bookstore/common';

/** El gateway usa el verificador compartido (libs/common). */
export const JWT_VERIFIER = Symbol('JwtVerifier');
export { AccessTokenVerifier as JwtVerifier };
