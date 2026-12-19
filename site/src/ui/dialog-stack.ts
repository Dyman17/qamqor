/** Open dialogs, oldest first. Only the top one reacts to Esc / Tab, so one Esc closes one dialog. */
const stack: object[] = [];
export const pushDialog = (id: object): void => { stack.push(id); };
export const removeDialog = (id: object): void => { const i = stack.indexOf(id); if (i >= 0) stack.splice(i, 1); };
export const isTopDialog = (id: object): boolean => stack[stack.length - 1] === id;
