import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { createParamDecorator, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';

import type { Actor, DisplayIdentity, Permission } from '@checkoff/contracts';
import {
  actor,
  actorHeader,
  can,
  displayHeader,
  displayIdentity,
  DomainError,
} from '@checkoff/contracts';
import { required } from '@checkoff/infra';
import { internalHeader } from '@checkoff/service';

export type { Actor } from '@checkoff/contracts';

interface Request {
  actor?: Actor;
  display?: DisplayIdentity;
  headers: Partial<Record<string, string>>;
}

export const Public = () => SetMetadata('public', true);

/** La route exige l'une des permissions données (voir rolePermissions dans les contrats). */
export const Requires = (...permissions: Permission[]) => SetMetadata('permissions', permissions);

/** Route de l'afficheur client : ouverte au seul jeton d'un téléphone appairé. */
export const DisplayRoute = () => SetMetadata('display', true);

export const CurrentDisplay = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): DisplayIdentity => {
    const display = ctx.switchToHttp().getRequest<Request>().display;
    if (!display) throw new DomainError(401, 'auth_required', 'Authentification requise.');
    return display;
  },
);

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
 * empêche un appel direct de se faire passer pour un utilisateur. Une route @Requires(...) exige
 * ensuite que le rôle de l'acteur ait l'une des permissions demandées.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly secret = Buffer.from(required('INTERNAL_TOKEN', 32));

  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>('public', targets)) return true;
    const request = ctx.switchToHttp().getRequest<Request>();
    if (this.reflector.getAllAndOverride<boolean>('display', targets)) {
      request.display = this.displayFromGateway(request.headers);
      return true;
    }
    request.actor = this.fromGateway(request.headers);
    const allowed = this.reflector.getAllAndOverride<Permission[] | undefined>(
      'permissions',
      targets,
    );
    const { role } = request.actor;
    if (allowed && !allowed.some((permission) => can(role, permission)))
      throw new DomainError(403, 'permission_required', 'Ton rôle ne permet pas cette action.');
    return true;
  }

  private displayFromGateway(headers: Request['headers']): DisplayIdentity {
    const decoded = this.trusted(headers)
      ? displayIdentity.safeParse(decodeActor(headers[displayHeader]))
      : null;
    if (!decoded?.success)
      throw new DomainError(401, 'display_required', 'Jeton d’afficheur client requis.');
    return decoded.data;
  }

  private fromGateway(headers: Request['headers']): Actor {
    const decoded = this.trusted(headers)
      ? actor.safeParse(decodeActor(headers[actorHeader]))
      : null;
    if (!decoded?.success) throw new DomainError(401, 'auth_required', 'Authentification requise.');
    return decoded.data;
  }

  private trusted(headers: Request['headers']): boolean {
    const token = Buffer.from(headers[internalHeader] ?? '');
    return token.length === this.secret.length && timingSafeEqual(token, this.secret);
  }
}
