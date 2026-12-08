import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { AuthUser } from '@ace/shared-types';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest();
    const user = request.user as AuthUser;
    const userRoleStr = user?.role ? String(user.role).toUpperCase() : '';

    // Strict PROVIDER isolation: a healthcare centre / pharmacy account may ONLY
    // reach routes that explicitly include 'PROVIDER' in @Roles(...). Every other
    // RolesGuard-protected endpoint in the API refuses PROVIDER by default.
    if (userRoleStr === 'PROVIDER') {
      const allowedForProvider =
        Array.isArray(requiredRoles) &&
        requiredRoles.some((r) => String(r).toUpperCase() === 'PROVIDER');
      if (!allowedForProvider) {
        throw new ForbiddenException('Insufficient permissions for provider account');
      }
      return true;
    }

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    if (!user || !userRoleStr) {
      throw new ForbiddenException('Insufficient permissions');
    }

    const allowed = requiredRoles.some((r) => String(r).toUpperCase() === userRoleStr);

    if (!allowed) {
      throw new ForbiddenException('Insufficient permissions');
    }

    return true;
  }
}
