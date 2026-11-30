// `FeatureInspectorViewState1`.
import { DOCK_INSET_PX, type DockEdge, dockPosition, KEYBOARD_STEP_PX, type MoveDirection } from '../../inspector-drag.js';
import { formatSlugLabel } from '../../studioHelpers.js';
import { type ActiveDrag, type FeatureInspectorProps, pendingFeatureInspectorProps } from './active-drag.js';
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
  featureInspectorViewFormatLandformHint,
  featureInspectorViewFormatPhysicalForm,
  featureInspectorViewFormatRouteSummary,
  featureInspectorViewHolyStatusFor,
  featureInspectorViewIsRouteOverlayActive,
  featureInspectorViewPeriUrbanIcon,
  featureInspectorViewPrioritizeInstitutions,
  featureInspectorViewResolveUrbanCraftOutput,
  featureInspectorViewSortedSettlementCultures,
  featureInspectorViewSortedSettlementFaiths,
  featureInspectorViewSortedSettlementLanguages,
} from './feature-inspector-view-resolve-urban-craft-output.js';
import type { FeatureInspectorView } from './feature-inspector-view.svelte.js';
import {
  type AdministrativeTier,
  type Culture,
  type Institution,
  type Language,
  type Religion,
  type Route,
  RURAL_LAND_USE_SPECS,
  type RuralLandUseKind,
  type RuralSiteCategory,
  type Settlement,
} from '@fantasy-maps/core';
import type { HitTestResult } from '@fantasy-maps/tiles';

/** The state of `FeatureInspectorView` (1 of 3): its fields, as they were declared. */
export class FeatureInspectorViewState1 {
  /** This object as the whole `FeatureInspectorView` it is (a field's set-up may reach a method declared further down the chain). */
  protected get self(): FeatureInspectorView {
    return this as unknown as FeatureInspectorView;
  }

  /** The component's props, read live. Set before any other field so their set-up can read them. */
  readonly props: FeatureInspectorProps = pendingFeatureInspectorProps.now!;

  readonly currentBoxMetrics = () => featureInspectorViewCurrentBoxMetrics(this.self);

  readonly stepFromCurrent = (direction: MoveDirection, stepPx: number): void => featureInspectorViewStepFromCurrent(this.self, direction, stepPx);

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

  readonly startPointerDrag = (event: PointerEvent): void => featureInspectorViewStartPointerDrag(this.self, event);

  readonly onPointerMove = (event: PointerEvent): void => featureInspectorViewOnPointerMove(this.self, event);

  readonly endPointerDrag = (event: PointerEvent): void => featureInspectorViewEndPointerDrag(this.self, event);

  readonly onHandleDoubleClick = (): void => {
    if (!this.self.repositioned) return;
    if (this.self.moveMenuEl?.matches(':popover-open')) {
      this.self.moveMenuEl.hidePopover();
    }
    this.self.resetToAnchored();
  };

  readonly onHandleClick = (event: MouseEvent): void => featureInspectorViewOnHandleClick(this.self, event);

  readonly onMoveMenuCommand = (event: Event): void => {
    if (this.self.suppressNextHandleClick) {
      event.preventDefault();
    }
  };

  readonly onHandleKeyDown = (event: KeyboardEvent): void => featureInspectorViewOnHandleKeyDown(this.self, event);

  readonly positionMoveMenuFallback = (): void => featureInspectorViewPositionMoveMenuFallback(this.self);

  readonly onMoveMenuToggle = (event: ToggleEvent): void => featureInspectorViewOnMoveMenuToggle(this.self, event);

  readonly closeMoveMenuAndFocusHandle = (): void => {
    if (this.self.moveMenuEl?.matches(':popover-open')) {
      this.self.moveMenuEl.hidePopover();
    }
    this.self.handleEl?.focus({ preventScroll: true });
  };

  readonly handleAsideKeyDown = (event: KeyboardEvent): void => featureInspectorViewHandleAsideKeyDown(this.self, event);

  readonly onMoveMenuKeyDown = (event: KeyboardEvent): void => featureInspectorViewOnMoveMenuKeyDown(this.self, event);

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

  readonly wardOf = (hit: HitTestResult): { id: string; name: string } | null => (hit.ward ? { id: hit.ward.id, name: hit.ward.name } : null);

  readonly ruralLandUseSpec = (kind: RuralLandUseKind | undefined) => {
    if (!kind || kind === 'none') return null;
    return this.self.RURAL_LAND_USE_BY_KIND.get(kind) ?? null;
  };

