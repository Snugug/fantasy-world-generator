import { defineSlice } from '../registry';

export interface UiPanels {
  /** null means "use the viewport default" (expanded at >= 768px). */
  atlasExpanded: boolean | null;
  layersExpanded: boolean;
  biomeGuideOpen: boolean;
  templatePickerOpen: boolean;
}

export function isUiPanels(v: unknown): v is UiPanels {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    (p.atlasExpanded === null || typeof p.atlasExpanded === 'boolean') &&
    typeof p.layersExpanded === 'boolean' &&
    typeof p.biomeGuideOpen === 'boolean' &&
    typeof p.templatePickerOpen === 'boolean'
  );
}

export const uiPanelsSlice = defineSlice<UiPanels>({
  key: 'ui.panels',
  version: 1,
  defaults: () => ({
    atlasExpanded: null,
    layersExpanded: false,
    biomeGuideOpen: false,
    templatePickerOpen: false,
  }),
  validate: isUiPanels,
});
