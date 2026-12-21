// `FeatureInspectorViewState1`.
import {
  type AdministrativeTier,
  type Culture,
  type Institution,
  type Language,
  type Religion,
  type Route,
  type RuralSiteCategory,
  type SacredFigureKind,
  type Settlement,
} from '@fantasy-maps/core';
import type { HitTestResult } from '../../renderer/hit-types.js';
import type { BreadcrumbItem } from '../../inspector/inspector-model.js';
import {
  DOCK_INSET_PX,
  type DockEdge,
  dockPosition,
  KEYBOARD_STEP_PX,
  type MoveDirection,
} from '../../inspector-drag.js';
import { formatSlugLabel } from '../../studioHelpers.js';
import {
  type ActiveDrag,
  type FeatureInspectorProps,
  pendingFeatureInspectorProps,
} from './active-drag.js';
import {
  featureInspectorViewCurrentBoxMetrics,
  featureInspectorViewEndPointerDrag,
  featureInspectorViewHandleAsideKeyDown,
  featureInspectorViewOnHandleClick,
  featureInspectorViewOnHandleKeyDown,
  featureInspectorViewOnMoveMenuKeyDown,
  featureInspectorViewOnMoveMenuToggle,
  featureInspectorViewOnPointerMove,
  featureInspectorViewPositionMoveMenuFallback,
  featureInspectorViewStartPointerDrag,
  featureInspectorViewStepFromCurrent,
} from './feature-inspector-view-on-move-menu-key-down.js';
import {
  featureInspectorViewIsRouteOverlayActive,
  featureInspectorViewPeriUrbanIcon,
  featureInspectorViewResolveUrbanCraftOutput,
  featureInspectorViewRouteTitleAndIcon,
} from './feature-inspector-view-resolve-urban-craft-output.js';
import {
  featureInspectorViewFormatPhysicalForm,
  featureInspectorViewFormatRiverMouth,
  featureInspectorViewHolyStatusFor,
  featureInspectorViewInstitutionChipLabel,
  featureInspectorViewPrioritizeInstitutions,
  featureInspectorViewResolveParents,
  featureInspectorViewRuinChipLabel,
  featureInspectorViewSortedSettlementCultures,
  featureInspectorViewSortedSettlementFaiths,
  featureInspectorViewSortedSettlementLanguages,
  featureInspectorViewStreetHolyRole,
} from './feature-inspector-view-settlement-helpers.js';
import type { FeatureInspectorView } from './feature-inspector-view.svelte.js';

/** The state of `FeatureInspectorView` (1 of 3): drag/menu methods, domain helpers, and constants. */
export class FeatureInspectorViewState1 {
  protected get self(): FeatureInspectorView {
    return this as unknown as FeatureInspectorView;
  }

  readonly props: FeatureInspectorProps = pendingFeatureInspectorProps.now!;

  readonly currentBoxMetrics = () => featureInspectorViewCurrentBoxMetrics(this.self);

  readonly stepFromCurrent = (direction: MoveDirection, stepPx: number): void =>
    featureInspectorViewStepFromCurrent(this.self, direction, stepPx);

  readonly dockFromCurrent = (edge: DockEdge): void => {
    const metrics = this.self.currentBoxMetrics();
    if (!metrics) return;
    const next = dockPosition(metrics.current, edge, metrics.size, metrics.viewport, DOCK_INSET_PX);
    this.self.props.onPositionChange?.(next);
    this.self.props.onAnnounceMove?.(`Inspector docked ${edge}`);
  };

  readonly resetToAnchored = (): void => {
    if (!this.self.repositioned) return;
    this.self.props.onResetPosition?.();
    this.self.props.onAnnounceMove?.('Inspector position reset');
  };

  readonly startPointerDrag = (event: PointerEvent): void =>
    featureInspectorViewStartPointerDrag(this.self, event);

  readonly onPointerMove = (event: PointerEvent): void =>
    featureInspectorViewOnPointerMove(this.self, event);

  readonly endPointerDrag = (event: PointerEvent): void =>
    featureInspectorViewEndPointerDrag(this.self, event);

  readonly onHandleDoubleClick = (): void => {
    if (!this.self.repositioned) return;
    if (this.self.moveMenuEl?.matches(':popover-open')) {
      this.self.moveMenuEl.hidePopover();
    }
    this.self.resetToAnchored();
  };

  readonly onHandleClick = (event: MouseEvent): void =>
    featureInspectorViewOnHandleClick(this.self, event);

