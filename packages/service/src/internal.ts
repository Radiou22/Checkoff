import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import type { z } from 'zod';

import { DomainError, errorEnvelope } from '@checkoff/contracts';
import { required } from '@checkoff/infra';

/** En-tête porteur du secret partagé entre l'API et ses microservices. */
export const internalHeader = 'x-checkoff-internal';

/** Route accessible sans jeton interne : /health, utilisé par Docker et Caddy. */
export const Open = () => SetMetadata('open', true);

interface InternalRequest {
  headers: Record<string, string | string[] | undefined>;
}

/**
 * Garde globale des microservices : seules l'API et les autres services, qui connaissent
 * INTERNAL_TOKEN, peuvent les appeler. Les microservices ne sont pas exposés par la passerelle.
 */
@Injectable()
export class InternalGuard implements CanActivate {
  private readonly secret = Buffer.from(required('INTERNAL_TOKEN', 32));

  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>('open', [ctx.getHandler(), ctx.getClass()]))
      return true;
    const header = ctx.switchToHttp().getRequest<InternalRequest>().headers[internalHeader];
    const received = Buffer.from(typeof header === 'string' ? header : '');
    if (received.length !== this.secret.length || !timingSafeEqual(received, this.secret))
      throw new DomainError(401, 'internal_auth_required', 'Appel interne non autorisé.');
    return true;
  }
}

interface CallOptions {
  body?: unknown;
  headers?: Record<string, string>;
  method?: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT';
}

/**
 * Client HTTP d'un microservice. Une erreur métier ({ error: { code, message } }) est relancée
 * telle quelle ; une coupure, un délai dépassé ou une réponse illisible devient une 503.
 */
export class ServiceClient {
  private readonly token = required('INTERNAL_TOKEN', 32);

  constructor(
    private readonly label: string,
    private readonly baseUrl: string,
  ) {}

  static fromEnv(label: string, key: string): ServiceClient {
    return new ServiceClient(label, required(key));
  }

  async call<S extends z.ZodType>(
    schema: S,
    path: string,
    options: CallOptions = {},
  ): Promise<z.output<S>> {
    const response = await this.send(path, options);
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw this.unavailable();
    return parsed.data;
  }

  async send(path: string, { body, headers = {}, method = 'GET' }: CallOptions = {}) {
    const request = new Headers({ ...headers, [internalHeader]: this.token });
    if (body !== undefined) request.set('content-type', 'application/json');
    const response = await fetch(new URL(path, this.baseUrl), {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: request,
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    if (!response) throw this.unavailable();
    if (response.ok) return response;

    const envelope = errorEnvelope.safeParse(await response.json().catch(() => null));
    if (!envelope.success) throw this.unavailable();
    throw new DomainError(response.status, envelope.data.error.code, envelope.data.error.message);
  }

  private unavailable(): DomainError {
    return new DomainError(
      503,
      'service_unavailable',
      `Le service ${this.label} est momentanément indisponible.`,
    );
  }
}
