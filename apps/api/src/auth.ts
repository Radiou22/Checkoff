import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { createParamDecorator, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { Actor } from '@checkoff/contracts';
import { DomainError } from '@checkoff/contracts';

import { UsersClient } from './clients.js';

export type { Actor } from '@checkoff/contracts';

interface Request {
  actor?: Actor;
  headers: { authorization?: string };
}

export const Public = () => SetMetadata('public', true);

export const Admin = () => SetMetadata('admin', true);

export const CurrentActor = createParamDecorator((_data: unknown, ctx: ExecutionContext): Actor => {
  const actor = ctx.switchToHttp().getRequest<Request>().actor;
  if (!actor) throw new DomainError(401, 'auth_required', 'Authentification requise.');
  return actor;
});

/**
 * Garde de l'API publique : le jeton Bearer est vérifié par le service users, qui contrôle la
 * signature et que la session est encore ouverte. Les routes @Admin() exigent le rôle admin.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly users: UsersClient,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>('public', targets)) return true;
    const request = ctx.switchToHttp().getRequest<Request>();
    const token = /^Bearer ([\w.-]+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (!token) throw new DomainError(401, 'auth_required', 'Authentification requise.');
    request.actor = await this.users.verify(token);
    if (
      this.reflector.getAllAndOverride<boolean>('admin', targets) &&
      request.actor.role !== 'admin'
    ) {
      throw new DomainError(403, 'admin_required', 'Droits administrateur requis.');
    }
    return true;
  }
}
