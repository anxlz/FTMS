import { Global, Logger, Module } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';
import { ExportThrottle } from './export-throttle';
import { MemoryRateLimiter, RateLimiter, UpstashRateLimiter } from './rate-limiter';

@Global()
@Module({
  providers: [
    {
      provide: RateLimiter,
      inject: [RedisService],
      useFactory: (redis: RedisService): RateLimiter => {
        if (redis.isConfigured) return new UpstashRateLimiter(redis.redis);
        if (process.env.NODE_ENV === 'production') {
          throw new Error(
            'UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required in production',
          );
        }
        new Logger('RateLimiter').warn(
          'Upstash Redis is not configured: using an in-memory rate limiter (development only).',
        );
        return new MemoryRateLimiter();
      },
    },
    ExportThrottle,
  ],
  exports: [RateLimiter, ExportThrottle],
})
export class RateLimitModule {}
