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
