import { createPaneSelection } from './paneSelection';

// The animal open in the herd's right pane (see paneSelection).
const herd = createPaneSelection('Herd');
export const HerdSelectionProvider = herd.Provider;
export const useHerdSelection = herd.useSelection;
