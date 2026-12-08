import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../src/common/guards/roles.guard';

function makeContext(role: string) {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ user: { role } }),
    }),
  } as any;
}

describe('Strict Role-Based Access Separation (RolesGuard)', () => {
  it('blocks PROVIDER from any route that does not explicitly list PROVIDER in @Roles', () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(undefined),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);

    expect(() => guard.canActivate(makeContext('PROVIDER'))).toThrow(ForbiddenException);
    expect(guard.canActivate(makeContext('ADMIN'))).toBe(true);
    expect(guard.canActivate(makeContext('AGENT'))).toBe(true);
  });

  it('allows PROVIDER only when PROVIDER is explicitly listed in @Roles', () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(['OWNER', 'ADMIN', 'PROVIDER']),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);

    expect(guard.canActivate(makeContext('PROVIDER'))).toBe(true);
    expect(guard.canActivate(makeContext('ADMIN'))).toBe(true);
    expect(() => guard.canActivate(makeContext('AGENT'))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(makeContext('VIEWER'))).toThrow(ForbiddenException);
  });

  it('blocks PROVIDER from routes restricted to OWNER/ADMIN/AGENT/VIEWER', () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(['OWNER', 'ADMIN', 'AGENT', 'VIEWER']),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);

    expect(() => guard.canActivate(makeContext('PROVIDER'))).toThrow(ForbiddenException);
    expect(guard.canActivate(makeContext('VIEWER'))).toBe(true);
  });
});
