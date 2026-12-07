import type { OnModuleInit } from '@nestjs/common';
import { Body, Controller, Get, Injectable, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

import type { StoreProfile, StoreUpdate } from '@checkoff/contracts';
import { DomainError, storeLogoMaxBytes } from '@checkoff/contracts';
import type { Queryable, SellerSnapshot } from '@checkoff/infra';
import { Database } from '@checkoff/infra';

import { Admin } from './auth.js';
import { ErrorDto, StoreProfileDto, StoreUpdateDto } from './dtos.js';

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const jpegSignature = Buffer.from('ffd8ff', 'hex');

function invalidLogo(): DomainError {
  return new DomainError(
    400,
    'invalid_logo',
    'Choisis une image PNG ou JPEG valide de 256 Kio maximum.',
  );
}

async function prepareLogo(data: string): Promise<Buffer> {
  const image = Buffer.from(data, 'base64');
  const png = image.subarray(0, pngSignature.length).equals(pngSignature);
  const jpeg = image.subarray(0, jpegSignature.length).equals(jpegSignature);
  if (image.length > storeLogoMaxBytes || (!png && !jpeg)) throw invalidLogo();

  return sharp(image, { limitInputPixels: 16_000_000 })
    .rotate()
    .resize({ fit: 'inside', height: 160, width: 384, withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .greyscale()
    .png({ palette: true })
    .toBuffer()
    .catch(() => {
      throw invalidLogo();
    });
}

@Injectable()
export class StoreService implements OnModuleInit {
  constructor(private readonly db: Database) {}

  async onModuleInit(): Promise<void> {
    const schema = await readFile(
      new URL('../../../infra/db/003-store-settings.sql', import.meta.url),
      'utf8',
    );

    await this.db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(520423)');
      await tx.query(schema);
      await tx.query(
        `INSERT INTO store_settings (name,address,tax_id) VALUES ($1,$2,$3)
         ON CONFLICT (singleton) DO NOTHING`,
        [
          process.env.STORE_NAME?.trim().slice(0, 120) || 'Checkoff',
          process.env.STORE_ADDRESS?.trim().slice(0, 320) ?? '',
          process.env.STORE_TAX_ID?.trim().slice(0, 80) ?? '',
        ],
      );
    });
  }

  async profile(db: Queryable = this.db.pool): Promise<StoreProfile> {
    const {
      rows: [row],
    } = await db.query<Omit<StoreProfile, 'logo'> & { png: Buffer | null }>(
      `SELECT s.name, s.address, s.tax_id AS "taxId", l.png
       FROM store_settings s LEFT JOIN store_logos l ON l.id=s.logo_id WHERE s.singleton`,
    );
    if (!row) throw new Error('Store settings are missing.');

    const { png, ...identity } = row;
    return { ...identity, logo: png?.toString('base64') ?? null };
  }

  async snapshot(db: Queryable): Promise<SellerSnapshot> {
    const {
      rows: [seller],
    } = await db.query<SellerSnapshot>(
      'SELECT name, address, tax_id AS "taxId", logo_id AS "logoId" FROM store_settings WHERE singleton',
    );
    if (!seller) throw new Error('Store settings are missing.');

    return seller;
  }

  async update(input: StoreUpdate): Promise<StoreProfile> {
    const png = input.logo ? await prepareLogo(input.logo) : null;
    const logoId = png ? createHash('sha256').update(png).digest('hex') : null;

    return this.db.transaction(async (tx) => {
      if (png) {
        await tx.query(
          'INSERT INTO store_logos (id,png) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING',
          [logoId, png],
        );
      }

      await tx.query(
        `UPDATE store_settings SET name=$1, address=$2, tax_id=$3,
           logo_id=CASE WHEN $4 THEN $5 ELSE logo_id END WHERE singleton`,
        [input.name, input.address, input.taxId, input.logo !== undefined, logoId],
      );

      return this.profile(tx);
    });
  }
}

@Admin()
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ErrorDto })
@ApiTags('Magasin')
@Controller('api/store')
export class StoreController {
  constructor(private readonly store: StoreService) {}

  @ApiOkResponse({ type: StoreProfileDto })
  @Get()
  profile() {
    return this.store.profile();
  }

  @ApiOkResponse({ type: StoreProfileDto })
  @Put()
  update(@Body() input: StoreUpdateDto) {
    return this.store.update(input);
  }
}
