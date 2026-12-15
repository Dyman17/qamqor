import { Injectable, Optional } from '@nestjs/common';
import { PushDispatcher } from './push-dispatcher.service';
import { PushSender } from './push-sender';

/** What the alert code needs from push: is it on, and "new work is committed, wake the dispatcher" (never awaited, never throws). */
@Injectable()
export class PushGate {
  constructor(private readonly sender: PushSender, @Optional() private readonly dispatcher?: PushDispatcher) {}

  get enabled(): boolean {
    return this.sender.available === true;
  }

  wake(): void {
    try {
      this.dispatcher?.kick();
    } catch {
      /* push must never break the alert path */
    }
  }
}
