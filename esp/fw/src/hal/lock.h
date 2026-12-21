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
};
class NoLock : public ILock {
 public:
  void lock() override {}
  void unlock() override {}
};
struct LockGuard {
  explicit LockGuard(ILock* l) : l_(l) { if (l_) l_->lock(); }
  ~LockGuard() { if (l_) l_->unlock(); }
  LockGuard(const LockGuard&) = delete; LockGuard& operator=(const LockGuard&) = delete;
 private:
  ILock* l_;
};
}  // namespace qcfw
