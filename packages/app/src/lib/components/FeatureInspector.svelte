<script lang="ts">
  import {
    isLivingCulture,
    resolveLandmarkPalimpsestStyle,
    resolveSettlementScaleBand,
    RURAL_LAND_USE_SPECS,
    ruralSiteTypeLabel,
    type AdministrativeTier,
    type Culture,
    type Institution,
    type Language,
    type Religion,
    type Route,
    type RuralLandUseKind,
    type RuralSiteCategory,
    type SacredFigureKind,
    type Settlement,
  } from '@fantasy-maps/core';
  import type { HitTestResult } from '@fantasy-maps/tiles';
  import {
    BIOME_SWATCH_HEX,
    STRATA_ORDER,
    buildBreadcrumbs,
    buildTerritoryViewModel,
    formatBuildingHeightClass,
    formatChannelWidth,
    formatDistanceKm,
    formatInstitutionDisplayName,
    formatRuinDisplayName,
    type BreadcrumbItem,
  } from '../inspector/inspector-model.js';
  import type { MapA11yFeature } from '../map-a11y/model.js';
  import {
    formatArchitectureHeritage,
    formatElevation,
    formatLanguageMeta,
    formatSlugLabel,
    formatStyleLabel,
    formatWardCultureTag,
    isOverlayChecked,
    resolveStreetBuildingReligion,
  } from '../studioHelpers.js';
  import {
    DOCK_INSET_PX,
    KEYBOARD_FAST_STEP_PX,
    KEYBOARD_STEP_PX,
    clampPosition,
    describeDragDestination,
    dockPosition,
    exceedsDragThreshold,
    stepPosition,
    type DockEdge,
    type MoveDirection,
    type Point,
  } from '../inspector-drag.js';
  import { townCharacter, townSummary, townTrade, wealthBucket } from '../town-standing.js';
  import type { InspectedTerritory, WorldStudioStore } from '../worldStore.svelte.js';
  import AirshipIcon from './AirshipIcon.svelte';
  import InspectorBreadcrumbs from './inspector/InspectorBreadcrumbs.svelte';
  import InspectorTerrainFooter from './inspector/InspectorTerrainFooter.svelte';
  import RouteInspectorBody from './inspector/RouteInspectorBody.svelte';
  import TerritoryInspectorBody from './inspector/TerritoryInspectorBody.svelte';

  let {
    store,
    hit: shownHit,
    feature = null,
    territory = null,
    forcedVolcanoId = null,
    forcedNaturalLandmarkId = null,
    onclose,
    onkeydown,
    clearBadge = false,
    customPos = null,
    onPositionChange,
    onResetPosition,
    onAnnounceMove,
    onHoverWard,
    el = $bindable(),
  }: {
    store: WorldStudioStore;
    hit: HitTestResult | null;
    feature?: MapA11yFeature | null;
    territory?: InspectedTerritory | null;
    forcedVolcanoId?: number | null;
    forcedNaturalLandmarkId?: string | null;
    onclose: () => void;
    onkeydown?: (e: KeyboardEvent) => void;
    clearBadge?: boolean;
    customPos?: Point | null;
    onPositionChange?: (pos: Point) => void;
    onResetPosition?: () => void;
    onAnnounceMove?: (message: string) => void;
    onHoverWard?: (ward: { settlementId: number; wardId: string } | null) => void;
    el?: HTMLElement;
  } = $props();

  const repositioned = $derived(customPos !== null);
  let dragReady = $state(false);
  let dragging = $state(false);
  let moveMenuOpen = $state(false);
  let handleEl: HTMLButtonElement | undefined = $state();
  let moveMenuEl: HTMLElement | undefined = $state();
  let moveMenuGroupEl: HTMLElement | undefined = $state();
  let enterMenuOnOpen = false;
  let suppressNextHandleClick = false;
  let suppressResetTimer: ReturnType<typeof setTimeout> | null = null;

  interface ActiveDrag {
    pointerId: number;
    captureTarget: HTMLElement;
    fromHandle: boolean;
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
    baseLeft: number;
    baseTop: number;
    currentLeft: number;
    currentTop: number;
    width: number;
    height: number;
    vpWidth: number;
    vpHeight: number;
    moved: boolean;
  }

  let activeDrag: ActiveDrag | null = null;

  $effect(() => {
    dragReady = true;
    return () => {
      if (suppressResetTimer !== null) {
        clearTimeout(suppressResetTimer);
        suppressResetTimer = null;
      }
    };
  });

  // Fallback for browsers without native `focusgroup`: keep explicit menu roles only when unsupported.
  $effect(() => {
    void repositioned;
    if (!moveMenuGroupEl || 'focusGroup' in HTMLElement.prototype) return;
    moveMenuGroupEl.setAttribute('role', 'menu');
    for (const btn of moveMenuGroupEl.querySelectorAll('button')) {
      btn.setAttribute('role', 'menuitem');
    }
  });

  // Dismiss the move menu if the parent inspector closes.
  $effect(() => {
    if (!shownHit && moveMenuEl?.matches(':popover-open')) {
      moveMenuEl.hidePopover();
    }
  });

  // Re-clamp custom coordinates if the viewport or inspector dimensions change.
  $effect(() => {
    const pos = customPos;
    const card = el;
    if (!pos || !card || typeof window === 'undefined') return;

    const reclamp = () => {
      const clamped = clampPosition(
        pos,
        { width: card.offsetWidth, height: card.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      );
      if (clamped.left !== pos.left || clamped.top !== pos.top) {
        onPositionChange?.(clamped);
      }
    };

    reclamp();
    window.addEventListener('resize', reclamp);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reclamp) : null;
    observer?.observe(card);
    return () => {
      window.removeEventListener('resize', reclamp);
      observer?.disconnect();
    };
  });

  function currentBoxMetrics() {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return {
      current: customPos ?? { left: rect.left, top: rect.top },
      size: { width: el.offsetWidth, height: el.offsetHeight },
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  }

  function stepFromCurrent(direction: MoveDirection, stepPx: number): void {
    const metrics = currentBoxMetrics();
    if (!metrics) return;
    const result = stepPosition(metrics.current, direction, stepPx, metrics.size, metrics.viewport);
    if (result.moved || customPos !== null) {
      onPositionChange?.(result.pos);
    }
    const edgeLabel: Record<MoveDirection, string> = {
      up: 'top',
      down: 'bottom',
      left: 'left',
      right: 'right',
    };
    onAnnounceMove?.(
      result.moved ? `Inspector moved ${direction}` : `Inspector at ${edgeLabel[direction]} edge`,
    );
  }

  function dockFromCurrent(edge: DockEdge): void {
    const metrics = currentBoxMetrics();
    if (!metrics) return;
    const next = dockPosition(metrics.current, edge, metrics.size, metrics.viewport, DOCK_INSET_PX);
    onPositionChange?.(next);
    onAnnounceMove?.(`Inspector docked ${edge}`);
  }

  function resetToAnchored(): void {
    if (!repositioned) return;
    onResetPosition?.();
    onAnnounceMove?.('Inspector position reset');
  }

  function startPointerDrag(event: PointerEvent): void {
    if (!dragReady || event.button !== 0 || !el || !handleEl) return;

    const rect = el.getBoundingClientRect();
    try {
      handleEl.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events without an active pointer id continue without capture.
    }

    activeDrag = {
      pointerId: event.pointerId,
      captureTarget: handleEl,
      fromHandle: true,
      startX: event.clientX,
      startY: event.clientY,
      originLeft: rect.left,
      originTop: rect.top,
      baseLeft: rect.left,
      baseTop: rect.top,
      currentLeft: rect.left,
      currentTop: rect.top,
      width: el.offsetWidth,
      height: el.offsetHeight,
      vpWidth: window.innerWidth,
      vpHeight: window.innerHeight,
      moved: false,
    };
  }

  function onPointerMove(event: PointerEvent): void {
    if (!activeDrag || event.pointerId !== activeDrag.pointerId || !el) return;
    if (!activeDrag.moved) {
      if (!exceedsDragThreshold(activeDrag.startX, activeDrag.startY, event.clientX, event.clientY)) {
        return;
      }
      activeDrag.moved = true;
      if (moveMenuEl?.matches(':popover-open')) {
        moveMenuEl.hidePopover();
      }
      const clampedOrigin = clampPosition(
        { left: activeDrag.originLeft, top: activeDrag.originTop },
        { width: activeDrag.width, height: activeDrag.height },
        { width: activeDrag.vpWidth, height: activeDrag.vpHeight },
      );
      activeDrag.baseLeft = clampedOrigin.left;
      activeDrag.baseTop = clampedOrigin.top;
      dragging = true;
      onPositionChange?.(clampedOrigin);
    }

    const next = clampPosition(
      {
        left: activeDrag.originLeft + (event.clientX - activeDrag.startX),
        top: activeDrag.originTop + (event.clientY - activeDrag.startY),
      },
      { width: activeDrag.width, height: activeDrag.height },
      { width: activeDrag.vpWidth, height: activeDrag.vpHeight },
    );
    activeDrag.currentLeft = next.left;
    activeDrag.currentTop = next.top;
    el.style.transform = `translate3d(${next.left - activeDrag.baseLeft}px, ${next.top - activeDrag.baseTop}px, 0)`;
  }

  function endPointerDrag(event: PointerEvent): void {
    if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
    const drag = activeDrag;
    activeDrag = null;
    try {
      if (drag.captureTarget.hasPointerCapture(drag.pointerId)) {
        drag.captureTarget.releasePointerCapture(drag.pointerId);
      }
    } catch {
      // Ignore if capture was already released.
    }

    if (!drag.moved) return;

    if (el) el.style.transform = '';
    dragging = false;
    const finalPos: Point = { left: drag.currentLeft, top: drag.currentTop };
    onPositionChange?.(finalPos);

    if (drag.fromHandle) {
      suppressNextHandleClick = true;
      if (suppressResetTimer !== null) clearTimeout(suppressResetTimer);
      suppressResetTimer = setTimeout(() => {
        suppressNextHandleClick = false;
        suppressResetTimer = null;
      }, 0);
    }

    const region = describeDragDestination(
      finalPos,
      { width: drag.width, height: drag.height },
      { width: drag.vpWidth, height: drag.vpHeight },
    );
    onAnnounceMove?.(`Inspector moved to ${region}`);
  }

  function onHandleDoubleClick(): void {
    if (!repositioned) return;
    if (moveMenuEl?.matches(':popover-open')) {
      moveMenuEl.hidePopover();
    }
    resetToAnchored();
  }

  function onHandleClick(event: MouseEvent): void {
    if (suppressNextHandleClick) {
      suppressNextHandleClick = false;
      if (suppressResetTimer !== null) {
        clearTimeout(suppressResetTimer);
        suppressResetTimer = null;
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    enterMenuOnOpen = event.detail === 0;
    if (!('commandForElement' in HTMLButtonElement.prototype) && moveMenuEl) {
      if (moveMenuEl.matches(':popover-open')) {
        moveMenuEl.hidePopover();
      } else {
        try {
          (moveMenuEl as HTMLElement & { showPopover(opts?: { source?: HTMLElement }): void }).showPopover(
            handleEl ? { source: handleEl } : undefined,
          );
        } catch {
          moveMenuEl.showPopover();
        }
      }
    }
  }

  function onMoveMenuCommand(event: Event): void {
    if (suppressNextHandleClick) {
      event.preventDefault();
    }
  }

  function onHandleKeyDown(event: KeyboardEvent): void {
    if (moveMenuOpen) return;
    const arrowDir: Record<string, MoveDirection> = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
    };
    const dir = arrowDir[event.key];
    if (dir) {
      event.preventDefault();
      event.stopPropagation();
      stepFromCurrent(dir, event.shiftKey ? KEYBOARD_FAST_STEP_PX : KEYBOARD_STEP_PX);
      return;
    }
    if (event.key === 'Home' && repositioned) {
      event.preventDefault();
      event.stopPropagation();
      resetToAnchored();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      enterMenuOnOpen = true;
    }
  }

  function positionMoveMenuFallback(): void {
    if (!moveMenuEl || !handleEl || CSS.supports('position-area', 'block-end')) return;
    const triggerRect = handleEl.getBoundingClientRect();
    const clamped = clampPosition(
      { left: triggerRect.left, top: triggerRect.bottom + 4 },
      { width: moveMenuEl.offsetWidth, height: moveMenuEl.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight, inset: 8 },
    );
    moveMenuEl.style.left = `${clamped.left}px`;
    moveMenuEl.style.top = `${clamped.top}px`;
  }

  function onMoveMenuToggle(event: ToggleEvent): void {
    moveMenuOpen = event.newState === 'open';
    if (moveMenuOpen) {
      positionMoveMenuFallback();
      if (enterMenuOnOpen) {
        enterMenuOnOpen = false;
        moveMenuGroupEl
          ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
          ?.focus({ preventScroll: true });
      } else {
        handleEl?.focus({ preventScroll: true });
      }
    } else {
      enterMenuOnOpen = false;
    }
  }

  function closeMoveMenuAndFocusHandle(): void {
    if (moveMenuEl?.matches(':popover-open')) {
      moveMenuEl.hidePopover();
    }
    handleEl?.focus({ preventScroll: true });
  }

  function handleAsideKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && moveMenuOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeMoveMenuAndFocusHandle();
      return;
    }
    onkeydown?.(event);
  }

  function onMoveMenuKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMoveMenuAndFocusHandle();
      return;
    }
    if (event.key === 'Tab') {
      if (moveMenuEl?.matches(':popover-open')) {
        moveMenuEl.hidePopover();
      }
      return;
    }

    const supportsFocusgroup = 'focusGroup' in HTMLElement.prototype;
    const isNavKey =
      event.key === 'Home' ||
      event.key === 'End' ||
      (!supportsFocusgroup && (event.key === 'ArrowDown' || event.key === 'ArrowUp'));
    if (!isNavKey || !moveMenuGroupEl) return;

    const items = [...moveMenuGroupEl.querySelectorAll<HTMLButtonElement>('button')].filter(
      (btn) => !btn.disabled && btn.getAttribute('aria-disabled') !== 'true',
    );
    if (items.length === 0) return;

    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex = 0;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = items.length - 1;
    else if (currentIndex < 0) nextIndex = 0;
    else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + items.length) % items.length;
    else nextIndex = (currentIndex + 1) % items.length;

    event.preventDefault();
    event.stopPropagation();
    items[nextIndex]!.focus({ preventScroll: true });
  }

  function runMenuStep(direction: MoveDirection): void {
    stepFromCurrent(direction, KEYBOARD_STEP_PX);
    closeMoveMenuAndFocusHandle();
  }

  function runMenuDock(edge: DockEdge): void {
    dockFromCurrent(edge);
    closeMoveMenuAndFocusHandle();
  }

  function runMenuReset(): void {
    resetToAnchored();
    closeMoveMenuAndFocusHandle();
  }

  /**
   * What the inspector is about, for its header: the map item focused from the keyboard, else the
   * most particular thing at the place (a landmark, building or ward at street level, a town, a
   * river or route), else the ground itself.
   */
  /** What each tier of town is called, and its sign. The lowest tier is a village (owner, 2026-11-25). */
  const TIER: Record<AdministrativeTier, { label: string; icon: string }> = {
    capital: { label: 'Capital', icon: 'castle' },
    provincial: { label: 'Provincial seat', icon: 'fort' },
    municipal: { label: 'Municipal seat', icon: 'gate' },
    none: { label: 'Village', icon: 'camping' },
  };

  const TERRITORY_HEADER: Record<'realm' | 'province' | 'municipality', { label: string; icon: string }> = {
    realm: { label: 'Realm', icon: 'flag' },
    province: { label: 'Province', icon: 'grid_view' },
    municipality: { label: 'Municipality', icon: 'gate' },
  };

  const WATER_ICON = { icon: 'waves' } as const;
  const GROUND_ICON = { icon: 'landscape' } as const;

  const RURAL_CATEGORY_ICON: Record<RuralSiteCategory, { icon: string }> = {
    agriculture: { icon: 'grass' },
    orchard: { icon: 'park' },
    livestock: { icon: 'fence' },
    mining: { icon: 'diamond' },
    industry: { icon: 'handyman' },
  };

  const RURAL_LAND_USE_BY_KIND = new Map(RURAL_LAND_USE_SPECS.map((s) => [s.kind, s]));

  function ruralLandUseSpec(kind: RuralLandUseKind | undefined) {
    if (!kind || kind === 'none') return null;
    return RURAL_LAND_USE_BY_KIND.get(kind) ?? null;
  }

  const BUILDING_KIND_LABELS: Readonly<Record<string, string>> = {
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

  function buildingKindLabel(kind: string): string {
    return BUILDING_KIND_LABELS[kind] ?? formatSlugLabel(kind);
  }

  function topSettlementGoods(s: Settlement, limit = 2): string[] {
    const entries = Object.entries(s.economy.production)
      .filter(([, v]) => (v ?? 0) > 0.08)
      .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
    return entries.slice(0, limit).map(([k]) => formatSlugLabel(k));
  }

  function resolveUrbanCraftOutput(
    kind: string | null,
    s: Settlement,
  ): { verb: 'Makes' | 'Sells' | 'Stores'; wares: string } | null {
    if (!kind) return null;
    const prod = s.economy.production;
    switch (kind) {
      case 'mill':
        return { verb: 'Makes', wares: 'Flour, Meal' };
      case 'bakery':
        return { verb: 'Makes', wares: 'Bread, Pastries' };
      case 'brewery':
        if ((prod.wine ?? 0) > 0.14 && (prod.wine ?? 0) >= (prod.cider ?? 0)) {
          return { verb: 'Makes', wares: 'Wine' };
        }
        if ((prod.cider ?? 0) > 0.14) {
          return { verb: 'Makes', wares: 'Cider, Ale' };
        }
        return { verb: 'Makes', wares: 'Ale, Beer' };
      case 'distillery':
        return { verb: 'Makes', wares: 'Spirits, Liquor' };
      case 'smithy':
        return { verb: 'Makes', wares: 'Tools, Ironwork' };
      case 'tannery':
        return { verb: 'Makes', wares: 'Leather, Hides' };
      case 'kiln':
        return { verb: 'Makes', wares: 'Pottery, Bricks' };
      case 'carpenter':
        return { verb: 'Makes', wares: 'Furniture, Woodwork' };
      case 'tailor':
        return {
          verb: 'Makes',
          wares: (prod.textiles ?? 0) > 0.25 ? 'Fine Cloth, Clothing' : 'Cloth, Clothing',
        };
      case 'jeweler':
        return { verb: 'Makes', wares: 'Jewelry, Cut Gems' };
      case 'general-store':
        return { verb: 'Sells', wares: 'Provisions, Everyday Goods' };
      case 'glassworks':
        return { verb: 'Makes', wares: 'Glassware, Bottles' };
      case 'stonemason':
        return { verb: 'Makes', wares: 'Cut Stone, Masonry' };
      case 'paper-mill':
        return { verb: 'Makes', wares: 'Paper, Parchment' };
      case 'scriptorium':
        return { verb: 'Makes', wares: 'Books, Manuscripts' };
      case 'manufactory': {
        const goods: string[] = [];
        if ((prod.ore ?? 0) > 0.1 || (prod.metalware ?? 0) > 0.1) goods.push('Metalwork');
        if ((prod.wool ?? 0) > 0.1 || (prod.textiles ?? 0) > 0.1) goods.push('Textiles');
        if ((prod.timber ?? 0) > 0.1) goods.push('Woodwork');
        if (goods.length < 2) goods.push('Tools', 'Hardware');
        return { verb: 'Makes', wares: goods.slice(0, 2).join(', ') };
      }
      case 'granary':
        return { verb: 'Stores', wares: 'Grain, Flour' };
      case 'warehouse': {
        const top = topSettlementGoods(s, 2);
        return { verb: 'Stores', wares: top.length > 0 ? top.join(', ') : 'Trade Goods' };
      }
      case 'dock': {
        const top = topSettlementGoods(s, 2);
        return { verb: 'Stores', wares: top.length > 0 ? `${top.join(', ')}, Cargo` : 'Maritime Cargo' };
      }
      case 'market': {
        const top = topSettlementGoods(s, 3);
        return { verb: 'Sells', wares: top.length > 0 ? top.join(', ') : 'Local Goods' };
      }
      case 'smelter':
        return { verb: 'Makes', wares: 'Metal Ingots' };
      case 'sawmill':
        return { verb: 'Makes', wares: 'Lumber, Planks' };
      case 'workshop': {
        const goods: string[] = [];
        if ((prod.wool ?? 0) > 0.12 || (prod.textiles ?? 0) > 0.12) goods.push('Cloth');
        if ((prod.timber ?? 0) > 0.12) goods.push('Woodwork');
        if ((prod.ore ?? 0) > 0.12 || (prod.metalware ?? 0) > 0.12) goods.push('Hardware');
        if ((prod.livestock ?? 0) > 0.12 || (prod.leatherwork ?? 0) > 0.12) goods.push('Leatherwork');
        if (goods.length === 0) goods.push('Tools', 'Crafts');
        return { verb: 'Makes', wares: goods.slice(0, 2).join(', ') };
      }
      case 'commercial':
        return { verb: 'Sells', wares: 'Local Goods, Provisions' };
      default:
        return null;
    }
  }

  function periUrbanIcon(kind: string, form?: string | null): string {
    const f = form?.toLowerCase() ?? '';
    if (kind === 'quarry-pit' || kind === 'salt-pan' || f.includes('mine') || f.includes('quarry') || f.includes('salt')) {
      return RURAL_CATEGORY_ICON.mining.icon;
    }
    if (kind === 'orchard') return RURAL_CATEGORY_ICON.orchard.icon;
    if (kind === 'pasture') return RURAL_CATEGORY_ICON.livestock.icon;
    if (kind === 'industrial-yard') return RURAL_CATEGORY_ICON.industry.icon;
    return RURAL_CATEGORY_ICON.agriculture.icon;
  }

  function routeTitleAndIcon(route: Route, serviceKinds?: readonly string[], express?: boolean): { icon: string | null; label: string; isAirship: boolean } {
    switch (route.medium) {
      case 'rail': {
        const goodsOnly = Boolean(serviceKinds?.length && serviceKinds.every((k) => k === 'goods'));
        return {
          icon: 'train',
          label: express ? 'Express Railway' : goodsOnly ? 'Goods Railway' : 'Railway',
          isAirship: false,
        };
      }
      case 'airship':
        return { icon: null, label: 'Airship Skyway', isAirship: true };
      case 'teleportation':
        return { icon: 'blur_circular', label: 'Teleportation Link', isAirship: false };
      case 'sea':
        return { icon: 'sailing', label: 'Sea Lane', isAirship: false };
      case 'river':
        return { icon: 'water', label: 'River Route', isAirship: false };
      default:
        return {
          icon: 'route',
          label: route.surface ? formatSlugLabel(route.surface) : 'Road',
          isAirship: false,
        };
    }
  }

  function isRouteOverlayActive(route: Route): boolean {
    switch (route.medium) {
      case 'rail':
        return store.builtTransportTech.rail && isOverlayChecked(store.activeStyle, 'trains');
      case 'airship':
        return store.builtTransportTech.airship && isOverlayChecked(store.activeStyle, 'airships');
      case 'teleportation':
        return (
          store.builtTransportTech.teleportation && isOverlayChecked(store.activeStyle, 'teleportation')
        );
      default:
        return isOverlayChecked(store.activeStyle, 'routes');
    }
  }

  type SubjectKind =
    | 'realm'
    | 'province'
    | 'municipality'
    | 'settlement'
    | 'rural-site'
    | 'peri-urban'
    | 'ward'
    | 'landmark'
    | 'building'
    | 'river'
    | 'route'
    | 'volcano'
    | 'natural-landmark'
    | 'open-ground'
    | 'water'
    | 'loading';

  type Subject = {
    kind: SubjectKind;
    icon: string | null;
    isAirship?: boolean;
    swatchHex?: string;
    title: string;
    kicker: string | null;
  };

  function settlementDominantFaithName(s: Settlement): string | null {
    const faiths = sortedSettlementFaiths(s);
    return faiths[0]?.religion.name ?? null;
  }

  function territoryNameForSeat(s: Settlement): string | null {
    const polity = s.polityId >= 0 ? (store.summary?.polities ?? []).find((p) => p.id === s.polityId) : null;
    if (polity && polity.capitalSettlementId === s.id) return polity.name;
    const prov =
      s.provinceId !== undefined ? (store.summary?.provinces ?? []).find((p) => p.id === s.provinceId) : null;
    if (prov && prov.seatSettlementId === s.id) return prov.name;
    return polity?.name ?? null;
  }

  function institutionChipLabel(inst: Institution, s: Settlement): string {
    return formatInstitutionDisplayName(inst, s, {
      religionName: settlementDominantFaithName(s),
      territoryName: territoryNameForSeat(s),
    });
  }

  function ruinChipLabel(s: Settlement): string {
    const subId = s.architecture?.substrateCultureId;
    const precursor = subId !== undefined ? (store.summary?.cultures ?? []).find((c) => c.id === subId) : undefined;
    return formatRuinDisplayName(s, precursor?.name ?? null);
  }

  const activeTerritory = $derived.by((): InspectedTerritory | null => {
    if (territory) return territory;
    if (feature?.kind === 'realm') return { kind: 'realm', id: feature.polityId };
    return null;
  });

  const territoryModel = $derived.by(() => {
    if (!activeTerritory || !store.summary) return null;
    return buildTerritoryViewModel(activeTerritory.kind, activeTerritory.id, store.summary);
  });

  const inspectedVolcano = $derived.by(() => {
    const hit = shownHit;
    if (forcedVolcanoId != null) {
      if (hit?.volcano?.id === forcedVolcanoId) return hit.volcano;
      return store.summary?.volcanoes.find((v) => v.id === forcedVolcanoId) ?? hit?.volcano ?? null;
    }
    if (hit?.volcano) {
      return hit.volcano;
    }
    return null;
  });

  function resolveSacredReligions(ids?: readonly number[], fallbackId?: number): Religion[] {
    const resolvedIds = ids && ids.length > 0 ? ids : fallbackId != null ? [fallbackId] : [];
    const rels = store.summary?.religions ?? [];
    return resolvedIds
      .map((rid) => rels.find((r) => r.id === rid))
      .filter((r): r is Religion => Boolean(r));
  }

  const inspectedNaturalLandmark = $derived.by(() => {
    const hit = shownHit;
    if (forcedNaturalLandmarkId != null) {
      const found = (store.summary?.naturalLandmarks ?? []).find((n) => n.id === forcedNaturalLandmarkId);
      if (found) return found;
    }
    if (hit?.biome === 'lake' && hit.waterbodyId != null) {
      return (
        (store.summary?.naturalLandmarks ?? []).find(
          (n) => n.kind === 'lake' && n.waterbodyId === hit.waterbodyId,
        ) ?? null
      );
    }
    return null;
  });

  const subject = $derived.by((): Subject => {
    if (activeTerritory && territoryModel) {
      const meta = TERRITORY_HEADER[activeTerritory.kind];
      return {
        kind: activeTerritory.kind,
        icon: meta.icon,
        title: territoryModel.name,
        kicker: meta.label,
      };
    }
    const hit = shownHit;
    if (!hit) {
      if (inspectedVolcano) {
        return {
          kind: 'volcano',
          icon: 'volcano',
          title: inspectedVolcano.name,
          kicker: 'Volcano',
        };
      }
      if (inspectedNaturalLandmark) {
        const nl = inspectedNaturalLandmark;
        return {
          kind: nl.kind === 'lake' ? 'water' : 'natural-landmark',
          icon: nl.kind === 'lake' ? WATER_ICON.icon : nl.kind === 'peak' ? 'landscape' : 'forest',
          swatchHex: nl.kind === 'lake' ? '#4971a4' : nl.kind === 'forest' ? '#5d985d' : undefined,
          title: nl.name,
          kicker:
            nl.kind === 'lake'
              ? nl.waterbodyKind === 'saltwater-lake'
                ? 'Saltwater Lake'
                : 'Freshwater Lake'
              : nl.kind === 'peak'
                ? 'Mountain Peak'
                : (nl.sacredReligionIds?.length ?? 0) > 0 || nl.sacredReligionId != null
                  ? 'Sacred Grove'
                  : 'Forest',
        };
      }
      return { kind: 'loading', icon: 'explore', title: 'Location details', kicker: null };
    }
    if (feature?.kind === 'realm') {
      return {
        kind: 'realm',
        icon: TERRITORY_HEADER.realm.icon,
        title: feature.name,
        kicker: 'Realm',
      };
    }
    if (feature?.kind === 'ward') {
      return {
        kind: 'ward',
        icon: 'holiday_village',
        title: feature.name,
        kicker: 'Ward',
      };
    }
    if (feature?.kind === 'landmark') {
      const s = hit.settlement;
      let landmarkTitle = feature.name;
      if (s) {
        if (feature.institutionId === 'ruin-1') {
          landmarkTitle = ruinChipLabel(s);
        } else {
          const inst = s.institutions.find((i) => i.id === feature.institutionId);
          if (inst) landmarkTitle = institutionChipLabel(inst, s);
        }
      }
      return {
        kind: 'landmark',
        icon: 'account_balance',
        title: landmarkTitle,
        kicker: 'Landmark',
      };
    }
    if (feature?.kind === 'city' && hit.settlement) {
      const tier = TIER[hit.settlement.administrativeTier];
      return {
        kind: 'settlement',
        icon: tier.icon,
        title: hit.settlement.name,
        kicker: tier.label,
      };
    }
    if (feature?.kind === 'rural-site') {
      const rs = (store.summary?.ruralSites ?? []).find((r) => r.id === feature.siteId) ?? hit.ruralSite;
      if (rs) {
        return {
          kind: 'rural-site',
          icon: RURAL_CATEGORY_ICON[rs.category].icon,
          title: rs.name,
          kicker: ruralSiteTypeLabel(rs),
        };
      }
    }
    if (forcedVolcanoId != null && inspectedVolcano) {
      return {
        kind: 'volcano',
        icon: 'volcano',
        title: inspectedVolcano.name,
        kicker: 'Volcano',
      };
    }
    if (forcedNaturalLandmarkId != null && inspectedNaturalLandmark) {
      const nl = inspectedNaturalLandmark;
      if (nl.kind === 'lake') {
        return {
          kind: 'water',
          icon: WATER_ICON.icon,
          swatchHex: BIOME_SWATCH_HEX[hit.biome] ?? '#4971a4',
          title: nl.name,
          kicker: nl.waterbodyKind === 'saltwater-lake' ? 'Saltwater Lake' : 'Freshwater Lake',
        };
      }
      return {
        kind: 'natural-landmark',
        icon: nl.kind === 'peak' ? 'landscape' : 'forest',
        swatchHex: nl.kind === 'forest' ? (BIOME_SWATCH_HEX[hit.biome] ?? '#5d985d') : undefined,
        title: nl.name,
        kicker:
          nl.kind === 'peak'
            ? 'Mountain Peak'
            : (nl.sacredReligionIds?.length ?? 0) > 0 || nl.sacredReligionId != null
              ? 'Sacred Grove'
              : 'Forest',
      };
    }
    if (hit.ruralSite) {
      return {
        kind: 'rural-site',
        icon: RURAL_CATEGORY_ICON[hit.ruralSite.category].icon,
        title: hit.ruralSite.name,
        kicker: ruralSiteTypeLabel(hit.ruralSite),
      };
    }
    if (hit.landmark) {
      const s = hit.settlement;
      let landmarkTitle = hit.landmark.localizedLabel;
      if (s) {
        if (hit.landmark.institutionId === 'ruin-1') {
          landmarkTitle = ruinChipLabel(s);
        } else {
          const inst = s.institutions.find((i) => i.id === hit.landmark?.institutionId);
          if (inst) landmarkTitle = institutionChipLabel(inst, s);
        }
      }
      return {
        kind: 'landmark',
        icon: 'account_balance',
        title: landmarkTitle,
        kicker: 'Landmark',
      };
    }
    if (hit.building) {
      return {
        kind: 'building',
        icon: 'home',
        title: buildingKindLabel(hit.building.kind),
        kicker: hit.periUrbanKind ? 'Peri-urban building' : 'Building',
      };
    }
    if (inspectedVolcano) {
      return {
        kind: 'volcano',
        icon: 'volcano',
        title: inspectedVolcano.name,
        kicker: 'Volcano',
      };
    }
    if (inspectedNaturalLandmark && inspectedNaturalLandmark.kind !== 'lake') {
      const nl = inspectedNaturalLandmark;
      return {
        kind: 'natural-landmark',
        icon: nl.kind === 'peak' ? 'landscape' : 'forest',
        swatchHex: nl.kind === 'forest' ? (BIOME_SWATCH_HEX[hit.biome] ?? '#5d985d') : undefined,
        title: nl.name,
        kicker:
          nl.kind === 'peak'
            ? 'Mountain Peak'
            : (nl.sacredReligionIds?.length ?? 0) > 0 || nl.sacredReligionId != null
              ? 'Sacred Grove'
              : 'Forest',
      };
    }
    if (hit.river) {
      return {
        kind: 'river',
        icon: 'water',
        title: hit.river.name,
        kicker: 'River',
      };
    }
    if (hit.periUrbanKind) {
      return {
        kind: 'peri-urban',
        icon: periUrbanIcon(hit.periUrbanKind, hit.periUrbanForm),
        title: hit.periUrbanLabel ?? formatSlugLabel(hit.periUrbanKind),
        kicker: hit.periUrbanForm ?? formatSlugLabel(hit.periUrbanKind),
      };
    }
    if (hit.route && isRouteOverlayActive(hit.route)) {
      const rt = routeTitleAndIcon(hit.route, hit.routeServiceKinds, hit.routeHasExpress);
      return {
        kind: 'route',
        icon: rt.icon,
        isAirship: rt.isAirship,
        title: rt.label,
        kicker: 'Route',
      };
    }
    if (hit.settlement) {
      const tier = TIER[hit.settlement.administrativeTier];
      return {
        kind: 'settlement',
        icon: tier.icon,
        title: hit.settlement.name,
        kicker: tier.label,
      };
    }
    if (hit.biome === 'ocean' || hit.biome === 'lake' || inspectedNaturalLandmark?.kind === 'lake') {
      const waterKindLabel =
        hit.waterbodyKind === 'saltwater-lake'
          ? 'Saltwater Lake'
          : hit.waterbodyKind === 'freshwater-lake' || hit.biome === 'lake' || inspectedNaturalLandmark?.kind === 'lake'
            ? 'Freshwater Lake'
            : 'Ocean';
      const lakeName =
        inspectedNaturalLandmark?.kind === 'lake'
          ? inspectedNaturalLandmark.name
          : hit.waterbodyId != null
            ? store.summary?.lakeNames?.[hit.waterbodyId] ?? null
            : null;
      return {
        kind: 'water',
        icon: WATER_ICON.icon,
        swatchHex: BIOME_SWATCH_HEX[hit.biome] ?? '#4971a4',
        title: lakeName ?? waterKindLabel,
        kicker: waterKindLabel,
      };
    }
    const biomeLabel = formatSlugLabel(hit.biome);
    return {
      kind: 'open-ground',
      icon: GROUND_ICON.icon,
      swatchHex: BIOME_SWATCH_HEX[hit.biome] ?? '#888888',
      title: biomeLabel,
      kicker: biomeLabel,
    };
  });

  let bodyEl: HTMLElement | undefined = $state();
  $effect(() => {
    void subject.title;
    void subject.kind;
    if (bodyEl) bodyEl.scrollTop = 0;
  });

  function navigateBreadcrumb(target: BreadcrumbItem['target']): void {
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
  }

  const worldProsperity = $derived((store.summary?.settlements ?? []).map((t) => t.economy.prosperity));

  function resolveParents(hit: HitTestResult, settlement: Settlement | null) {
    const summary = store.summary;
    const polities = summary?.polities ?? [];
    const provinces = summary?.provinces ?? [];
    const municipalities = summary?.municipalities ?? [];
    const pid = settlement?.polityId ?? hit.polity?.id ?? null;
    const provId = settlement?.provinceId ?? hit.province?.id ?? null;
    const muniId = settlement?.municipalityId ?? hit.municipality?.id ?? null;
    return {
      polity: pid != null ? (polities.find((p) => p.id === pid) ?? hit.polity) : hit.polity,
      province:
        provId != null ? (provinces.find((p) => p.id === provId) ?? hit.province) : hit.province,
      municipality:
        muniId != null
          ? (municipalities.find((m) => m.id === muniId) ?? hit.municipality)
          : hit.municipality,
    };
  }

  const resolvedWard = $derived.by(() => {
    const hit = shownHit;
    if (!hit) return null;
    if (hit.ward) return hit.ward;
    if (feature?.kind === 'ward' && hit.settlement) {
      const sw = hit.settlement.wards.find((w) => w.id === feature.wardId);
      if (sw) {
        return {
          id: sw.id,
          name: sw.name,
          landUse: sw.landUse,
          wealth: sw.wealth,
          density: sw.density,
          cultureTag: sw.cultureTag,
          cultureId: sw.cultureId,
        };
      }
    }
    if (hit.building && hit.settlement) {
      const sw = hit.settlement.wards.find((w) => w.id === hit.building!.wardId);
      if (sw) {
        return {
          id: sw.id,
          name: sw.name,
          landUse: sw.landUse,
          wealth: sw.wealth,
          density: sw.density,
          cultureTag: sw.cultureTag,
          cultureId: sw.cultureId,
        };
      }
    }
    return null;
  });

  const resolvedLandmark = $derived.by(() => {
    const hit = shownHit;
    if (!hit) return null;
    if (hit.landmark) return hit.landmark;
    if (feature?.kind === 'landmark' && hit.settlement) {
      const inst = hit.settlement.institutions.find((i) => i.id === feature.institutionId);
      if (inst) {
        return {
          institutionId: inst.id,
          kind: inst.kind,
          localizedLabel: feature.name,
          scale: inst.scale,
          ruined: false,
        };
      }
      if (feature.institutionId === 'ruin-1') {
        return {
          institutionId: 'ruin-1',
          kind: feature.landmarkKind,
          localizedLabel: feature.name,
          scale: 'major' as const,
          ruined: true,
        };
      }
    }
    return null;
  });

  const streetReligion = $derived.by(() => {
    const hit = shownHit;
    if (!hit?.settlement || (subject.kind !== 'landmark' && subject.kind !== 'building')) {
      return null;
    }
    const institutionId =
      feature?.kind === 'landmark' ? feature.institutionId : (hit.landmark?.institutionId ?? null);
    const landmarkKind =
      feature?.kind === 'landmark' ? feature.landmarkKind : (hit.landmark?.kind ?? null);
    return resolveStreetBuildingReligion(hit.settlement, store.summary?.religions ?? [], {
      institutionId,
      landmarkKind,
      buildingKind: !institutionId ? (hit.building?.kind ?? null) : null,
      wardId: hit.building?.wardId ?? resolvedWard?.id ?? null,
    });
  });

  function sortedSettlementFaiths(s: Settlement): Array<{ religion: Religion; share: number }> {
    const list = store.summary?.religions ?? [];
    if (list.length === 0) return [];
    const byId = new Map(list.map((r) => [r.id, r]));
    return Object.entries(s.religionShares)
      .map(([k, share]) => ({ religion: byId.get(Number(k)), share }))
      .filter((x): x is { religion: Religion; share: number } => Boolean(x.religion && x.share > 0))
      .sort((a, b) => b.share - a.share || a.religion.id - b.religion.id);
  }

  function sortedSettlementLanguages(s: Settlement): Array<{ language: Language; share: number }> {
    const list = store.summary?.languages ?? [];
    if (list.length === 0 || !s.languageShares) return [];
    const byId = new Map(list.map((l) => [l.id, l]));
    return Object.entries(s.languageShares)
      .map(([k, share]) => ({ language: byId.get(Number(k)), share }))
      .filter((x): x is { language: Language; share: number } => Boolean(x.language && x.share > 0))
      .sort((a, b) => b.share - a.share || a.language.id - b.language.id);
  }

  function sortedSettlementCultures(s: Settlement): Array<{ culture: Culture; share: number }> {
    const list = store.summary?.cultures ?? [];
    if (list.length === 0) return [];
    const byId = new Map(list.map((c) => [c.id, c]));
    const entries = Object.entries(s.cultureShares ?? {})
      .map(([k, share]) => ({ culture: byId.get(Number(k)), share }))
      .filter(
        (x): x is { culture: Culture; share: number } =>
          Boolean(x.culture && isLivingCulture(x.culture) && x.share > 0),
      )
      .sort((a, b) => b.share - a.share || a.culture.id - b.culture.id);
    if (entries.length > 0) return entries;
    const primary = byId.get(s.cultureId);
    return primary && isLivingCulture(primary) ? [{ culture: primary, share: 1 }] : [];
  }

  const FIGURE_LABEL: Record<SacredFigureKind, string> = {
    deity: 'Deity',
    patron: 'Patron',
    spirit: 'Spirit',
    ancestor: 'Ancestor',
    master: 'Founder',
    chorus: 'Chorus',
    covenant: 'Covenant',
  };

  function liturgicalLanguageFor(r: Religion): Language | null {
    if (r.liturgicalLanguageId == null) return null;
    return (store.summary?.languages ?? []).find((l) => l.id === r.liturgicalLanguageId) ?? null;
  }

  function holyStatusFor(s: Settlement): { role: string; religion: Religion } | null {
    const list = store.summary?.religions ?? [];
    for (const r of list) {
      if (r.centerSettlementId === s.id) {
        return {
          role: r.form === 'patron' ? "Patron's Seat" : r.form === 'mystery' ? 'Covenant Seat' : 'Founding Seat',
          religion: r,
        };
      }
    }
    for (const r of list) {
      if (r.holySiteSettlementIds?.includes(s.id)) {
        return { role: 'Holy See', religion: r };
      }
    }
    return null;
  }

  function streetHolyRole(rel: Religion, s: Settlement): string | null {
    if (rel.centerSettlementId === s.id) {
      return rel.form === 'patron' ? "Patron's Seat" : rel.form === 'mystery' ? 'Covenant Seat' : 'Founding Seat';
    }
    if (rel.holySiteSettlementIds?.includes(s.id)) {
      return 'Holy See';
    }
    return null;
  }

  const FEATURED_INSTITUTION_KINDS = new Set<string>([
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

  function prioritizeInstitutions(list: readonly Institution[]): Institution[] {
    const scaleRank: Record<string, number> = {
      monumental: 4,
      major: 3,
      standard: 2,
      minor: 1,
    };
    return [...list].sort((a, b) => {
      const aFeat = FEATURED_INSTITUTION_KINDS.has(a.kind) ? 1 : 0;
      const bFeat = FEATURED_INSTITUTION_KINDS.has(b.kind) ? 1 : 0;
      if (aFeat !== bFeat) return bFeat - aFeat;
      return (scaleRank[b.scale] ?? 0) - (scaleRank[a.scale] ?? 0);
    });
  }

  function formatPhysicalForm(s: Settlement): string {
    const parts: string[] = [formatSlugLabel(s.physicalForm.wallTopology)];
    if (s.physicalForm.terrainFeatures.length > 0) {
      parts.push(s.physicalForm.terrainFeatures.map(formatSlugLabel).join(', '));
    }
    const water = s.physicalForm.waterFeatures ?? [];
    if (water.length > 0) {
      parts.push(water.map(formatSlugLabel).join(', '));
    }
    return parts.join(' · ');
  }

  function formatRiverMouth(meta: NonNullable<HitTestResult['riverMeta']>): string {
    switch (meta.mouthKind) {
      case 'freshwater-lake':
        return 'Freshwater Lake';
      case 'saltwater-lake':
        return 'Saltwater Lake';
      case 'confluence':
        return meta.confluenceRiverName ? `Confluence (${meta.confluenceRiverName})` : 'Confluence';
      default:
        return 'Ocean';
    }
  }
</script>

<aside
  bind:this={el}
  popover="manual"
  class="studio-panel inspector-card"
  class:clear-badge={clearBadge}
  class:repositioned
  class:dragging
  style:left={customPos ? `${customPos.left}px` : undefined}
  style:top={customPos ? `${customPos.top}px` : undefined}
  data-testid="feature-inspector"
  data-repositioned={repositioned ? 'true' : 'false'}
  aria-labelledby="inspector-title"
  onkeydown={handleAsideKeyDown}
>
{#snippet sacredReligionsBlock(rels: Religion[])}
  {#if rels.length > 0}
    <div class="street-religion-section" data-testid="inspector-natural-sacred">
      {#each rels as rel (rel.id)}
        <div class="street-religion-row">
          <span class="material-symbols-outlined holy-icon" aria-hidden="true">flare</span>
          <span class="faith-dot" style:background={rel.colorHex} aria-hidden="true"></span>
          <span class="faith-name">{rel.name}</span>
          <span class="holy-role">Sacred Site</span>
        </div>
      {/each}
    </div>
  {/if}
{/snippet}
{#snippet streetReligionBlock(rel: { label: string; religion: Religion | null }, s: Settlement)}
  {@const religion = rel.religion}
  {@const role = religion ? streetHolyRole(religion, s) : null}
  {@const supreme = religion?.deities[0]}
  {@const litLang = religion ? liturgicalLanguageFor(religion) : null}
  <div class="street-religion-section" data-testid="inspector-building-religion" aria-label="Religion">
    <div class="street-religion-row">
      <span class="material-symbols-outlined holy-icon" aria-hidden="true">flare</span>
      {#if religion}
        <span class="faith-dot" style:background={religion.colorHex} aria-hidden="true"></span>
      {/if}
      <span class="faith-name">{rel.label}</span>
      {#if role}
        <span class="holy-role">{role}</span>
      {/if}
    </div>
    {#if religion && (supreme || religion.tenets.length > 0 || (litLang && !s.languageShares?.[litLang.id]))}
      <dl class="religion-facts" data-testid="inspector-building-religion-details">
        {#if supreme}
          <div>
            <dt>{FIGURE_LABEL[supreme.kind]}</dt>
            <dd>{supreme.name}{supreme.epithet ? `, ${supreme.epithet}` : ''}</dd>
          </div>
        {/if}
        {#if religion.tenets.length > 0}
          <div>
            <dt>Tenets</dt>
            <dd>{religion.tenets.join(', ')}</dd>
          </div>
        {/if}
        {#if litLang && !s.languageShares?.[litLang.id]}
          <div data-testid="inspector-liturgical-language">
            <dt>Liturgical</dt>
            <dd>{litLang.name}</dd>
          </div>
        {/if}
      </dl>
    {/if}
  </div>
{/snippet}
  <header class="inspector-head" class:draggable={dragReady}>
    {#if subject.isAirship}
      <span data-testid="inspector-kind" data-kind={subject.kicker} title={subject.kicker}>
        <AirshipIcon class="head-icon" />
      </span>
    {:else if subject.icon}
      <span
        class="material-symbols-outlined head-icon"
        title={subject.kicker}
        aria-hidden="true"
        data-testid="inspector-kind"
        data-kind={subject.kicker}
      >
        {subject.icon}
      </span>
    {/if}
    <h2 id="inspector-title" class="head-title">
      {#if subject.swatchHex}
        <span class="terrain-dot" style:background={subject.swatchHex} aria-hidden="true"></span>
      {/if}
      <span data-testid="inspector-title">{subject.title}</span>{#if subject.kicker && subject.kicker !== subject.title}<span class="visually-hidden">, {subject.kicker}</span>{/if}
    </h2>
  </header>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    bind:this={bodyEl}
    class="inspector-body studio-scroller"
    data-testid="inspector-body"
    role="region"
    aria-labelledby="inspector-title"
    tabindex="0"
  >
    {#if (subject.kind === 'realm' || subject.kind === 'province' || subject.kind === 'municipality') && territoryModel}
      <TerritoryInspectorBody {store} model={territoryModel} onNavigateBreadcrumb={navigateBreadcrumb} />
    {:else if subject.kind === 'volcano' && inspectedVolcano}
      {@const v = inspectedVolcano}
      {@const isActive = v.activity === 'active'}
      {@const crumbs = shownHit ? buildBreadcrumbs(resolveParents(shownHit, null)) : []}
      {@const act = isActive ? 'Active' : 'Dormant'}
      {@const sacredRels = resolveSacredReligions(store.summary?.volcanoSacredReligionIds?.[v.id])}
      {#if shownHit}
        <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} unclaimedFallback={true} />
      {/if}
      <div class="volcano-body tabular" data-testid="inspector-volcano">
        <div class="fact-row">
          <span class="metric-item">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">volcano</span>
            <span>{act} {formatSlugLabel(v.kind)}</span>
          </span>
          <span class="metric-item" title="Summit elevation">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">elevation</span>
            <span class="visually-hidden">Summit: </span>
            <span>{formatElevation(v.elevationMeters, store.distanceUnit)}</span>
          </span>
        </div>
        {@render sacredReligionsBlock(sacredRels)}
      </div>
      {#if shownHit}
        <InspectorTerrainFooter
          biome={shownHit.biome}
          showBiomeRow={true}
          elevationMeters={shownHit.elevationMeters}
          tempMeanC={shownHit.tempMeanC}
          precipMm={shownHit.precipMm}
          seismicHazard={shownHit.seismicHazard}
          distanceUnit={store.distanceUnit}
          tempUnit={store.tempUnit}
        />
      {/if}
    {:else if subject.kind === 'natural-landmark' && inspectedNaturalLandmark}
      {@const nl = inspectedNaturalLandmark}
      {@const sacredRels = resolveSacredReligions(nl.sacredReligionIds, nl.sacredReligionId)}
      {@const crumbs = shownHit ? buildBreadcrumbs(resolveParents(shownHit, null)) : []}
      {#if shownHit}
        <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} unclaimedFallback={true} />
      {/if}
      {#if nl.elevationMeters != null || nl.areaKm2 != null || sacredRels.length > 0}
        <div class="volcano-body tabular" data-testid="inspector-natural-landmark">
          {#if nl.elevationMeters != null || nl.areaKm2 != null}
            <div class="fact-row">
              {#if nl.elevationMeters != null}
                <span class="metric-item" title="Summit elevation">
                  <span class="material-symbols-outlined metric-icon" aria-hidden="true">elevation</span>
                  <span class="visually-hidden">Summit: </span>
                  <span>{formatElevation(nl.elevationMeters, store.distanceUnit)}</span>
                </span>
              {/if}
              {#if nl.areaKm2 != null}
                {@const areaVal = Math.round(nl.areaKm2 * (store.distanceUnit === 'imperial' ? 0.386102 : 1))}
                <span class="metric-item" title="Area" data-testid="inspector-natural-area">
                  <span class="material-symbols-outlined metric-icon" aria-hidden="true">grid_view</span>
                  <span class="visually-hidden">Area: </span>
                  <span>~{areaVal.toLocaleString('en-US')} {store.distanceUnit === 'imperial' ? 'sq mi' : 'km²'}</span>
                </span>
              {/if}
            </div>
          {/if}
          {@render sacredReligionsBlock(sacredRels)}
        </div>
      {/if}
      {#if shownHit}
        <InspectorTerrainFooter
          biome={shownHit.biome}
          showBiomeRow={nl.kind === 'peak'}
          elevationMeters={shownHit.elevationMeters}
          tempMeanC={shownHit.tempMeanC}
          precipMm={shownHit.precipMm}
          seismicHazard={shownHit.seismicHazard}
          distanceUnit={store.distanceUnit}
          tempUnit={store.tempUnit}
        />
      {/if}
    {:else if subject.kind === 'water'}
      {@const sacredRels = resolveSacredReligions(
        inspectedNaturalLandmark?.sacredReligionIds,
        inspectedNaturalLandmark?.sacredReligionId,
      )}
      {#if shownHit && (shownHit.biome === 'lake' || inspectedNaturalLandmark?.kind === 'lake')}
        {@const crumbs = buildBreadcrumbs(resolveParents(shownHit, null))}
        {#if crumbs.length > 0}
          <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} unclaimedFallback={false} />
        {/if}
      {/if}
      {#if inspectedNaturalLandmark?.areaKm2 != null || sacredRels.length > 0}
        <div class="volcano-body tabular" data-testid="inspector-natural-area">
          {#if inspectedNaturalLandmark?.areaKm2 != null}
            {@const lakeAreaVal = Math.round(
              inspectedNaturalLandmark.areaKm2 * (store.distanceUnit === 'imperial' ? 0.386102 : 1),
            )}
            <div class="fact-row">
              <span class="metric-item" title="Area">
                <span class="material-symbols-outlined metric-icon" aria-hidden="true">grid_view</span>
                <span class="visually-hidden">Area: </span>
                <span>~{lakeAreaVal.toLocaleString('en-US')} {store.distanceUnit === 'imperial' ? 'sq mi' : 'km²'}</span>
              </span>
            </div>
          {/if}
          {@render sacredReligionsBlock(sacredRels)}
        </div>
      {/if}
      {#if shownHit}
        <InspectorTerrainFooter
          biome={shownHit.biome}
          showBiomeRow={false}
          isDepth={shownHit.biome === 'ocean'}
          elevationMeters={shownHit.elevationMeters}
          tempMeanC={shownHit.tempMeanC}
          precipMm={shownHit.precipMm}
          seismicHazard={shownHit.seismicHazard}
          distanceUnit={store.distanceUnit}
          tempUnit={store.tempUnit}
        />
      {/if}
    {:else if !shownHit}
      <div class="loading-telemetry" role="status">Loading…</div>
    {:else if subject.kind === 'settlement' && shownHit.settlement}
      {@const s = shownHit.settlement}
      {@const parents = resolveParents(shownHit, s)}
      {@const crumbs = buildBreadcrumbs(parents)}
      {@const faiths = sortedSettlementFaiths(s)}
      {@const langs = sortedSettlementLanguages(s)}
      {@const townCultures = sortedSettlementCultures(s)}
      {@const scale = resolveSettlementScaleBand(s.population)}
      {@const bucket = wealthBucket(s.economy.prosperity, worldProsperity)}
      {@const character = townCharacter(s.economy.sectors, scale)}
      {@const trade = townTrade(s.economy.surplusDeficit)}
      {@const maxShare = Math.max(0.01, ...STRATA_ORDER.map((st) => s.economy.wealthShares[st.id] ?? 0))}
      {@const holyStatus = holyStatusFor(s)}
      {@const institutions = prioritizeInstitutions(s.institutions)}
      {#if crumbs.length > 0}
        <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} />
      {/if}
      <div class="settlement-card tabular" data-testid="inspector-settlement">

        <div class="fact-row">
          <span class="metric-item" title="Population">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">groups</span>
            <span class="visually-hidden">Population: </span>
            <span>{s.population.toLocaleString('en-US')}</span>
          </span>
          <span class="metric-item" data-testid="settlement-culture-style" title="Architectural style">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">architecture</span>
            <span class="visually-hidden">Architecture: </span>
            <span data-testid="settlement-architecture">
              {s.architecture
                ? formatArchitectureHeritage(s.architecture, store.summary?.cultures ?? [])
                : 'Vernacular'}
            </span>
          </span>
        </div>

        <section class="figure-block" data-testid="inspector-wealth" aria-labelledby="inspector-wealth-label">
          <h3 class="figure-title" id="inspector-wealth-label">
            <span data-testid="inspector-character">{townSummary(bucket, character)}</span>
          </h3>
          <ol class="strata">
            {#each STRATA_ORDER as stratum (stratum.id)}
              {@const share = s.economy.wealthShares[stratum.id] ?? 0}
              <li>
                <span class="stratum-plot">
                  <span class="stratum-share">{Math.round(share * 100)}%</span>
                  <span
                    class="stratum-bar ws-{stratum.id}"
                    style:height="{Math.max(0.25, (share / maxShare) * 3.5).toFixed(3)}rem"
                  ></span>
                </span>
                <span class="stratum-label">{stratum.label}</span>
              </li>
            {/each}
          </ol>
          {#if trade.sells.length > 0 || trade.buys.length > 0}
            <dl class="trade-lines" data-testid="inspector-trade">
              {#if trade.sells.length > 0}
                <div><dt>Sells</dt><dd>{trade.sells.map(formatSlugLabel).join(', ')}</dd></div>
              {/if}
              {#if trade.buys.length > 0}
                <div><dt>Buys</dt><dd>{trade.buys.map(formatSlugLabel).join(', ')}</dd></div>
              {/if}
            </dl>
          {/if}
        </section>

        {#if faiths.length > 0}
          <section class="faith-block" data-testid="inspector-religions" aria-labelledby="inspector-religions-heading">
            <h3 class="block-heading" id="inspector-religions-heading">
              <span class="material-symbols-outlined" aria-hidden="true">flare</span>
              <span>Religions</span>
            </h3>
            {#if holyStatus}
              {@const supreme = holyStatus.religion.deities[0]}
              {@const litLang = liturgicalLanguageFor(holyStatus.religion)}
              <div class="holy-callout" data-testid="inspector-holy-site">
                <div class="holy-head">
                  <span class="material-symbols-outlined holy-icon" aria-hidden="true">flare</span>
                  <span class="holy-role">{holyStatus.role}</span>
                  <span class="faith-dot" style:background={holyStatus.religion.colorHex} aria-hidden="true"></span>
                  <span class="faith-name">{holyStatus.religion.name}</span>
                </div>
                <dl class="religion-facts">
                  {#if supreme}
                    <div>
                      <dt>{FIGURE_LABEL[supreme.kind]}</dt>
                      <dd>{supreme.name}{supreme.epithet ? `, ${supreme.epithet}` : ''}</dd>
                    </div>
                  {/if}
                  {#if holyStatus.religion.tenets.length > 0}
                    <div>
                      <dt>Tenets</dt>
                      <dd>{holyStatus.religion.tenets.join(', ')}</dd>
                    </div>
                  {/if}
                  {#if litLang}
                    <div data-testid="inspector-liturgical-language">
                      <dt>Liturgical</dt>
                      <dd>{litLang.name}</dd>
                    </div>
                  {/if}
                </dl>
              </div>
            {/if}
            <div class="faith-bar" aria-hidden="true">
              {#each faiths as f (f.religion.id)}
                <span
                  class="faith-bar-seg"
                  style:flex-grow={f.share}
                  style:background={f.religion.colorHex}
                  title="{f.religion.name}: {Math.round(f.share * 100)}%"
                ></span>
              {/each}
            </div>
            <ul class="faith-list">
              {#each faiths as f (f.religion.id)}
                {@const pct = Math.round(f.share * 100)}
                {#if pct >= 1}
                  <li class="faith-row">
                    <span class="faith-dot" style:background={f.religion.colorHex} aria-hidden="true"></span>
                    <span class="faith-name">{f.religion.name}</span>
                    <span class="faith-share">{pct}%</span>
                  </li>
                {/if}
              {/each}
            </ul>
          </section>
        {/if}

        {#if langs.length > 0}
          <section class="faith-block" data-testid="inspector-languages" aria-labelledby="inspector-languages-heading">
            <h3 class="block-heading" id="inspector-languages-heading">
              <span class="material-symbols-outlined" aria-hidden="true">translate</span>
              <span>Languages</span>
            </h3>
            <div class="faith-bar" aria-hidden="true">
              {#each langs as entry (entry.language.id)}
                <span
                  class="faith-bar-seg"
                  style:flex-grow={entry.share}
                  style:background={entry.language.colorHex}
                  title="{entry.language.name}: {Math.round(entry.share * 100)}%"
                ></span>
              {/each}
            </div>
            <ul class="faith-list">
              {#each langs as entry (entry.language.id)}
                {@const pct = Math.round(entry.share * 100)}
                {@const langMeta = formatLanguageMeta(entry.language, store.summary?.languages ?? [])}
                {#if pct >= 1}
                  <li class="faith-row">
                    <span class="faith-dot" style:background={entry.language.colorHex} aria-hidden="true"></span>
                    <span class="faith-name">{entry.language.name}</span>
                    {#if langMeta}
                      <span class="faith-meta">{langMeta}</span>
                    {/if}
                    <span class="faith-share">{pct}%</span>
                  </li>
                {/if}
              {/each}
            </ul>
          </section>
        {/if}

        {#if townCultures.length > 0}
          <section class="faith-block" data-testid="inspector-cultures" aria-labelledby="inspector-cultures-heading">
            <h3 class="block-heading" id="inspector-cultures-heading">
              <span class="material-symbols-outlined" aria-hidden="true">diversity_2</span>
              <span>Cultures</span>
            </h3>
            <div class="faith-bar" aria-hidden="true">
              {#each townCultures as entry (entry.culture.id)}
                <span
                  class="faith-bar-seg"
                  style:flex-grow={entry.share}
                  style:background={entry.culture.colorHex}
                  title="{entry.culture.name}: {Math.round(entry.share * 100)}%"
                ></span>
              {/each}
            </div>
            <ul class="faith-list">
              {#each townCultures as entry (entry.culture.id)}
                {@const pct = Math.round(entry.share * 100)}
                {#if pct >= 1}
                  <li class="faith-row">
                    <span class="faith-swatch" style:background={entry.culture.colorHex} aria-hidden="true"></span>
                    <span class="faith-name">{entry.culture.name}</span>
                    <span class="faith-share">{pct}%</span>
                  </li>
                {/if}
              {/each}
            </ul>
          </section>
        {/if}

        <div class="form-line" data-testid="settlement-physical-form">{formatPhysicalForm(s)}</div>

        {#if s.wards.length > 0}
          <div class="compact-group">
            <span id="inspector-wards-label" class="material-symbols-outlined group-label" title="Wards" aria-label="Wards">
              holiday_village
            </span>
            <ul class="item-chips" aria-labelledby="inspector-wards-label" data-testid="inspector-wards">
              {#each s.wards as ward (ward.id)}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    onmouseenter={() => onHoverWard?.({ settlementId: s.id, wardId: ward.id })}
                    onmouseleave={() => onHoverWard?.(null)}
                    onfocus={() => onHoverWard?.({ settlementId: s.id, wardId: ward.id })}
                    onblur={() => onHoverWard?.(null)}
                    onclick={() => store.goToCityItem(s.id, { kind: 'ward', wardId: ward.id })}
                  >
                    {ward.name} <span class="chip-note">· {formatSlugLabel(ward.landUse)}</span>
                  </button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}

        {#if institutions.length > 0 || s.architecture?.layeringMode === 'reoccupied-ruin'}
          <div class="compact-group">
            <span
              id="inspector-institutions-label"
              class="material-symbols-outlined group-label"
              title="Institutions"
              aria-label="Institutions"
            >
              account_balance
            </span>
            <ul class="item-chips" aria-labelledby="inspector-institutions-label" data-testid="inspector-institutions">
              {#each institutions as inst (inst.id)}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    onclick={() =>
                      store.goToCityItem(s.id, {
                        kind: 'landmark',
                        institutionId: inst.id,
                        wardId: inst.anchoredWardId,
                      })}
                  >
                    {institutionChipLabel(inst, s)}
                  </button>
                </li>
              {/each}
              {#if s.architecture?.layeringMode === 'reoccupied-ruin'}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    data-testid="settlement-ruin-jump"
                    onclick={() =>
                      store.goToCityItem(s.id, { kind: 'landmark', institutionId: 'ruin-1' })}
                  >
                    {ruinChipLabel(s)}
                  </button>
                </li>
              {/if}
            </ul>
          </div>
        {/if}
      </div>
      <InspectorTerrainFooter
        biome={shownHit.biome}
        showBiomeRow={true}
        elevationMeters={shownHit.elevationMeters}
        tempMeanC={shownHit.tempMeanC}
        precipMm={shownHit.precipMm}
        seismicHazard={shownHit.seismicHazard}
        distanceUnit={store.distanceUnit}
        tempUnit={store.tempUnit}
      />
    {:else if subject.kind === 'ward' && shownHit.settlement && resolvedWard}
      {@const s = shownHit.settlement}
      {@const parents = resolveParents(shownHit, s)}
      {@const crumbs = buildBreadcrumbs({ ...parents, settlement: { id: s.id, name: s.name } })}
      {@const wardInsts = prioritizeInstitutions(
        s.institutions.filter((i) => i.anchoredWardId === resolvedWard.id),
      )}
      <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} />
      <div class="street-focus-block" data-testid="inspector-street-focus">
        <div class="fact-row">
          <span class="metric-item" title="Land use">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">category</span>
            <span class="visually-hidden">Land use: </span>
            <span>{formatSlugLabel(resolvedWard.landUse)}</span>
          </span>
          <span class="metric-item" title="Wealth">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">toll</span>
            <span class="visually-hidden">Wealth: </span>
            <span>{formatSlugLabel(resolvedWard.wealth)}</span>
          </span>
          <span class="metric-item" title="Density">
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">groups</span>
            <span class="visually-hidden">Density: </span>
            <span>{formatSlugLabel(resolvedWard.density)}</span>
          </span>
          {#if resolvedWard.cultureTag}
            <span
              class="metric-item"
              data-testid="inspector-ward-culture-tag"
              title="Cultural heritage"
            >
              <span class="material-symbols-outlined metric-icon" aria-hidden="true">diversity_2</span>
              <span class="visually-hidden">Heritage: </span>
              <span>
                {formatWardCultureTag(
                  resolvedWard.cultureTag,
                  resolvedWard.cultureId,
                  store.summary?.cultures ?? [],
                )}
              </span>
            </span>
          {/if}
        </div>
        {#if wardInsts.length > 0}
          <div class="compact-group">
            <span
              id="inspector-institutions-label"
              class="material-symbols-outlined group-label"
              title="Institutions"
              aria-label="Institutions"
            >
              account_balance
            </span>
            <ul class="item-chips" aria-labelledby="inspector-institutions-label" data-testid="inspector-institutions">
              {#each wardInsts as inst (inst.id)}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    onclick={() =>
                      store.goToCityItem(s.id, {
                        kind: 'landmark',
                        institutionId: inst.id,
                        wardId: inst.anchoredWardId,
                      })}
                  >
                    {institutionChipLabel(inst, s)}
                  </button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      </div>
    {:else if subject.kind === 'landmark' && shownHit.settlement && resolvedLandmark}
      {@const s = shownHit.settlement}
      {@const arch = s.architecture}
      {@const parents = resolveParents(shownHit, s)}
      {@const crumbs = buildBreadcrumbs({
        ...parents,
        settlement: { id: s.id, name: s.name },
        ward: resolvedWard ? { id: resolvedWard.id, name: resolvedWard.name } : null,
      })}
      {@const precursor =
        arch?.substrateCultureId !== undefined
          ? (store.summary?.cultures ?? []).find((c) => c.id === arch.substrateCultureId)
          : undefined}
      {@const rawWardObj = resolvedWard ? s.wards.find((w) => w.id === resolvedWard.id) : undefined}
      {@const archLabel = !arch
        ? 'Vernacular'
        : resolvedLandmark.ruined
          ? (arch.substrateStyle ? formatStyleLabel(arch.substrateStyle) : formatArchitectureHeritage(arch, store.summary?.cultures ?? []))
          : formatStyleLabel(resolveLandmarkPalimpsestStyle(arch, resolvedLandmark.kind, rawWardObj))}
      {@const landmarkCraft = resolveUrbanCraftOutput(resolvedLandmark.kind, s)}
      <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} />
      <div class="street-focus-block" data-testid="inspector-street-focus">
        {#if resolvedLandmark.ruined}
          <div class="ruin-pill" data-testid="inspector-ruin-badge">
            Ancient Ruin{precursor ? ` · ${precursor.name}` : ''}
          </div>
        {/if}
        {#if landmarkCraft}
          <div class="fact-row" data-testid="inspector-craft-output">
            <span class="metric-item" title={landmarkCraft.verb}>
              {#if landmarkCraft.verb === 'Sells'}
                <span class="material-symbols-outlined metric-icon" aria-hidden="true">storefront</span>
              {:else if landmarkCraft.verb === 'Stores'}
                <span class="material-symbols-outlined metric-icon" aria-hidden="true">inventory_2</span>
              {:else}
                <span class="material-symbols-outlined metric-icon" aria-hidden="true">handyman</span>
              {/if}
              <span>{landmarkCraft.verb}: {landmarkCraft.wares}</span>
            </span>
          </div>
        {/if}
        <dl class="kv-grid">
          <div>
            <dt>Scale</dt>
            <dd>{formatSlugLabel(resolvedLandmark.scale)}</dd>
          </div>
          <div>
            <dt>Architecture</dt>
            <dd>{archLabel}</dd>
          </div>
        </dl>
        {#if streetReligion}
          {@render streetReligionBlock(streetReligion, s)}
        {/if}
      </div>
    {:else if subject.kind === 'rural-site'}
      {@const rs = feature?.kind === 'rural-site'
        ? ((store.summary?.ruralSites ?? []).find((r) => r.id === feature.siteId) ?? shownHit.ruralSite)
        : shownHit.ruralSite}
      {@const crumbs = buildBreadcrumbs(resolveParents(shownHit, null))}
      {#if crumbs.length > 0}
        <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} />
      {/if}
      {#if rs}
        <div class="rural-site-card" data-testid="inspector-rural-site">
          {#if shownHit.building}
            <div class="fact-row">
              <span class="metric-item" title="Structure">
                <span class="material-symbols-outlined metric-icon" aria-hidden="true">home</span>
                <span>{buildingKindLabel(shownHit.building.kind)}</span>
              </span>
            </div>
          {/if}
          <dl class="fact-list">
            {#if shownHit.periUrbanLabel}
              <div>
                <dt>Parcel</dt>
                <dd>{shownHit.periUrbanLabel}</dd>
              </div>
            {/if}
            <div>
              <dt>Produces</dt>
              <dd>{rs.specialty}</dd>
            </div>
          </dl>
        </div>
      {/if}
      <InspectorTerrainFooter
        biome={shownHit.biome}
        showBiomeRow={true}
        elevationMeters={shownHit.elevationMeters}
        tempMeanC={shownHit.tempMeanC}
        precipMm={shownHit.precipMm}
        seismicHazard={shownHit.seismicHazard}
        distanceUnit={store.distanceUnit}
        tempUnit={store.tempUnit}
      />
    {:else if subject.kind === 'peri-urban'}
      {@const crumbs = buildBreadcrumbs(resolveParents(shownHit, shownHit.settlement ?? null))}
      {#if crumbs.length > 0}
        <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} />
      {/if}
      {#if shownHit.periUrbanGood}
        <div class="rural-site-card">
          <dl class="fact-list">
            <div>
              <dt>Produces</dt>
              <dd>{formatSlugLabel(shownHit.periUrbanGood)}</dd>
            </div>
          </dl>
        </div>
      {/if}
      <InspectorTerrainFooter
        biome={shownHit.biome}
        showBiomeRow={true}
        elevationMeters={shownHit.elevationMeters}
        tempMeanC={shownHit.tempMeanC}
        precipMm={shownHit.precipMm}
        seismicHazard={shownHit.seismicHazard}
        distanceUnit={store.distanceUnit}
        tempUnit={store.tempUnit}
      />
    {:else if subject.kind === 'building' && shownHit.settlement && shownHit.building}
      {@const s = shownHit.settlement}
      {@const b = shownHit.building}
      {@const parents = resolveParents(shownHit, s)}
      {@const crumbs = buildBreadcrumbs({
        ...parents,
        settlement: { id: s.id, name: s.name },
        ward: resolvedWard ? { id: resolvedWard.id, name: resolvedWard.name } : null,
      })}
      {@const buildingCraft = !shownHit.periUrbanGood ? resolveUrbanCraftOutput(b.kind, s) : null}
      <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} />
      <div class="street-focus-block" data-testid="inspector-street-focus">
        {#if buildingCraft}
          <div class="fact-row" data-testid="inspector-craft-output">
            <span class="metric-item" title={buildingCraft.verb}>
              {#if buildingCraft.verb === 'Sells'}
                <span class="material-symbols-outlined metric-icon" aria-hidden="true">storefront</span>
              {:else if buildingCraft.verb === 'Stores'}
                <span class="material-symbols-outlined metric-icon" aria-hidden="true">inventory_2</span>
              {:else}
                <span class="material-symbols-outlined metric-icon" aria-hidden="true">handyman</span>
              {/if}
              <span>{buildingCraft.verb}: {buildingCraft.wares}</span>
            </span>
          </div>
        {/if}
        <dl class="kv-grid">
          <div>
            <dt>Height</dt>
            <dd>{formatBuildingHeightClass(b.heightClass)}</dd>
          </div>
          <div>
            <dt>Architecture</dt>
            <dd>{s.architecture ? formatArchitectureHeritage(s.architecture, store.summary?.cultures ?? []) : 'Vernacular'}</dd>
          </div>
          {#if resolvedWard}
            <div>
              <dt>Land use</dt>
              <dd>{formatSlugLabel(resolvedWard.landUse)}</dd>
            </div>
          {/if}
        </dl>
        {#if streetReligion}
          {@render streetReligionBlock(streetReligion, s)}
        {/if}
      </div>
    {:else if subject.kind === 'river' && shownHit.river}
      {@const meta = shownHit.riverMeta}
      {@const riverSettlements = (meta?.settlementIds ?? [])
        .map((id) => (store.summary?.settlements ?? []).find((st) => st.id === id))
        .filter((st): st is Settlement => Boolean(st))}
      {#if meta || riverSettlements.length > 0}
        <div class="river-body tabular" data-testid="inspector-river">
          {#if meta}
            <div class="fact-row">
              <span class="metric-item" title="Length">
                <span class="material-symbols-outlined metric-icon" aria-hidden="true">straighten</span>
                <span class="visually-hidden">Length: </span>
                <span>{formatDistanceKm(meta.lengthKm, store.distanceUnit)}</span>
              </span>
            </div>
            <dl class="kv-grid">
              <div>
                <dt>Width</dt>
                <dd>{formatChannelWidth(meta.approxWidthM, store.distanceUnit)}</dd>
              </div>
              <div>
                <dt>Mouth</dt>
                <dd>{formatRiverMouth(meta)}</dd>
              </div>
              <div>
                <dt>Tributaries</dt>
                <dd>{meta.tributaryCount}</dd>
              </div>
            </dl>
          {/if}
          {#if riverSettlements.length > 0}
            <div class="compact-group">
              <span
                class="material-symbols-outlined group-label"
                title="Cities along river"
                aria-label="Cities along river"
              >
                holiday_village
              </span>
              <ul class="item-chips" aria-label="Cities along river">
                {#each riverSettlements as st (st.id)}
                  <li>
                    <button
                      type="button"
                      class="item-chip"
                      onclick={() => store.goToSettlement(st.id)}
                    >
                      {st.name}
                    </button>
                  </li>
                {/each}
              </ul>
            </div>
          {/if}
        </div>
      {/if}
      <InspectorTerrainFooter
        biome={shownHit.biome}
        showBiomeRow={true}
        elevationMeters={shownHit.elevationMeters}
        tempMeanC={shownHit.tempMeanC}
        precipMm={shownHit.precipMm}
        seismicHazard={shownHit.seismicHazard}
        distanceUnit={store.distanceUnit}
        tempUnit={store.tempUnit}
      />
    {:else if subject.kind === 'route' && shownHit.route}
      <RouteInspectorBody {store} hit={shownHit} route={shownHit.route} />
    {:else if subject.kind === 'open-ground'}
      {@const crumbs = buildBreadcrumbs(resolveParents(shownHit, null))}
      <InspectorBreadcrumbs items={crumbs} onNavigate={navigateBreadcrumb} unclaimedFallback={true} />
      <InspectorTerrainFooter
        biome={shownHit.biome}
        showBiomeRow={false}
        elevationMeters={shownHit.elevationMeters}
        tempMeanC={shownHit.tempMeanC}
        precipMm={shownHit.precipMm}
        seismicHazard={shownHit.seismicHazard}
        distanceUnit={store.distanceUnit}
        tempUnit={store.tempUnit}
      />
    {/if}
  </div>
  {#if dragReady}
    <button
      bind:this={handleEl}
      id="inspector-drag-handle"
      type="button"
      class="drag-handle-btn"
      class:dragging
      data-testid="inspector-drag-handle"
      aria-label="Move inspector. Drag, use arrow keys, or press Enter for move options."
      aria-haspopup="menu"
      aria-expanded={moveMenuOpen ? 'true' : 'false'}
      title="Move inspector (drag, arrow keys, or click)"
      commandfor="inspector-move-menu"
      command="toggle-popover"
      onpointerdown={startPointerDrag}
      onpointermove={onPointerMove}
      onpointerup={endPointerDrag}
      onpointercancel={endPointerDrag}
      onlostpointercapture={endPointerDrag}
      ondblclick={onHandleDoubleClick}
      onclick={onHandleClick}
      onkeydown={onHandleKeyDown}
    ></button>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      bind:this={moveMenuEl}
      id="inspector-move-menu"
      class="studio-panel move-menu-popover"
      data-testid="inspector-move-menu"
      popover="auto"
      ontoggle={onMoveMenuToggle}
      oncommand={onMoveMenuCommand}
    >
      <!-- Nested focusgroup, not on the popover itself (native focusgroup infers menu role) -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        bind:this={moveMenuGroupEl}
        class="move-menu-group"
        focusgroup="menu nomemory"
        aria-labelledby="inspector-drag-handle"
        onkeydown={onMoveMenuKeyDown}
      >
        <button type="button" data-testid="inspector-move-up" onclick={() => runMenuStep('up')}>
          <span>Move up</span><span class="hint" aria-hidden="true">↑</span>
        </button>
        <button type="button" data-testid="inspector-move-down" onclick={() => runMenuStep('down')}>
          <span>Move down</span><span class="hint" aria-hidden="true">↓</span>
        </button>
        <button type="button" data-testid="inspector-move-left" onclick={() => runMenuStep('left')}>
          <span>Move left</span><span class="hint" aria-hidden="true">←</span>
        </button>
        <button type="button" data-testid="inspector-move-right" onclick={() => runMenuStep('right')}>
          <span>Move right</span><span class="hint" aria-hidden="true">→</span>
        </button>
        <hr />
        <button type="button" data-testid="inspector-dock-top" onclick={() => runMenuDock('top')}>
          <span>Dock top</span>
        </button>
        <button type="button" data-testid="inspector-dock-bottom" onclick={() => runMenuDock('bottom')}>
          <span>Dock bottom</span>
        </button>
        <button type="button" data-testid="inspector-dock-left" onclick={() => runMenuDock('left')}>
          <span>Dock left</span>
        </button>
        <button type="button" data-testid="inspector-dock-right" onclick={() => runMenuDock('right')}>
          <span>Dock right</span>
        </button>
        {#if repositioned}
          <hr />
          <button type="button" data-testid="inspector-reset-pos" onclick={runMenuReset}>
            <span>Reset position</span><span class="hint" aria-hidden="true">Home</span>
          </button>
        {/if}
      </div>
    </div>
  {/if}
  <!-- Last in the tab order (after the body and its buttons), drawn in the header's corner. -->
  <button type="button" class="close-btn" data-testid="inspector-close" aria-label="Close" title="Close" onclick={onclose}>
    <span class="material-symbols-outlined" aria-hidden="true">close</span>
  </button>
</aside>

<style>
  .inspector-card {
    --inspector-pad: var(--space-md);
    --inspector-gap: var(--space-sm);
    --inspector-row-gap: var(--space-xs);
    width: 22.5rem;
    max-width: calc(100% - 1.5rem);
    max-height: min(17.5rem, calc(100% - 1.5rem));
    padding: 0;
    overflow: hidden;
    color: var(--text-primary);
    font-size: 0.75rem;
    line-height: 1.35;
    position-anchor: --map-inspected;
    position-visibility: anchor-visible;
  }

  .inspector-card:popover-open {
    display: flex;
    flex-direction: column;
  }

  @supports (position-area: block-end) {
    .inspector-card {
      inset: auto;
      margin: 1rem;
      position-area: block-end;
      position-try-fallbacks: flip-block, inline-end, inline-start;
    }

    .inspector-card.clear-badge {
      margin: 1.75rem;
    }
  }

  /* User-placed coordinates override anchor tethering and default popover margins. */
  .inspector-card.repositioned,
  .inspector-card.clear-badge.repositioned {
    position: fixed;
    inset: auto;
    margin: 0;
    position-anchor: none;
    position-area: none;
    position-try-fallbacks: none;
    position-visibility: always;
  }

  .inspector-card.dragging {
    box-shadow: 0 0.75rem 2.25rem rgba(5, 8, 13, 0.64);
    border-color: var(--accent-brass);
  }

  .inspector-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: var(--inspector-pad);
    display: flex;
    flex-direction: column;
    gap: var(--inspector-pad);
  }

  .inspector-body:focus-visible {
    outline: none;
  }

  .inspector-card:has(.inspector-body:focus-visible) {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 0;
  }

  .inspector-body > * {
    flex-shrink: 0;
  }

  .inspector-head {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--inspector-gap);
    min-height: 2.75rem;
    padding-block: var(--inspector-gap);
    padding-inline: var(--inspector-pad) 2.75rem;
    border-bottom: 1px solid var(--border-subtle);
  }

  .inspector-head.draggable {
    -webkit-user-select: none;
    user-select: none;
  }

  .drag-handle-btn {
    cursor: grab;
    touch-action: none;
    -webkit-user-select: none;
    user-select: none;
  }

  .drag-handle-btn.dragging {
    cursor: grabbing;
  }

  .head-icon {
    flex-shrink: 0;
    color: var(--accent-brass);
  }

  .head-title {
    flex: 1 1 auto;
    min-width: 0;
    margin: 0;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    overflow: hidden;
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 500;
    color: var(--text-primary);
  }

  .head-title > [data-testid='inspector-title'] {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .terrain-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
    flex-shrink: 0;
  }

  .drag-handle-btn {
    position: absolute;
    top: 0;
    left: 0;
    right: 2.75rem;
    height: 2.75rem;
    padding: 0;
    background: transparent;
    border: 0;
    border-radius: 0.5rem 0 0 0;
  }

  .drag-handle-btn:hover,
  .drag-handle-btn[aria-expanded='true'] {
    background: rgba(212, 180, 117, 0.06);
  }

  .drag-handle-btn:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: -2px;
    box-shadow: inset 0 0 0 2px var(--studio-bg);
  }

  .move-menu-popover {
    padding: 0.25rem;
    min-width: 11rem;
    margin: 0.25rem 0 0 0;
    color: var(--text-primary);
    font-size: 0.75rem;
    line-height: 1.35;
  }

  @supports (position-area: block-end) {
    .move-menu-popover {
      position-area: block-end span-inline-end;
      position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
      inset: auto;
    }
  }

  @supports not (position-area: block-end) {
    .move-menu-popover {
      position: fixed;
      inset: auto;
      margin: 0;
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    .move-menu-popover {
      opacity: 0;
      transition: opacity, translate, display, overlay;
      transition-duration: 0.12s;
      transition-behavior: allow-discrete;
    }

    @supports selector(:popover-open) {
      .move-menu-popover {
        translate: 0 -0.25rem;
      }

      .move-menu-popover:popover-open {
        opacity: 1;
        translate: 0 0;
        transition-duration: 0.1s;
        @starting-style {
          opacity: 0;
          translate: 0 -0.25rem;
        }
      }
    }
  }

  .move-menu-group {
    display: flex;
    flex-direction: column;
  }

  .move-menu-group hr {
    width: 100%;
    height: 0;
    margin: 0.25rem 0;
    border: 0;
    border-top: 1px solid var(--border-subtle);
  }

  .move-menu-group button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    width: 100%;
    padding: 0.25rem 0.5rem;
    background: transparent;
    border: 0;
    border-radius: 0.25rem;
    color: var(--text-primary);
    font-size: 0.75rem;
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
  }

  .move-menu-group button:hover,
  .move-menu-group button:focus-visible {
    background: var(--panel-elevated);
    color: var(--accent-brass-strong);
  }

  .move-menu-group .hint {
    margin-inline-start: auto;
    color: var(--text-muted);
    font-family: var(--font-mono);
    font-size: 0.75rem;
  }

  .close-btn {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
    padding: 0.25rem;
    display: inline-flex;
    background: transparent;
    border: 0;
    border-radius: 0.5rem;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .close-btn:hover {
    color: var(--accent-brass);
  }

  .fact-list {
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--inspector-row-gap);
    font-size: 0.75rem;
    line-height: 1.35;
  }

  .fact-list > div {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: var(--inspector-pad);
  }

  .fact-list dt {
    color: var(--text-secondary);
  }

  .fact-list dd {
    margin: 0;
    color: var(--text-primary);
    text-align: right;
  }

  .rural-site-card,
  .settlement-card,
  .river-body,
  .volcano-body,
  .street-focus-block {
    display: grid;
    gap: var(--inspector-gap);
  }

  .fact-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--inspector-gap) var(--space-lg);
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .metric-item {
    display: inline-flex;
    align-items: center;
    gap: var(--inspector-row-gap);
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .metric-icon {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  [data-testid='settlement-culture-style'] {
    font-family: var(--font-ui);
    color: var(--accent-brass);
    font-weight: 500;
    white-space: normal;
  }

  .figure-block {
    display: grid;
    gap: var(--inspector-gap);
  }

  .figure-title {
    margin: 0;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-primary);
  }

  .strata {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 0.25rem;
  }

  .strata li {
    display: grid;
    justify-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .stratum-plot {
    width: 100%;
    height: 5.25rem;
    padding: 0 0.25rem;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    gap: 0.25rem;
    border-bottom: 1px solid var(--text-secondary);
  }

  .stratum-share {
    font-family: var(--font-mono);
    font-size: 0.75rem;
    line-height: 1.1;
    color: var(--text-primary);
  }

  .stratum-bar {
    width: 100%;
    max-height: 3.5rem;
    flex: 0 0 auto;
    border-radius: 2px 2px 0 0;
  }

  .stratum-label {
    color: var(--text-secondary);
    font-size: 0.75rem;
    white-space: nowrap;
  }

  .ws-elite { background: #e5c67b; }
  .ws-affluent { background: #9fc08e; }
  .ws-modest { background: #6c93b8; }
  .ws-poor { background: #8e7968; }
  .ws-destitute { background: #594b47; }

  .trade-lines {
    margin: 0;
    display: grid;
    gap: var(--inspector-row-gap);
  }

  .trade-lines > div {
    display: flex;
    gap: var(--inspector-gap);
  }

  .trade-lines dt {
    flex: 0 0 2.5rem;
    color: var(--text-secondary);
  }

  .trade-lines dd {
    margin: 0;
    color: var(--text-primary);
  }

  .faith-block {
    display: grid;
    gap: var(--inspector-gap);
    padding: var(--inspector-gap);
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 0.25rem;
  }

  .block-heading {
    margin: 0;
    display: flex;
    align-items: center;
    gap: var(--inspector-row-gap);
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-secondary);
  }

  .block-heading .material-symbols-outlined {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  .faith-bar {
    width: 100%;
    height: 0.5rem;
    display: flex;
    border-radius: 3px;
    overflow: hidden;
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
  }

  .faith-bar-seg {
    flex-basis: 0;
    min-width: 0;
  }

  .faith-bar-seg + .faith-bar-seg {
    box-shadow: inset 1px 0 0 rgba(0, 0, 0, 0.35);
  }

  .holy-callout {
    display: grid;
    gap: var(--inspector-row-gap);
    padding-block-end: var(--inspector-gap);
    border-bottom: 1px solid var(--border-subtle);
  }

  .holy-head {
    display: flex;
    align-items: center;
    gap: var(--inspector-row-gap);
    min-width: 0;
  }

  .holy-icon {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  .holy-role {
    color: var(--accent-brass);
    font-weight: 500;
  }

  .faith-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--inspector-row-gap);
  }

  .faith-row {
    display: flex;
    align-items: center;
    gap: var(--inspector-row-gap);
    min-width: 0;
  }

  .faith-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
    flex-shrink: 0;
  }

  .faith-swatch {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 2px;
    border: 1px solid rgba(255, 255, 255, 0.28);
    flex-shrink: 0;
  }

  .faith-name {
    color: var(--text-primary);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .faith-meta {
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .faith-share {
    margin-left: auto;
    font-family: var(--font-mono);
    color: var(--text-primary);
    flex-shrink: 0;
  }

  .form-line {
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .ruin-pill {
    display: inline-flex;
    align-items: center;
    justify-self: start;
    padding: 0.25rem 0.5rem;
    border-radius: 99rem;
    font-size: 0.75rem;
    color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.14);
    border: 1px solid rgba(212, 180, 117, 0.35);
  }

  .kv-grid {
    margin: 0;
    display: grid;
    grid-template-columns: auto 1fr;
    column-gap: var(--space-lg);
    row-gap: var(--inspector-row-gap);
    align-items: baseline;
    font-size: 0.75rem;
  }

  .kv-grid > div {
    display: contents;
  }

  .kv-grid dt {
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .kv-grid dd {
    margin: 0;
    color: var(--text-primary);
    min-width: 0;
  }

  .street-religion-section {
    display: grid;
    gap: var(--inspector-row-gap);
    padding: var(--inspector-gap);
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 0.25rem;
  }

  .street-religion-row {
    display: flex;
    align-items: center;
    gap: var(--inspector-row-gap);
    font-size: 0.75rem;
    min-width: 0;
  }

  .religion-facts {
    margin: 0;
    display: grid;
    grid-template-columns: auto 1fr;
    column-gap: var(--inspector-pad);
    row-gap: var(--inspector-row-gap);
    align-items: baseline;
    font-size: 0.75rem;
  }

  .religion-facts > div {
    display: contents;
  }

  .religion-facts dt {
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .religion-facts dd {
    margin: 0;
    color: var(--text-primary);
    min-width: 0;
  }

  .compact-group {
    font-size: 0.75rem;
    color: var(--text-secondary);
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: start;
    gap: var(--inspector-gap);
  }

  .group-label {
    padding-block-start: var(--inspector-row-gap);
    color: var(--accent-brass);
  }

  .item-chips {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: var(--inspector-row-gap);
  }

  .item-chip {
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
    border-radius: 4px;
    padding: var(--inspector-row-gap) var(--inspector-gap);
    font: inherit;
    font-size: 0.75rem;
    text-align: start;
    cursor: pointer;
  }

  .item-chip:hover {
    border-color: var(--accent-brass);
  }

  .item-chip:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 1px;
  }

  .chip-note {
    color: var(--text-secondary);
  }

  .loading-telemetry {
    padding-block: var(--inspector-pad);
    display: flex;
    align-items: center;
    color: var(--text-secondary);
    font-size: 0.75rem;
  }
</style>
