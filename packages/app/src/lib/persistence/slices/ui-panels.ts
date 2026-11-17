import { defineSlice, type SliceDefinition } from '../registry';

export const ATLAS_TABS = ['geography', 'realms', 'units'] as const;
export type AtlasTab = (typeof ATLAS_TABS)[number];

export interface UiPanels {
  /** null means "use the viewport default" (expanded at >= 768px). */
  atlasExpanded: boolean | null;
  layersExpanded: boolean;
  biomeGuideOpen: boolean;
  templatePickerOpen: boolean;
  atlasTab: AtlasTab;
}

export function isUiPanels(v: unknown): v is UiPanels {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    (p.atlasExpanded === null || typeof p.atlasExpanded === 'boolean') &&
    typeof p.layersExpanded === 'boolean' &&
    typeof p.biomeGuideOpen === 'boolean' &&
    typeof p.templatePickerOpen === 'boolean' &&
    (ATLAS_TABS as readonly unknown[]).includes(p.atlasTab)
  );
}

/** v2: added atlasTab; v1 records open on the geography tab. */
export const uiPanelsSliceDef: SliceDefinition<UiPanels> = {
  key: 'ui.panels',
  version: 2,
  defaults: () => ({
    atlasExpanded: null,
    layersExpanded: false,
    biomeGuideOpen: false,
    templatePickerOpen: false,
    atlasTab: 'geography',
  }),
  migrate: (stored, from) => {
    if (from !== 1 || typeof stored !== 'object' || stored === null) return undefined;
    const next = { ...(stored as Record<string, unknown>), atlasTab: 'geography' };
    return isUiPanels(next) ? next : undefined;
  },
  validate: isUiPanels,
};

export const uiPanelsSlice = defineSlice(uiPanelsSliceDef);
