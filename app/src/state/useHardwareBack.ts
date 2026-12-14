import { useEffect, useRef } from 'react';
import { BackHandler } from 'react-native';

/** Android system back for a screen with inner levels. `handle` returns true when it closed a level (back is consumed) and
 *  false to let the default back run. It is called only while this screen is the focused one. */
export function useHardwareBack(navigation: { isFocused?: () => boolean }, handle: () => boolean) {
  const ref = useRef(handle);
  ref.current = handle;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (navigation.isFocused && !navigation.isFocused()) return false;
      return ref.current();
    });
    return () => sub.remove();
  }, [navigation]);
}
