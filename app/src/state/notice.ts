// A one-shot message handed from one screen to the next (the editor saved the border, the pen is gone): the screen that opens reads it once.
let pending: string | null = null;
export const leaveNotice = (key: string | null): void => {
  pending = key;
};
export const takeNotice = (): string | null => {
  const k = pending;
  pending = null;
  return k;
};
