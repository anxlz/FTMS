import { Injectable } from '@nestjs/common';
import { type WebAuthnPurpose } from '../../generated/prisma/client';
import { AppConfigService } from '../../config/app-config.service';
import { Clock } from '../../common/clock';
import { type Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

type Db = Prisma.TransactionClient | PrismaService;

/** A challenge is valid this long, and only once. */
export const CHALLENGE_SECONDS = 5 * 60;

/**
 * The relying party (§4.5). Ceremonies run on the web app's pages, so its
 * origin is the expected origin and its host the relying-party id.
 */
@Injectable()
export class WebAuthnSettings {
  readonly origin: string;
  readonly rpId: string;
  readonly rpName = 'FTMS — Field Training, Faculty of Agriculture, Ain Shams University';

  constructor(config: AppConfigService) {
    const webUrl = new URL(config.get('WEB_APP_URL') ?? 'http://localhost:3000');
    this.origin = new URL(config.get('WEBAUTHN_ORIGIN') ?? webUrl.origin).origin;
    if (process.env.NODE_ENV === 'production' && new URL(this.origin).protocol !== 'https:') {
      throw new Error('WEBAUTHN_ORIGIN must be an HTTPS origin in production');
    }
    this.rpId = config.get('WEBAUTHN_RP_ID') ?? webUrl.hostname;
    const originHostname = new URL(this.origin).hostname;
    if (
      originHostname !== this.rpId &&
      !originHostname.endsWith(`.${this.rpId}`) &&
      process.env.NODE_ENV === 'production'
    ) {
      throw new Error('WEBAUTHN_RP_ID must match the WebAuthn origin or be its parent domain');
    }
  }
}

/** 16 bytes of a UUID: the WebAuthn user handle (no personal data). */
export const uuidBytes = (id: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Buffer.from(id.replace(/-/g, ''), 'hex'));

export const uuidFromHandle = (handle: string): string | null => {
  const hex = Buffer.from(handle, 'base64url').toString('hex');
  return /^[0-9a-f]{32}$/.test(hex)
    ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    : null;
};

/**
 * Single-use challenges, stored server-side (WebAuthn passkeys and Android device
 * keys). A registration challenge is bound to the account and a device sign-in
 * challenge to the credential, so a signature made for one purpose, account or
 * device cannot be replayed for another.
 */
@Injectable()
export class WebAuthnChallenges {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  async create(
    purpose: WebAuthnPurpose,
    challenge: string,
    binding: { userId?: string; visitId?: string; credentialId?: string } = {},
    db: Db = this.prisma,
  ): Promise<string> {
    const now = this.clock.now();
    // Housekeeping: challenges are worthless once expired.
    await db.webAuthnChallenge.deleteMany({
      where: { expiresAt: { lt: new Date(now.getTime() - 24 * 3600_000) } },
    });
    const row = await db.webAuthnChallenge.create({
      data: {
        purpose,
        challenge,
        userId: binding.userId ?? null,
        visitId: binding.visitId ?? null,
        credentialId: binding.credentialId ?? null,
        createdAt: now,
        expiresAt: new Date(now.getTime() + CHALLENGE_SECONDS * 1000),
      },
    });
    return row.id;
  }

  /** Marks the challenge used and returns it; null when unknown, used, expired or bound elsewhere. */
  async consume(
    id: string,
    purpose: WebAuthnPurpose,
    binding: { userId?: string | null; visitId?: string | null; credentialId?: string | null } = {},
    db: Db = this.prisma,
  ): Promise<string | null> {
    const now = this.clock.now();
    const rows = await db.webAuthnChallenge.updateManyAndReturn({
      where: {
        id,
        purpose,
        consumedAt: null,
        expiresAt: { gt: now },
        ...(binding.userId !== undefined ? { userId: binding.userId } : {}),
        ...(binding.visitId !== undefined ? { visitId: binding.visitId } : {}),
        ...(binding.credentialId !== undefined ? { credentialId: binding.credentialId } : {}),
      },
      data: { consumedAt: now },
    });
    return rows[0]?.challenge ?? null;
  }
}
