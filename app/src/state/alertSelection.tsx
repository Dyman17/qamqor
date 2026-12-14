import { createPaneSelection } from './paneSelection';

// The alert open in the alerts' right pane (see paneSelection).
const alerts = createPaneSelection('Alert');
export const AlertSelectionProvider = alerts.Provider;
export const useAlertSelection = alerts.useSelection;
