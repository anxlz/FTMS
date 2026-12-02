import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppConfigService } from '../config/app-config.service';
import { PrismaClient } from '../generated/prisma/client';

/**
 * Small per-instance pool: on Vercel every warm function instance holds its own
 * pool, and Supabase's transaction pooler multiplexes them onto Postgres.
 */
const POOL_MAX_CONNECTIONS = 1;

/**
 * The application's single Prisma client. Connections are opened lazily on the
 * first query, so a database outage never prevents the API from booting — it
 * surfaces as `database: down` on `/health/ready` instead.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: AppConfigService) {
    const runtimeUrl = config.get('DATABASE_URL');
    let pooledUrl = runtimeUrl;
    if (process.env.NODE_ENV === 'production') {
      const parsed = new URL(runtimeUrl);
      if (parsed.port !== '6543') {
        throw new Error(
          'DATABASE_URL must use the Supabase transaction pooler on port 6543 in production',
        );
      }
      parsed.searchParams.set('pgbouncer', 'true');
      parsed.searchParams.set('connection_limit', '1');
      pooledUrl = parsed.toString();
    }
    super({
      adapter: new PrismaPg({
        connectionString: pooledUrl,
        max: POOL_MAX_CONNECTIONS,
        connectionTimeoutMillis: 5_000,
      }),
    });
  }

  /** Round-trips a trivial query; throws if the database is unreachable. */
  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
