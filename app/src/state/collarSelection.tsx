import { createPaneSelection } from './paneSelection';

// The collar or base open in the devices' right pane (see paneSelection). The id is a deviceKey: "c:<deviceId>" or "g:<gatewayId>".
const devices = createPaneSelection('Device');
export const CollarSelectionProvider = devices.Provider;
export const useCollarSelection = devices.useSelection;
