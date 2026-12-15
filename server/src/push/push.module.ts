import { Logger, Module } from '@nestjs/common';
import { RateLimitGuard, RateLimiterService } from '../common/rate-limit';
import { FarmAccessGuard } from '../farms/farm-access.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { FcmPushSender } from './fcm-sender';
import { fcmCredentialsFromEnv, fcmPartialConfig } from './push-config';
import { PushController } from './push.controller';
import { PushDispatcher } from './push-dispatcher.service';
import { PushGate } from './push-gate';
import { DisabledPushSender, PushSender } from './push-sender';
import { PushService } from './push.service';

/** FCM credentials come from the environment only; without all three the sender is the disabled one and push is cleanly OFF. */
export const pushSenderFactory = (env: Record<string, string | undefined> = process.env): PushSender => {
  const partial = fcmPartialConfig(env);
  if (partial) new Logger('Push').warn(`push is OFF: ${partial.join(', ')} not set`);
  const creds = fcmCredentialsFromEnv(env);
  return creds ? new FcmPushSender(creds) : new DisabledPushSender();
};

@Module({
  controllers: [PushController],
  providers: [
    { provide: PushSender, useFactory: () => pushSenderFactory() },
    PushService,
    PushDispatcher,
    PushGate,
    RateLimiterService,
    RateLimitGuard,
    FarmAccessGuard,
    JwtAuthGuard,
  ],
  exports: [PushGate, PushService],
})
export class PushModule {}
