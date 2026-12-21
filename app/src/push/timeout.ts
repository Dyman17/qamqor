// A call that may never answer (the FCM token on an emulator without Google services, or on a phone with a bad network) gets a time limit.
/** the result of `work`, or `onTimeout` after `ms`; the late result of `work` is dropped, and a rejection after the timeout is swallowed */
export function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => resolve(onTimeout), ms);
    work.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}
