import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpCore } from './http.ts';

// a fetch whose answers the test releases by hand
function deferredFetch() {
  const pending: { resolve: (r: Response) => void; auth: string | undefined }[] = [];
  const fetchFn = (_url: string, init: RequestInit) =>
    new Promise<Response>((resolve) => pending.push({ resolve, auth: (init.headers as Record<string, string>).Authorization }));
  return { fetchFn, pending };
}
const status = (n: number, body: unknown = {}) => new Response(JSON.stringify(body), { status: n });

test('a late 401 to a request of user 1 does not sign user 2 out', async () => {
  const { fetchFn, pending } = deferredFetch();
  const http = new HttpCore('http://x', fetchFn);
  let signedOut = 0;
  http.setUnauthorizedHandler(() => signedOut++);
  http.setAuthToken('token-1');
  const late = http.requestFull('/animals').catch((e) => e);
  http.setAuthToken(null); // logout
  http.setAuthToken('token-2'); // user 2 logs in
  pending[0].resolve(status(401, { code: 'UNAUTHENTICATED' }));
  const err = await late;
  assert.equal(err.status, 401);
  assert.equal(signedOut, 0);
});

test('a 401 to a request of the current user signs out', async () => {
  const { fetchFn, pending } = deferredFetch();
  const http = new HttpCore('http://x', fetchFn);
  let signedOut = 0;
  http.setUnauthorizedHandler(() => signedOut++);
  http.setAuthToken('token-1');
  const p = http.requestFull('/animals').catch((e) => e);
  pending[0].resolve(status(401));
  await p;
  assert.equal(signedOut, 1);
});

test('a 401 without a token (wrong password at login) never signs out', async () => {
  const { fetchFn, pending } = deferredFetch();
  const http = new HttpCore('http://x', fetchFn);
  let signedOut = 0;
  http.setUnauthorizedHandler(() => signedOut++);
  const p = http.requestFull('/auth/login').catch((e) => e);
  pending[0].resolve(status(401));
  await p;
  assert.equal(signedOut, 0);
});

test('the request is sent with the token of its time, and the generation moves on every token change', async () => {
  const { fetchFn, pending } = deferredFetch();
  const http = new HttpCore('http://x', fetchFn);
  http.setAuthToken('token-1');
  const g1 = http.authGeneration();
  void http.requestFull('/a');
  http.setAuthToken('token-2');
  assert.notEqual(http.authGeneration(), g1);
  assert.equal(pending[0].auth, 'Bearer token-1');
});

test('403 FORBIDDEN_FARM of the current user calls the farm-revoked handler; FORBIDDEN_ROLE, an unknown 403 code and a non-JSON 403 do not', async () => {
  for (const [body, expected] of [[{ code: 'FORBIDDEN_FARM' }, 1], [{ code: 'FORBIDDEN_ROLE' }, 0], [{ code: 'SOMETHING_NEW' }, 0], [{}, 0], ['not json', 0]] as const) {
    const { fetchFn, pending } = deferredFetch();
    const http = new HttpCore('http://x', fetchFn);
    let revoked = 0;
    let signedOut = 0;
    http.setFarmRevokedHandler(() => revoked++);
    http.setUnauthorizedHandler(() => signedOut++);
    http.setAuthToken('token-1');
    const p = http.requestFull('/animals').catch((e) => e);
    pending[0].resolve(typeof body === 'string' ? new Response(body, { status: 403 }) : status(403, body));
    const err = await p;
    assert.equal(err.status, 403);
    assert.equal(revoked, expected, JSON.stringify(body));
    assert.equal(signedOut, 0, '403 is not a sign-out');
  }
});

test('a late FORBIDDEN_FARM of an earlier user, and one without a token, do not call the handler', async () => {
  const { fetchFn, pending } = deferredFetch();
  const http = new HttpCore('http://x', fetchFn);
  let revoked = 0;
  http.setFarmRevokedHandler(() => revoked++);
  http.setAuthToken('token-1');
  const late = http.requestFull('/animals').catch((e) => e);
  http.setAuthToken('token-2');
  pending[0].resolve(status(403, { code: 'FORBIDDEN_FARM' }));
  await late;
  http.setAuthToken(null);
  const anon = http.requestFull('/x').catch((e) => e);
  pending[1].resolve(status(403, { code: 'FORBIDDEN_FARM' }));
  await anon;
  assert.equal(revoked, 0);
});

test('a request that never answers is cancelled after the timeout and ends as a non-HTTP (network) error', async () => {
  let aborted = false;
  const fetchFn = (_u: string, init: RequestInit) =>
    new Promise<Response>((_res, rej) => {
      init.signal!.addEventListener('abort', () => {
        aborted = true;
        rej(new Error('aborted'));
      });
    });
  const http = new HttpCore('http://x', fetchFn, 20);
  const err = await http.requestFull('/animals').catch((e) => e);
  assert.equal(aborted, true);
  assert.equal((err as { status?: unknown }).status, undefined, 'not an ApiError: the screens show the no-connection line');
});

test('a caller that brings its own signal keeps it, no timeout is added', async () => {
  let seen: AbortSignal | null | undefined;
  const fetchFn = (_u: string, init: RequestInit) => {
    seen = init.signal;
    return Promise.resolve(status(200, { ok: 1 }));
  };
  const http = new HttpCore('http://x', fetchFn, 5);
  const own = new AbortController();
  await http.requestFull('/a', { signal: own.signal });
  assert.equal(seen, own.signal);
});
