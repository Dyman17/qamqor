// HAL: mutual exclusion between the radio task and the network task (plan 4.4, threading model). Portable. On the host a no-op is used.
// Rules of the model: (1) everything the two tasks share (BaseRadio outcomes and caches, the sample queue, the heard table) is touched only
// with the lock held; (2) the lock is NEVER held across an HTTP request: the net task copies what it needs (a snapshot), releases, calls,
// takes the lock again and applies the answer; (3) nothing is removed by position across that gap: outcomes are removed by key, a queue head
// only if it is still the record that was sent; (4) no index or pointer into the shared structures survives the unlock.
#pragma once
namespace qcfw {
class ILock {
 public:
  virtual ~ILock() {}
  virtual void lock() = 0;
  virtual void unlock() = 0;
  // Bounded take (actuator paths): false = not taken. The default (host, no-op locks) always succeeds; the board mutex really times out and fails without a created mutex.
  virtual bool lockFor(uint32_t timeoutMs) { (void)timeoutMs; lock(); return true; }
};
class NoLock : public ILock {
 public:
  void lock() override {}
  void unlock() override {}
};
struct TimedLockGuard {   // bounded take; ok() tells whether the lock is held
  TimedLockGuard(ILock* l, uint32_t ms) : l_(l), ok_(l ? l->lockFor(ms) : true) {}
  ~TimedLockGuard() { if (l_ && ok_) l_->unlock(); }
  bool ok() const { return ok_; }
  TimedLockGuard(const TimedLockGuard&) = delete; TimedLockGuard& operator=(const TimedLockGuard&) = delete;
 private:
  ILock* l_; bool ok_;
};
struct LockGuard {
  explicit LockGuard(ILock* l) : l_(l) { if (l_) l_->lock(); }
  ~LockGuard() { if (l_) l_->unlock(); }
  LockGuard(const LockGuard&) = delete; LockGuard& operator=(const LockGuard&) = delete;
 private:
  ILock* l_;
};
}  // namespace qcfw
