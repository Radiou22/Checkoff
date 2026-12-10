import type { OnModuleInit } from '@nestjs/common';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { createZodDto } from 'nestjs-zod';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';

import type { Actor, User } from '@checkoff/contracts';
import {
  actorHeader,
  actor as actorSchema,
  DomainError,
  loginRequest,
  queryCursor,
  userInput,
  username as usernameSchema,
  user as userSchema,
  userState,
  uuid,
} from '@checkoff/contracts';
import { Database, required, revokedSessionsChannel, userColumns } from '@checkoff/infra';
import { healthController, InternalGuard, Migrations, SharedRedis } from '@checkoff/service';

const derive = promisify<string, Buffer, number, Buffer>(scrypt);
const sessionHours = 8;
/**
 * Durée de vie d'une session en cache Redis, et du marqueur de révocation qui la remplace : passé
 * ce délai, la vérification relit PostgreSQL, qui reste la référence.
 */
const sessionCacheSeconds = 60;
const revoked = 'revoked';
const sessionKey = (id: string) => `checkoff:session:${id}`;
type Account = User & { active: boolean; hash: Buffer; salt: Buffer };
interface Identity {
  jti: string;
  sub: string;
}

function invalidSession(): DomainError {
  return new DomainError(401, 'invalid_session', 'Session invalide ou expirée.');
}

class LoginDto extends createZodDto(loginRequest) {}
class SessionParam extends createZodDto(z.object({ id: uuid })) {}
class UserCursor extends createZodDto(queryCursor(usernameSchema)) {}
class UserInputDto extends createZodDto(userInput) {}
class UserParam extends createZodDto(z.object({ id: uuid })) {}
class UserStateDto extends createZodDto(userState) {}

/**
 * Comptes, mots de passe (scrypt), sessions et jetons JWT. Seul ce service lit les tables
 * accounts et sessions ; l'API lui délègue la connexion et la vérification de chaque jeton.
 */
@Injectable()
export class UsersService implements OnModuleInit {
  constructor(
    private readonly db: Database,
    private readonly jwt: JwtService,
    private readonly redis: SharedRedis,
  ) {}

  async create(input: { password: string; role: User['role']; username: string }): Promise<User> {
    const salt = randomBytes(16);
    const hash = await derive(input.password, salt, 64);
    const {
      rows: [user],
    } = await this.db.pool.query<User>(
      `INSERT INTO accounts (username, role, salt, password_hash) VALUES ($1,$2,$3,$4)
       ON CONFLICT (username) DO NOTHING RETURNING ${userColumns}`,
      [input.username, input.role, salt, hash],
    );
    if (!user) throw new DomainError(409, 'user_exists', 'Ce nom d’utilisateur est déjà utilisé.');
    return user;
  }

  async end(sessionId: string): Promise<void> {
    await this.db.pool.query('DELETE FROM sessions WHERE id=$1', [sessionId]);
    await this.revoke([sessionId]);
  }

  async list(after = '') {
    const { rows } = await this.db.pool.query<User>(
      `SELECT ${userColumns} FROM accounts WHERE username > $1 ORDER BY username LIMIT 101`,
      [after],
    );
    return {
      items: rows.slice(0, 100),
      nextAfter: rows[100] ? (rows[99]?.username ?? null) : null,
    };
  }

  async login({ ip, password, username }: { ip: string; password: string; username: string }) {
    // Quota partagé par toutes les instances : 15 tentatives par minute et par adresse IP.
    const fingerprint = createHash('sha256').update(ip).digest('hex').slice(0, 32);
    const key = `checkoff:login:${Math.floor(Date.now() / 60_000)}:${fingerprint}`;
    const count = await this.redis.client.eval(
      "local n = redis.call('INCR', KEYS[1]); if n == 1 then redis.call('EXPIRE', KEYS[1], 65) end; return n",
      1,
      key,
    );
    if (typeof count !== 'number' || count > 15) {
      throw new DomainError(
        429,
        'login_rate_limited',
        'Trop de tentatives. Réessayez dans une minute.',
      );
    }

    const {
      rows: [account],
    } = await this.db.pool.query<Account>(
      `SELECT ${userColumns}, salt, password_hash AS hash FROM accounts WHERE username = $1`,
      [username],
    );
    const hash = await derive(password, account?.salt ?? Buffer.alloc(16), 64);
    if (!account?.active || !timingSafeEqual(hash, account.hash)) {
      throw new DomainError(401, 'invalid_credentials', 'Identifiants incorrects.');
    }
    const expires = new Date(Date.now() + sessionHours * 3_600_000);
    const session = await this.db.transaction(async (tx) => {
      const { rowCount } = await tx.query(
        'SELECT id FROM accounts WHERE id=$1 AND active FOR SHARE',
        [account.id],
      );
      if (!rowCount) throw new DomainError(401, 'invalid_credentials', 'Identifiants incorrects.');
      await tx.query('DELETE FROM sessions WHERE account_id=$1 AND expires_at <= now()', [
        account.id,
      ]);
      const {
        rows: [created],
      } = await tx.query<Identity>(
        'INSERT INTO sessions (account_id, expires_at) VALUES ($1,$2) RETURNING id AS jti, account_id AS sub',
        [account.id, expires],
      );
      if (!created) throw new Error('Session was not created.');
      return created;
    });
    const token = await this.jwt.signAsync(session, { expiresIn: `${sessionHours}h` });
    return { expiresAt: expires.toISOString(), token, user: userSchema.parse(account) };
  }

