import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { createParamDecorator, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';

import type { Actor } from '@checkoff/contracts';
import { actor, actorHeader, DomainError } from '@checkoff/contracts';
import { required } from '@checkoff/infra';
import { internalHeader } from '@checkoff/service';

export type { Actor } from '@checkoff/contracts';

interface Request {
  actor?: Actor;
  headers: Partial<Record<string, string>>;
}

export const Public = () => SetMetadata('public', true);

export const Admin = () => SetMetadata('admin', true);

export const CurrentActor = createParamDecorator((_data: unknown, ctx: ExecutionContext): Actor => {
  const actor = ctx.switchToHttp().getRequest<Request>().actor;
  if (!actor) throw new DomainError(401, 'auth_required', 'Authentification requise.');
  return actor;
});

function decodeActor(encoded: string | undefined): unknown {
  if (!encoded) return null;
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Garde de l'API publique. L'authentification est faite par la passerelle : Caddy fait vérifier
 * le jeton Bearer par le service users (forward_auth), puis transmet l'acteur dans l'en-tête
 * x-checkoff-actor avec le secret interne. L'API n'accepte cet en-tête qu'avec ce secret, ce qui
 * empêche un appel direct de se faire passer pour un utilisateur. Les routes @Admin() exigent
 * ensuite le rôle admin.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly secret = Buffer.from(required('INTERNAL_TOKEN', 32));

  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>('public', targets)) return true;
    const request = ctx.switchToHttp().getRequest<Request>();
    request.actor = this.fromGateway(request.headers);
    if (
      this.reflector.getAllAndOverride<boolean>('admin', targets) &&
      request.actor.role !== 'admin'
    ) {
      throw new DomainError(403, 'admin_required', 'Droits administrateur requis.');
    }
    return true;
  }

  private fromGateway(headers: Request['headers']): Actor {
    const token = Buffer.from(headers[internalHeader] ?? '');
    const trusted = token.length === this.secret.length && timingSafeEqual(token, this.secret);
    const decoded = trusted ? actor.safeParse(decodeActor(headers[actorHeader])) : null;
    if (!decoded?.success) throw new DomainError(401, 'auth_required', 'Authentification requise.');
    return decoded.data;
  }
}