  readonly onMoveMenuCommand = (event: Event): void => {
    if (this.self.suppressNextHandleClick) {
      event.preventDefault();
    }
  };

  readonly onHandleKeyDown = (event: KeyboardEvent): void =>
    featureInspectorViewOnHandleKeyDown(this.self, event);

  readonly positionMoveMenuFallback = (): void =>
    featureInspectorViewPositionMoveMenuFallback(this.self);

  readonly onMoveMenuToggle = (event: ToggleEvent): void =>
    featureInspectorViewOnMoveMenuToggle(this.self, event);

  readonly closeMoveMenuAndFocusHandle = (): void => {
    if (this.self.moveMenuEl?.matches(':popover-open')) {
      this.self.moveMenuEl.hidePopover();
    }
    this.self.handleEl?.focus({ preventScroll: true });
  };

  readonly handleAsideKeyDown = (event: KeyboardEvent): void =>
    featureInspectorViewHandleAsideKeyDown(this.self, event);

  readonly onMoveMenuKeyDown = (event: KeyboardEvent): void =>
    featureInspectorViewOnMoveMenuKeyDown(this.self, event);

  readonly runMenuStep = (direction: MoveDirection): void => {
    this.self.stepFromCurrent(direction, KEYBOARD_STEP_PX);
    this.self.closeMoveMenuAndFocusHandle();
  };

  readonly runMenuDock = (edge: DockEdge): void => {
    this.self.dockFromCurrent(edge);
    this.self.closeMoveMenuAndFocusHandle();
  };

  readonly runMenuReset = (): void => {
    this.self.resetToAnchored();
    this.self.closeMoveMenuAndFocusHandle();
  };

  readonly buildingKindLabel = (kind: string): string =>
    this.self.BUILDING_KIND_LABELS[kind] ?? formatSlugLabel(kind);

  readonly resolveUrbanCraftOutput = (kind: string | null, s: Settlement) =>
    featureInspectorViewResolveUrbanCraftOutput(kind, s);

  readonly periUrbanIcon = (kind: string, form?: string | null): string =>
    featureInspectorViewPeriUrbanIcon(this.self, kind, form);

  readonly routeTitleAndIcon = (
    route: Route,
    serviceKinds?: readonly string[],
    express?: boolean,
  ) => featureInspectorViewRouteTitleAndIcon(route, serviceKinds, express);

  readonly isRouteOverlayActive = (route: Route): boolean =>
    featureInspectorViewIsRouteOverlayActive(this.self, route);

  readonly sortedSettlementFaiths = (s: Settlement): Array<{ religion: Religion; share: number }> =>
    featureInspectorViewSortedSettlementFaiths(this.self, s);

  readonly sortedSettlementLanguages = (
    s: Settlement,
  ): Array<{ language: Language; share: number }> =>
    featureInspectorViewSortedSettlementLanguages(this.self, s);

  readonly sortedSettlementCultures = (
    s: Settlement,
  ): Array<{ culture: Culture; share: number }> =>
    featureInspectorViewSortedSettlementCultures(this.self, s);

  readonly liturgicalLanguageFor = (r: Religion): Language | null => {
    if (r.liturgicalLanguageId == null) return null;
    return (
      (this.self.props.store.summary?.languages ?? []).find((l) => l.id === r.liturgicalLanguageId) ??
      null
    );
  };

  readonly holyStatusFor = (s: Settlement): { role: string; religion: Religion } | null =>
    featureInspectorViewHolyStatusFor(this.self, s);

  readonly streetHolyRole = (rel: Religion, s: Settlement): string | null =>
    featureInspectorViewStreetHolyRole(rel, s);

  readonly prioritizeInstitutions = (list: readonly Institution[]): Institution[] =>
    featureInspectorViewPrioritizeInstitutions(this.self, list);

  readonly formatPhysicalForm = (s: Settlement): string =>
    featureInspectorViewFormatPhysicalForm(s);

  readonly formatRiverMouth = (meta: NonNullable<HitTestResult['riverMeta']>): string =>
    featureInspectorViewFormatRiverMouth(meta);

  readonly resolveParents = (hit: HitTestResult, settlement: Settlement | null) =>
    featureInspectorViewResolveParents(this.self, hit, settlement);

  readonly institutionChipLabel = (inst: Institution, s: Settlement): string =>
    featureInspectorViewInstitutionChipLabel(this.self, inst, s);