  readonly buildingKindLabel = (kind: string): string => {
    return this.self.BUILDING_KIND_LABELS[kind] ?? formatSlugLabel(kind);
  };

  readonly topSettlementGoods = (s: Settlement, limit = 2): string[] => {
    const entries = Object.entries(s.economy.production)
      .filter(([, v]) => (v ?? 0) > 0.08)
      .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
    return entries.slice(0, limit).map(([k]) => formatSlugLabel(k));
  };

  readonly resolveUrbanCraftOutput = (
    kind: string | null,
    s: Settlement,): { verb: 'Makes' | 'Sells' | 'Stores'; wares: string } | null => featureInspectorViewResolveUrbanCraftOutput(this.self, kind, s);

  readonly periUrbanIcon = (kind: string, form?: string | null): string => featureInspectorViewPeriUrbanIcon(this.self, kind, form);

  readonly sortedSettlementFaiths = (s: Settlement): Array<{ religion: Religion; share: number }> => featureInspectorViewSortedSettlementFaiths(this.self, s);

  readonly sortedSettlementLanguages = (s: Settlement): Array<{ language: Language; share: number }> => featureInspectorViewSortedSettlementLanguages(this.self, s);

  readonly sortedSettlementCultures = (s: Settlement): Array<{ culture: Culture; share: number }> => featureInspectorViewSortedSettlementCultures(this.self, s);

  readonly liturgicalLanguageFor = (r: Religion): Language | null => {
    if (r.liturgicalLanguageId == null) return null;
    return (this.self.props.store.summary?.languages ?? []).find((l) => l.id === r.liturgicalLanguageId) ?? null;
  };

  readonly holyStatusFor = (s: Settlement): { role: string; religion: Religion } | null => featureInspectorViewHolyStatusFor(this.self, s);

  readonly prioritizeInstitutions = (list: readonly Institution[]): Institution[] => featureInspectorViewPrioritizeInstitutions(this.self, list);

  readonly formatPhysicalForm = (s: Settlement): string => featureInspectorViewFormatPhysicalForm(this.self, s);

  /**
   * `serviceKinds`: what the trains over a railway carry; a railway only goods trains use is a goods
   * line. `express`: an express runs over it (an express line).
   */
  readonly formatRouteSummary = (route: Route, serviceKinds?: readonly string[], express?: boolean): { icon: string | null; label: string } => featureInspectorViewFormatRouteSummary(this.self, route, serviceKinds, express);

  readonly isRouteOverlayActive = (route: Route): boolean => featureInspectorViewIsRouteOverlayActive(this.self, route);

  readonly formatLandformHint = (biome: string, elevationMeters: number): string => featureInspectorViewFormatLandformHint(this.self, biome, elevationMeters);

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

  /**
   * What the inspector is about, for its header: the map item focused from the keyboard, else the
   * most particular thing at the place (a landmark, building or ward at street level, a town, a
   * river or route), else the ground itself.
   */
  /** What each tier of town is called, and its sign. The lowest tier is a village (owner, 2026-11-25). */
  readonly TIER: Record<AdministrativeTier, { label: string; icon: string }> = {
    capital: { label: 'Capital', icon: 'castle' },
    provincial: { label: 'Provincial seat', icon: 'things_to_do' },
    municipal: { label: 'Municipal seat', icon: 'gate' },
    none: { label: 'Village', icon: 'camping' },
  };

  readonly WARD_ICON = 'holiday_village';

  readonly RURAL_CATEGORY_ICON: Record<RuralSiteCategory, { icon: string }> = {
    agriculture: { icon: 'grass' },
    orchard: { icon: 'park' },
    livestock: { icon: 'fence' },
    mining: { icon: 'diamond' },
    industry: { icon: 'handyman' },
  };

  readonly RURAL_LAND_USE_BY_KIND = new Map(RURAL_LAND_USE_SPECS.map((s) => [s.kind, s]));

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

  /** The five wealth strata, richest first, as the wealth chart names them. */
  readonly STRATA = [
    { id: 'elite', label: 'Elite' },
    { id: 'affluent', label: 'Well-off' },
    { id: 'modest', label: 'Modest' },
    { id: 'poor', label: 'Poor' },
    { id: 'destitute', label: 'Destitute' },
  ] as const;

  /** How rich per person every town of this world is, to place the inspected town among them. */
  worldProsperity = $derived((this.self.props.store.summary?.settlements ?? []).map((t) => t.economy.prosperity));
}
