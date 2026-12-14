import { passthroughUnitOfWork } from '@bookstore/common';
import type { RpcResult } from '@bookstore/contracts';
import { AccountService } from '../account.service.js';
import { AuthService } from '../auth.service.js';
import { SessionService } from '../session.service.js';
import {
  FakeClock,
  FakeHasher,
  FakeTokens,
  InMemoryAccountTokens,
  InMemoryRefreshTokens,
  InMemoryUsers,
  RecordingEvents,
} from './fakes.js';

/** Los servicios de auth con todas sus dependencias en memoria. */
export function setupAuth() {
  const deps = {
    users: new InMemoryUsers(),
    refreshTokens: new InMemoryRefreshTokens(),
    accountTokens: new InMemoryAccountTokens(),
    hasher: new FakeHasher(),
    tokens: new FakeTokens(),
    events: new RecordingEvents(),
    clock: new FakeClock(),
  };
  const sessions = new SessionService(
    deps.refreshTokens,
    deps.tokens,
    deps.clock,
  );
  const account = new AccountService(
    deps.users,
    deps.accountTokens,
    deps.refreshTokens,
    deps.hasher,
    deps.tokens,
    deps.events,
    deps.clock,
    passthroughUnitOfWork,
    sessions,
  );
  const service = new AuthService(
    deps.users,
    deps.refreshTokens,
    deps.hasher,
    deps.tokens,
    deps.events,
    deps.clock,
    passthroughUnitOfWork,
    sessions,
    account,
  );
  return { service, account, sessions, ...deps };
}

export type AuthSetup = ReturnType<typeof setupAuth>;

export function unwrap<T>(result: RpcResult<T>): T {
  if (!result.ok)
    throw new Error(`Se esperaba ok y llegó ${result.error.code}`);
  return result.data;
}