  readonly ruinChipLabel = (s: Settlement): string =>
    featureInspectorViewRuinChipLabel(this.self, s);

  readonly resolveSacredReligions = (ids?: readonly number[], fallbackId?: number): Religion[] => {
    const resolvedIds = ids && ids.length > 0 ? ids : fallbackId != null ? [fallbackId] : [];
    const rels = this.self.props.store.summary?.religions ?? [];
    return resolvedIds
      .map((rid) => rels.find((r) => r.id === rid))
      .filter((r): r is Religion => Boolean(r));
  };

  readonly navigateBreadcrumb = (target: BreadcrumbItem['target']): void => {
    const store = this.self.props.store;
    switch (target.kind) {
      case 'realm':
      case 'province':
      case 'municipality':
        store.inspectTerritory(target.kind, target.id);
        break;
      case 'settlement':
        store.goToSettlement(target.settlementId);
        break;
      case 'ward':
        store.goToCityItem(target.settlementId, { kind: 'ward', wardId: target.wardId });
        break;
    }
  };

  repositioned = $derived(this.self.props.customPos !== null);
  dragReady = $state(false);
  dragging = $state(false);
  moveMenuOpen = $state(false);
  handleEl: HTMLButtonElement | undefined = $state();
  moveMenuEl: HTMLElement | undefined = $state();
  moveMenuGroupEl: HTMLElement | undefined = $state();
  enterMenuOnOpen = false;
  suppressNextHandleClick = false;
  suppressResetTimer: ReturnType<typeof setTimeout> | null = null;
  activeDrag: ActiveDrag | null = null;

  readonly TIER: Record<AdministrativeTier, { label: string; icon: string }> = {
    capital: { label: 'Capital', icon: 'castle' },
    provincial: { label: 'Provincial seat', icon: 'fort' },
    municipal: { label: 'Municipal seat', icon: 'gate' },
    none: { label: 'Village', icon: 'camping' },
  };

  readonly TERRITORY_HEADER: Record<
    'realm' | 'province' | 'municipality',
    { label: string; icon: string }
  > = {
    realm: { label: 'Realm', icon: 'flag' },
    province: { label: 'Province', icon: 'grid_view' },
    municipality: { label: 'Municipality', icon: 'gate' },
  };

  readonly WATER_ICON = { icon: 'waves' } as const;
  readonly GROUND_ICON = { icon: 'landscape' } as const;

  readonly RURAL_CATEGORY_ICON: Record<RuralSiteCategory, { icon: string }> = {
    agriculture: { icon: 'grass' },
    orchard: { icon: 'park' },
    livestock: { icon: 'fence' },
    mining: { icon: 'diamond' },
    industry: { icon: 'handyman' },
  };

  readonly BUILDING_KIND_LABELS: Readonly<Record<string, string>> = {
    residential: 'House',
    commercial: 'Shop',
    workshop: 'Workshop',
    warehouse: 'Warehouse',
    dock: 'Dock Warehouse',
    tent: 'Tent',
    burrow: 'Burrow',
    'canopy-deck': 'Canopy Deck',
    'hive-cell': 'Hive Cell',
    'flora-pod': 'Flora Pod',
    'clockwork-module': 'Clockwork Module',
    shrine: 'Shrine',
    barn: 'Barn',
    granary: 'Granary',
    mill: 'Flour Mill',
    smithy: 'Blacksmith',
    bakery: 'Bakery',
    brewery: 'Brewery',
    tannery: 'Tannery',
    kiln: 'Pottery Kiln',
    smelter: 'Smelter',
    'mine-head': 'Mine Headframe',
    sawmill: 'Sawmill',
  };

  readonly FIGURE_LABEL: Record<SacredFigureKind, string> = {
    deity: 'Deity',
    patron: 'Patron',
    spirit: 'Spirit',
    ancestor: 'Ancestor',
    master: 'Founder',
    chorus: 'Chorus',
    covenant: 'Covenant',
  };

  readonly FEATURED_INSTITUTION_KINDS = new Set<string>([
    'palace',
    'parliament',
    'rail-station',
    'skyport',
    'harbor',
    'park',
    'garden',
    'tavern',
    'inn',
    'university',
    'arcane-spire',
    'temple',
    'market',
    'guildhall',
  ]);

  worldProsperity = $derived(
    (this.self.props.store.summary?.settlements ?? []).map((t) => t.economy.prosperity),
  );
}
