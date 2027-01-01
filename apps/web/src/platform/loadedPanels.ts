// Some browsers remember a failed offline import until the document is reloaded.
// Track evaluated panels regardless of which entry point loaded them.
export type PanelName = 'PickerPanels' | 'MetaPopovers' | 'TaskDetail' | 'NextStepDialog' | 'TaskAreaMoveDialog' | 'TargetPicker';
export const loadedPanels = new Set<PanelName>();
