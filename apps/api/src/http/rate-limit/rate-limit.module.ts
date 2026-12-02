import { Global, Module } from '@nestjs/common';

import { RateLimiter } from './rate-limiter.js';

/** One limiter for the app; its in-memory fallback must be shared, so it is a singleton. */
@Global()
@Module({ providers: [RateLimiter], exports: [RateLimiter] })
export class RateLimitModule {}
