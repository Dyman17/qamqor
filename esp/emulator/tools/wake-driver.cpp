// Reads a script of WakeScheduler operations from stdin and prints one answer line per query, using the REAL esp/core/qc_wake.h.
// Built and run by esp/emulator/wake.test.mjs (g++ into a temp directory; nothing is written into esp/core).
//   R now firstDelay                     reset
//   F now valid lat lon acc fixMs clock speedKmh epochKnown epochId   onFix       -> "F <reason> <notify>"
//   D now                                due, waitMs -> "D <reason> <waitMs>"
//   S now reason                         onSendStart
//   P now hadPos lat lon acc known dist outside intervalSec protectSec jitterMs policyV2 clockBlocked prioSec   onReply -> "P <reason>"
//   X now waitSec jitterMs kind attemptGen   onFailure (kind 0 SERVER, 1 NO_ANSWER, 2 LINK_DOWN)
//   A now                                requestReassess -> "A <reason>"
//   W now                                onLinkUp
//   L                                    onLinkDown
//   E now                                expedite
//   B now                                body -> "B <hasPos> <lat> <lon> <acc> <speed> <fresh>"
//   Q                                    state       -> "Q <pending> <healthy> <refUsable> <credit> <protective> <dropped> <capable> <lostOut> <priority> <linkGen>"
#include <stdio.h>
#include "../../core/qc_wake.h"

int main() {
  qc::WakeScheduler s;
  char op;
  while (scanf(" %c", &op) == 1) {
    unsigned now = 0;
    if (op == 'R') {
      unsigned d; if (scanf("%u %u", &now, &d) != 2) return 2;
      s.reset(now, d);
    } else if (op == 'F') {
      int valid, clock; long long lat, lon; double acc, speed; unsigned fixMs, epoch; int epochKnown;
      if (scanf("%u %d %lld %lld %lf %u %d %lf %d %u", &now, &valid, &lat, &lon, &acc, &fixMs, &clock, &speed, &epochKnown, &epoch) != 10) return 2;
      qc::WakeFix f; f.valid = valid != 0; f.latE7 = (int32_t)lat; f.lonE7 = (int32_t)lon; f.accuracyM = (float)acc; f.speedKmh = (float)speed; f.fixMs = fixMs; f.epochKnown = epochKnown != 0; f.epochId = epoch;
      int fr = (int)s.onFix(f, now, clock != 0);
      printf("F %d %d\n", fr, s.takeNotify() ? 1 : 0);
    } else if (op == 'D') {
      if (scanf("%u", &now) != 1) return 2;
      int r = (int)s.due(now); unsigned w = s.waitMs(now);
      printf("D %d %u\n", r, w);
    } else if (op == 'S') {
      int why; if (scanf("%u %d", &now, &why) != 2) return 2;
      s.onSendStart(now, (qc::WakeReason)why);
    } else if (op == 'P') {
      int had, known, outside; long long lat, lon; double acc, dist; unsigned interval, protect, jit, prio; int pol, blocked;
      if (scanf("%u %d %lld %lld %lf %d %lf %d %u %u %u %d %d %u", &now, &had, &lat, &lon, &acc, &known, &dist, &outside, &interval, &protect, &jit, &pol, &blocked, &prio) != 14) return 2;
      qc::WakeReply r; r.hadPosition = had != 0; r.latE7 = (int32_t)lat; r.lonE7 = (int32_t)lon; r.accuracyM = (float)acc;
      r.distanceKnown = known != 0; r.distanceM = (float)dist; r.outside = outside != 0; r.protectSec = protect; r.protectJitterMs = jit; r.policyV2 = pol != 0; r.clockBlocked = blocked != 0; r.priorityPaceSec = prio;
      printf("P %d\n", (int)s.onReply(now, r, interval));
    } else if (op == 'X') {
      unsigned w, jit, gen; int kind; if (scanf("%u %u %u %d %u", &now, &w, &jit, &kind, &gen) != 5) return 2;
      s.onFailure(now, w, jit, (qc::FailKind)kind, gen);
    } else if (op == 'A') {
      if (scanf("%u", &now) != 1) return 2;
      printf("A %d\n", (int)s.requestReassess(now));
    } else if (op == 'W') {
      if (scanf("%u", &now) != 1) return 2;
      s.onLinkUp(now);
    } else if (op == 'L') {
      s.onLinkDown();
    } else if (op == 'E') {
      if (scanf("%u", &now) != 1) return 2;
      s.expedite(now);
    } else if (op == 'B') {
      if (scanf("%u", &now) != 1) return 2;
      qc::WakeBody b = s.body(now);
      printf("B %d %d %d %.3f %.3f %d\n", b.hasPosition ? 1 : 0, (int)b.latE7, (int)b.lonE7, (double)b.accuracyM, (double)b.speedKmh, b.fresh ? 1 : 0);
    } else if (op == 'Q') {
      printf("Q %d %d %d %u %d %u %d %d %d %u\n", (int)s.pending(), s.healthy() ? 1 : 0, s.referenceUsable() ? 1 : 0, s.creditMs(), s.protective() ? 1 : 0, s.droppedEvents(), s.capable() ? 1 : 0, s.lostOutstanding() ? 1 : 0, s.pendingPriority() ? 1 : 0, s.linkGen());
    } else return 3;
  }
  return 0;
}
