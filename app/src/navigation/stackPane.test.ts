// The real StackRouter (@react-navigation/routers) decides what the stack looks like when a stack screen turns into a pane and back.
// 839 -> 840 -> 839 -> 840 must keep exactly one Main with the same key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { StackRouter, StackActions, CommonActions } from '@react-navigation/routers';

const router = StackRouter({});
const opts = { routeNames: ['Main', 'Profile', 'DeviceDetail'], routeParamList: {}, routeGetIdList: {} } as never;
const initial = () => router.getInitialState(opts as never);
const apply = (state: any, action: any) => router.getStateForAction(state, action, opts as never) ?? state;
const names = (s: any) => s.routes.map((r: any) => r.name);

test('navigate to Main from a stack screen pushes a SECOND Main (the bug the screens must not repeat)', () => {
  let s: any = initial();
  s = apply(s, CommonActions.navigate({ name: 'Profile', params: { animalId: 'a' } }));
  s = apply(s, CommonActions.navigate({ name: 'Main', params: { screen: 'Herd' } }));
  assert.deepEqual(names(s), ['Main', 'Profile', 'Main']);
});

for (const target of ['Profile', 'DeviceDetail']) {
  test(`${target}: popTo Main keeps one Main with the same key through 839 -> 840 -> 839 -> 840`, () => {
    let s: any = initial();
    const mainKey = s.routes[0].key;
    for (let i = 0; i < 4; i++) {
      s = apply(s, CommonActions.navigate({ name: target, params: { from: 'x' } })); // 840 -> 839: the pane opens as a stack screen
      assert.deepEqual(names(s), ['Main', target]);
      s = apply(s, StackActions.popTo('Main', { screen: 'Herd' })); // 839 -> 840: it becomes the pane again
      assert.deepEqual(names(s), ['Main']);
      assert.equal(s.routes[0].key, mainKey);
    }
  });
}