  async onModuleInit(): Promise<void> {
    const { rowCount } = await this.db.pool.query(
      "SELECT id FROM accounts WHERE role = 'admin' LIMIT 1",
    );
    if (rowCount) return;
    const username = usernameSchema.parse(required('ADMIN_USERNAME'));
    const password = required('ADMIN_PASSWORD', 12);
    if (password.length > 128) throw new Error('ADMIN_PASSWORD dépasse 128 caractères.');
    const salt = randomBytes(16);
    const hash = await derive(password, salt, 64);
    await this.db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(520421)');
      await tx.query(
        `INSERT INTO accounts (username, role, salt, password_hash)
         SELECT $1, 'admin', $2, $3 WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE role = 'admin')`,
        [username, salt, hash],
      );
    });
  }

  async setActive(id: string, active: boolean): Promise<User> {
    let ended: string[] = [];
    const result = await this.db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(520421)');
      const {
        rows: [account],
      } = await tx.query<User>(`SELECT ${userColumns} FROM accounts WHERE id=$1 FOR UPDATE`, [id]);
      if (!account) throw new DomainError(404, 'user_not_found', 'Compte inconnu.');
      if (!active && account.active && account.role === 'admin') {
        const other = await tx.query(
          "SELECT 1 FROM accounts WHERE id <> $1 AND active AND role='admin' LIMIT 1",
          [id],
        );
        if (!other.rowCount)
          throw new DomainError(409, 'last_admin', 'Au moins un administrateur doit rester actif.');
      }
      await tx.query('UPDATE accounts SET active=$2 WHERE id=$1', [id, active]);
      if (!active) {
        const { rows } = await tx.query<{ id: string }>(
          'DELETE FROM sessions WHERE account_id=$1 RETURNING id',
          [id],
        );
        ended = rows.map((row) => row.id);
      }
      return { ...account, active };
    });
    await this.revoke(ended);
    return result;
  }

  /**
   * Signature du jeton, puis session encore ouverte. La passerelle vérifie chaque requête : la
   * session est gardée une minute dans Redis pour ne pas interroger PostgreSQL à chaque fois. Une
   * déconnexion ou une désactivation remplace l'entrée par un marqueur de révocation, que le cache
   * ne peut pas écraser (SET NX) : le jeton est refusé dès la requête suivante. Si Redis est
   * indisponible, la vérification lit PostgreSQL.
   */
  async verify(token: string): Promise<Actor> {
    let identity: Identity;
    try {
      identity = await this.jwt.verifyAsync<Identity>(token);
    } catch {
      throw invalidSession();
    }
    const key = sessionKey(identity.jti);
    const cached = await this.redis.client.get(key).catch((): null => null);
    if (cached === revoked) throw invalidSession();
    const hit = cached ? actorSchema.safeParse(JSON.parse(cached)) : null;
    if (hit?.success && hit.data.id === identity.sub) return hit.data;

    const {
      rows: [account],
    } = await this.db.pool.query<User>(
      `SELECT a.id, a.username, a.role, a.active FROM sessions s JOIN accounts a ON a.id=s.account_id
       WHERE s.id=$1 AND a.id=$2 AND a.active AND s.expires_at > now()`,
      [identity.jti, identity.sub],
    );
    if (!account) throw invalidSession();
    const actor = { ...account, sessionId: identity.jti };
    await this.redis.client
      .set(key, JSON.stringify(actor), 'EX', sessionCacheSeconds, 'NX')
      .catch(() => null);
    return actor;
  }

  /**
   * Marqueurs de révocation : écrasent la session en cache, pour la durée du cache, puis annoncent
   * la fin des sessions aux flux temps réel.
   */
  private async revoke(sessionIds: string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    const pipeline = this.redis.client.pipeline();
    for (const id of sessionIds) pipeline.set(sessionKey(id), revoked, 'EX', sessionCacheSeconds);
    // Les réplicas de l'API ferment aussitôt les flux temps réel ouverts par ces sessions.
    pipeline.publish(revokedSessionsChannel, JSON.stringify(sessionIds));
    await pipeline.exec().catch(() => null);
  }
}

@Controller('internal')
class UsersController {
  constructor(private readonly users: UsersService) {}

  @Post('users')
  create(@Body() input: UserInputDto) {
    return this.users.create(input);
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  end(@Param() { id }: SessionParam) {
    return this.users.end(id);
  }

  /**
   * Vérification déléguée par la passerelle (forward_auth de Caddy) : 200 avec l'acteur dans
   * l'en-tête x-checkoff-actor, que Caddy recopie vers l'API ; sinon 401, renvoyée au client.
   */
  @Get('forward-auth')
  async forwardAuth(
    @Headers('authorization') authorization: string | undefined,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ) {
    const token = /^Bearer ([\w.-]+)$/i.exec(authorization ?? '')?.[1];
    if (!token) throw new DomainError(401, 'auth_required', 'Authentification requise.');
    const actor = await this.users.verify(token);
    response.setHeader(actorHeader, Buffer.from(JSON.stringify(actor)).toString('base64url'));
    return actor;
  }

  @Get('users')
  list(@Query() { after }: UserCursor) {
    return this.users.list(after);
  }

  @Post('sessions')
  login(@Body() input: LoginDto) {
    return this.users.login(input);
  }

  @Patch('users/:id')
  setActive(@Param() { id }: UserParam, @Body() { active }: UserStateDto) {
    return this.users.setActive(id, active);
  }
}

@Module({
  controllers: [healthController('users'), UsersController],
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: required('JWT_SECRET', 32),
        signOptions: { algorithm: 'HS256', audience: 'checkoff-front', issuer: 'checkoff-api' },
        verifyOptions: {
          algorithms: ['HS256'],
          audience: 'checkoff-front',
          issuer: 'checkoff-api',
        },
      }),
    }),
  ],
  providers: [
    Database,
    Migrations,
    SharedRedis,
    UsersService,
    { provide: APP_GUARD, useClass: InternalGuard },
  ],
})
export class UsersModule {}
