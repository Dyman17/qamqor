import { Global, Module } from '@nestjs/common';
import { MAILER, createMailer } from './mailer';

@Global()
@Module({
  providers: [{ provide: MAILER, useFactory: () => createMailer() }],
  exports: [MAILER],
})
export class MailModule {}
