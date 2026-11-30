<script lang="ts">
  import {
    isLivingCulture,
    resolveInstitutionLabel,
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
    type SettlementArchitecture,
  } from '@fantasy-maps/core';
  import {
    formatArchitectureHeritage,
    formatElevation,
    formatLanguageMeta,
    formatPrecipitation,
    formatSlugLabel,
    formatSubstrateSummary,
    formatTemperature,
    formatWardCultureTag,
    isOverlayChecked,
    resolveDeFactoPolityLanguage,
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
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import type { HitTestResult } from '@fantasy-maps/tiles';
  import type { MapA11yFeature } from '../map-a11y/model.js';
  import { townCharacter, townSummary, townTrade, wealthBucket } from '../town-standing.js';
  import AirshipIcon from './AirshipIcon.svelte';

  // The inspector is a popover the map opens on the place clicked (MapInspector.svelte; owner,
  // 2026-11-25). `el` is its root, for the map to show, hide and anchor.
  let {
    store,
    hit: shownHit,
    feature = null,
    onclose,
    onkeydown,
    clearBadge = false,
    customPos = null,
    onPositionChange,
    onResetPosition,
    onAnnounceMove,
    el = $bindable(),
  }: {
    store: WorldStudioStore;
    hit: HitTestResult | null;
    /** The map item the inspector was opened on from the keyboard, if it was. */
    feature?: MapA11yFeature | null;
    onclose: () => void;
    onkeydown?: (e: KeyboardEvent) => void;
    /** The place has the keyboard focus badge on it (a ring with a name pill below): open clear of it. */
    clearBadge?: boolean;
    customPos?: Point | null;
    onPositionChange?: (pos: Point) => void;
    onResetPosition?: () => void;
    onAnnounceMove?: (message: string) => void;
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
    provincial: { label: 'Provincial seat', icon: 'things_to_do' },
    municipal: { label: 'Municipal seat', icon: 'gate' },
    none: { label: 'Village', icon: 'camping' },
  };

  const WARD_ICON = 'holiday_village';
  const wardOf = (hit: HitTestResult): { id: string; name: string } | null => (hit.ward ? { id: hit.ward.id, name: hit.ward.name } : null);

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

  /** The five wealth strata, richest first, as the wealth chart names them. */
  const STRATA = [
    { id: 'elite', label: 'Elite' },
    { id: 'affluent', label: 'Well-off' },
    { id: 'modest', label: 'Modest' },
    { id: 'poor', label: 'Poor' },
    { id: 'destitute', label: 'Destitute' },
  ] as const;

  /** How rich per person every town of this world is, to place the inspected town among them. */
  const worldProsperity = $derived((store.summary?.settlements ?? []).map((t) => t.economy.prosperity));

  type Subject = {
    kind: 'realm' | 'settlement' | 'street' | 'rural-site' | 'line' | 'volcano' | 'ground';
    icon: string;
    title: string;
    kicker: string | null;
    /** The ward it stands in (a landmark or building), or its land use (a ward). */
    ward: { id: string; name: string } | null;
    landUse: string | null;
  };
  const subject = $derived.by((): Subject => {
    const hit = shownHit;
    if (!hit) return { kind: 'ground', icon: 'explore', title: 'Location details', kicker: null, ward: null, landUse: null };
    if (feature?.kind === 'realm') {
      return { kind: 'realm', icon: 'flag', title: feature.name, kicker: 'Realm', ward: null, landUse: null };
    }
    if (feature?.kind === 'ward') {
      return { kind: 'street', icon: WARD_ICON, title: feature.name, kicker: 'Ward', ward: null, landUse: feature.landUseLabel };
    }
    if (feature?.kind === 'landmark') {
      return { kind: 'street', icon: 'account_balance', title: feature.name, kicker: 'Landmark', ward: wardOf(hit), landUse: null };
    }
    // A town focused from the keyboard is the subject, whatever building stands at its very centre.
    if (feature?.kind === 'city' && hit.settlement) {
      const tier = TIER[hit.settlement.administrativeTier];
      return { kind: 'settlement', icon: tier.icon, title: hit.settlement.name, kicker: tier.label, ward: null, landUse: null };
    }
    if (feature?.kind === 'rural-site') {
      const rs = (store.summary?.ruralSites ?? []).find((r) => r.id === feature.siteId) ?? hit.ruralSite;
      if (rs) {
        return {
          kind: 'rural-site',
          icon: RURAL_CATEGORY_ICON[rs.category].icon,
          title: rs.name,
          kicker: ruralSiteTypeLabel(rs),
          ward: null,
          landUse: null,
        };
      }
    }
    if (hit.ruralSite) {
      return {
        kind: 'rural-site',
        icon: RURAL_CATEGORY_ICON[hit.ruralSite.category].icon,
        title: hit.ruralSite.name,
        kicker: ruralSiteTypeLabel(hit.ruralSite),
        ward: null,
        landUse: null,
      };
    }
    if (hit.landmark) {
      return { kind: 'street', icon: 'account_balance', title: hit.landmark.localizedLabel, kicker: 'Landmark', ward: wardOf(hit), landUse: null };
    }
    if (hit.building) {
      return {
        kind: 'street',
        icon: 'home',
        title: buildingKindLabel(hit.building.kind),
        kicker: hit.periUrbanKind ? 'Peri-urban building' : 'Building',
        ward: wardOf(hit),
        landUse: null,
      };
    }
    if (hit.volcano && isOverlayChecked(store.activeStyle, 'volcanoes')) {
      const act = hit.volcano.activity === 'active' ? 'Active' : 'Dormant';
      return {
        kind: 'volcano',
        icon: 'volcano',
        title: hit.volcano.name,
        kicker: `${act} ${formatSlugLabel(hit.volcano.kind)}`,
        ward: null,
        landUse: null,
      };
    }
    if (hit.river) return { kind: 'line', icon: 'water', title: hit.river.name, kicker: 'River', ward: null, landUse: null };
    // Peri-urban parcels are strictly clipped outside rendered roads and deflected rail tracks, so a click
    // squarely inside a parcel beats an undeflected world-route polyline running nearby!
    if (hit.periUrbanKind) {
      return {
        kind: 'street',
        icon: periUrbanIcon(hit.periUrbanKind, hit.periUrbanForm),
        title: hit.periUrbanLabel ?? formatSlugLabel(hit.periUrbanKind),
        kicker: hit.periUrbanForm ?? formatSlugLabel(hit.periUrbanKind),
        ward: null,
        landUse: null,
      };
    }
    if (hit.route && isRouteOverlayActive(hit.route)) {
      const rt = formatRouteSummary(hit.route, hit.routeServiceKinds, hit.routeHasExpress);
      return { kind: 'line', icon: rt.icon ?? 'route', title: rt.label, kicker: 'Route', ward: null, landUse: null };
    }
    if (hit.settlement && store.zoom >= 14.5) {
      const tier = TIER[hit.settlement.administrativeTier];
      return { kind: 'settlement', icon: tier.icon, title: hit.settlement.name, kicker: tier.label, ward: null, landUse: null };
    }
    return { kind: 'ground', icon: 'landscape', title: formatSlugLabel(hit.biome), kicker: 'Open ground', ward: null, landUse: null };
  });

  // A new thing inspected is read from its top.
  let bodyEl: HTMLElement | undefined = $state();
  $effect(() => {
    void subject.title;
    if (bodyEl) bodyEl.scrollTop = 0;
  });

  const streetReligion = $derived.by(() => {
    const hit = shownHit;
    if (!hit?.settlement || subject.kind !== 'street') return null;
    const institutionId =
      feature?.kind === 'landmark' ? feature.institutionId : (hit.landmark?.institutionId ?? null);
    const landmarkKind =
      feature?.kind === 'landmark' ? feature.landmarkKind : (hit.landmark?.kind ?? null);
    return resolveStreetBuildingReligion(hit.settlement, store.summary?.religions ?? [], {
      institutionId,
      landmarkKind,
      buildingKind: !institutionId ? (hit.building?.kind ?? null) : null,
      wardId: hit.building?.wardId ?? hit.ward?.id ?? null,
    });
  });

  /** What the map knows of the realm inspected: settlements, population, capital, official languages & faiths. */
  const realm = $derived.by(() => {
    if (feature?.kind !== 'realm' || !store.summary) return null;
    const towns = store.summary.settlements.filter((t) => t.polityId === feature.polityId);
    const polity = store.summary.polities.find((p) => p.id === feature.polityId) ?? null;

    const allReligions = store.summary.religions ?? [];
    const religionById = new Map(allReligions.map((r) => [r.id, r]));
    const officialReligionIds =
      polity?.officialReligionIds && polity.officialReligionIds.length > 0
        ? polity.officialReligionIds
        : polity?.stateReligionId != null
          ? [polity.stateReligionId]
          : [];
    const officialReligions = officialReligionIds
      .map((id) => religionById.get(id))
      .filter((r): r is Religion => Boolean(r));

    const allLanguages = store.summary.languages ?? [];
    const languageById = new Map(allLanguages.map((l) => [l.id, l]));
    const officialLanguages = (polity?.officialLanguageIds ?? [])
      .map((id) => languageById.get(id))
      .filter((l): l is Language => Boolean(l));
    const deFactoLanguage =
      officialLanguages.length === 0 && polity
        ? resolveDeFactoPolityLanguage(polity, store.summary.settlements, allLanguages)
        : null;

    return {
      provinces: (store.summary.provinces ?? []).filter((p) => p.polityId === feature.polityId).length,
      settlements: towns.length,
      population: towns.reduce((sum, t) => sum + t.population, 0),
      capital: towns.find((t) => t.administrativeTier === 'capital')?.name ?? null,
      officialReligions,
      officialLanguages,
      deFactoLanguage,
    };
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
          role: r.form === 'patron' ? "Patron's Seat" : r.form === 'mystery' ? 'Covenant Seat' : 'Holy Hearth',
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

  /**
   * `serviceKinds`: what the trains over a railway carry; a railway only goods trains use is a goods
   * line. `express`: an express runs over it (an express line).
   */
  function formatRouteSummary(route: Route, serviceKinds?: readonly string[], express?: boolean): { icon: string | null; label: string } {
    const settlements = store.summary?.settlements ?? [];
    const ruralSites = store.summary?.ruralSites ?? [];
    const fromName = settlements.find((s) => s.id === route.fromSettlementId)?.name;
    const toName =
      route.toRuralSiteId !== undefined
        ? ruralSites.find((rs) => rs.id === route.toRuralSiteId)?.name
        : settlements.find((s) => s.id === route.toSettlementId)?.name;
    const endpoints = fromName && toName ? ` (${fromName} – ${toName})` : toName ? ` (${toName})` : '';

    switch (route.medium) {
      case 'rail':
        return {
          icon: 'train',
          label: `${express ? 'Express Railway' : serviceKinds?.length && serviceKinds.every((k) => k === 'goods') ? 'Goods Railway' : 'Railway'}${endpoints}`,
        };
      case 'airship':
        return { icon: null, label: `Airship Skyway${endpoints}` };
      case 'teleportation':
        return { icon: 'blur_circular', label: `Teleportation Link${endpoints}` };
      case 'sea':
        return { icon: 'sailing', label: `Sea Lane${endpoints}` };
      case 'river':
        return { icon: 'kayaking', label: `River Route${endpoints}` };
      default: {
        const surf = route.surface ? formatSlugLabel(route.surface) : 'Road';
        return { icon: 'route', label: `${surf}${endpoints}` };
      }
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

  function formatLandformHint(biome: string, elevationMeters: number): string {
    if (biome === 'lake') return 'Inland Waters';
    if (biome === 'ocean') {
      return elevationMeters > -250 ? 'Continental Shelf' : 'Deep Ocean Basin';
    }
    if (elevationMeters >= 2400) return 'Alpine Highland';
    if (elevationMeters >= 900) return 'Upland Hills';
    if (elevationMeters < 140) return 'Coastal Lowland';
    return 'Interior Plains';
  }
</script>

<aside
  bind:this={el}
  popover="manual"
  data-testid="feature-inspector"
  data-repositioned={repositioned ? 'true' : 'false'}
  aria-labelledby="inspector-title"
  class="studio-panel inspector-card"
  class:clear-badge={clearBadge}
  class:repositioned
  class:dragging
  style:left={customPos ? `${customPos.left}px` : undefined}
  style:top={customPos ? `${customPos.top}px` : undefined}
  onkeydown={handleAsideKeyDown}
>
  <!-- The header stays put: what is inspected, and the close button. The body scrolls under it. -->
  <header class="inspector-head" class:draggable={dragReady}>
    <span class="material-symbols-outlined head-icon" title={subject.kicker} aria-hidden="true" data-testid="inspector-kind" data-kind={subject.kicker}>{subject.icon}</span>
    <h2 class="head-title" id="inspector-title">
      <span data-testid="inspector-title">{subject.title}</span>{#if subject.kicker}<span class="visually-hidden">, {subject.kicker}</span>{/if}
    </h2>
  </header>
  <!-- The body takes focus (it scrolls from the keyboard). -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div bind:this={bodyEl} class="inspector-body studio-scroller" data-testid="inspector-body" role="region" aria-labelledby="inspector-title" tabindex="0">
  {#if shownHit}
    {@const hit = shownHit}
    {@const showRiver = Boolean(hit.river)}
    {@const showRoute = Boolean(hit.route && isRouteOverlayActive(hit.route))}
    <!-- First the thing inspected, then the ground it stands on. -->
    {#if subject.kind === 'realm' && realm}
      <div class="fact-row tabular" data-testid="inspector-realm">
        {#if realm.capital}
          <abbr class="metric-chip" title="Capital">
            <span class="material-symbols-outlined" aria-hidden="true">castle</span>
            <span><span class="visually-hidden">Capital: </span>{realm.capital}</span>
          </abbr>
        {/if}
        {#if realm.provinces > 0}
          <abbr class="metric-chip" title="Provinces" data-testid="inspector-realm-provinces">
            <span class="material-symbols-outlined" aria-hidden="true">grid_view</span>
            <span>{realm.provinces.toLocaleString('en-US')}<span class="visually-hidden"> {realm.provinces === 1 ? 'province' : 'provinces'}</span></span>
          </abbr>
        {/if}
        <abbr class="metric-chip" title="Settlements">
          <span class="material-symbols-outlined" aria-hidden="true">holiday_village</span>
          <span>{realm.settlements.toLocaleString('en-US')}<span class="visually-hidden"> settlements</span></span>
        </abbr>
        <abbr class="metric-chip" title="Population">
          <span class="material-symbols-outlined" aria-hidden="true">groups</span>
          <span>{realm.population.toLocaleString('en-US')}<span class="visually-hidden"> people</span></span>
        </abbr>
      </div>
      <div class="realm-language-row" data-testid="inspector-realm-languages">
        <span class="material-symbols-outlined realm-row-icon" title="Official languages" aria-hidden="true">translate</span>
        {#if realm.officialLanguages.length > 0}
          <span class="realm-inline-list">
            {#each realm.officialLanguages as lang, idx (lang.id)}
              <span class="realm-inline-item">
                <span class="faith-dot" style:background-color={lang.colorHex} aria-hidden="true"></span>
                <span class="faith-name">{lang.name}</span>
                {#if lang.status === 'liturgical'}
                  <span class="faith-meta">(Classical)</span>
                {/if}
              </span>
              {#if idx < realm.officialLanguages.length - 1}
                <span class="context-sep" aria-hidden="true">·</span>
              {/if}
            {/each}
          </span>
        {:else if realm.deFactoLanguage}
          <span class="realm-inline-item">
            <span class="faith-dot" style:background-color={realm.deFactoLanguage.colorHex} aria-hidden="true"></span>
            <span class="faith-meta">De facto:</span>
            <span class="faith-name">{realm.deFactoLanguage.name}</span>
          </span>
        {:else}
          <span class="faith-meta">No official language</span>
        {/if}
      </div>
      <div class="realm-faith-row" data-testid="inspector-realm-religion">
        <span class="material-symbols-outlined realm-row-icon" title="Official religions" aria-hidden="true">flare</span>
        {#if realm.officialReligions.length > 0}
          <span class="realm-inline-list">
            {#each realm.officialReligions as rel, idx (rel.id)}
              <span class="realm-inline-item">
                <span class="faith-dot" style:background-color={rel.colorHex} aria-hidden="true"></span>
                <span class="faith-name">{rel.name}</span>
              </span>
              {#if idx < realm.officialReligions.length - 1}
                <span class="context-sep" aria-hidden="true">·</span>
              {/if}
            {/each}
          </span>
        {:else}
          <span class="faith-meta">Secular / Pluralist</span>
        {/if}
      </div>
    {/if}
    {@const holyStatus = hit.settlement ? holyStatusFor(hit.settlement) : null}
    {@const streetHolyStatus =
      streetReligion?.religion && holyStatus && streetReligion.religion.id === holyStatus.religion.id
        ? holyStatus
        : null}
    {@const activeWard =
      hit.settlement && subject.kind === 'street'
        ? (hit.ward ??
          (subject.ward
            ? (hit.settlement.wards.find((w) => w.id === subject.ward?.id) ?? null)
            : null))
        : null}
    {@const activeWardTagLabel =
      activeWard?.cultureTag
        ? formatWardCultureTag(
            activeWard.cultureTag,
            activeWard.cultureId,
            store.summary?.cultures ?? [],
          )
        : null}
    {@const ruinedPrecursorCulture =
      hit.settlement?.architecture?.layeringMode === 'reoccupied-ruin' &&
      hit.settlement.architecture.substrateCultureId !== undefined
        ? (store.summary?.cultures ?? []).find(
            (c) => c.id === hit.settlement?.architecture?.substrateCultureId,
          ) ?? null
        : null}
    {@const isRuinedLandmarkHit = Boolean(hit.landmark?.ruined)}
    {@const craftSubjectKind =
      subject.kind === 'street' && !hit.periUrbanGood
        ? feature?.kind === 'landmark'
          ? feature.landmarkKind
          : hit.landmark
            ? hit.landmark.kind
            : (hit.building?.kind ?? null)
        : null}
    {@const urbanCraftOutput =
      hit.settlement && craftSubjectKind
        ? resolveUrbanCraftOutput(craftSubjectKind, hit.settlement)
        : null}
    {#if hit.settlement && (subject.ward || subject.landUse || streetReligion || activeWardTagLabel || isRuinedLandmarkHit || urbanCraftOutput || hit.periUrbanGood || (hit.building && hit.periUrbanLabel))}
      {@const townId = hit.settlement.id}
      <div class="street-focus-block" data-testid="inspector-street-focus">
        {#if urbanCraftOutput}
          <div class="fact-row" data-testid="inspector-craft-output">
            <abbr class="metric-chip" title={urbanCraftOutput.verb}>
              <span class="material-symbols-outlined" aria-hidden="true">
                {urbanCraftOutput.verb === 'Sells'
                  ? 'storefront'
                  : urbanCraftOutput.verb === 'Stores'
                    ? 'inventory_2'
                    : 'handyman'}
              </span>
              <span>{urbanCraftOutput.verb}: {urbanCraftOutput.wares}</span>
            </abbr>
          </div>
        {/if}
        {#if (hit.building && hit.periUrbanLabel) || hit.periUrbanGood}
          <div class="fact-row" data-testid="inspector-periurban-produce">
            {#if hit.building && hit.periUrbanLabel}
              <abbr class="metric-chip" title="Parcel">
                <span class="material-symbols-outlined" aria-hidden="true">grass</span>
                <span>{hit.periUrbanLabel}</span>
              </abbr>
            {/if}
            {#if hit.periUrbanGood}
              <abbr class="metric-chip" title="Primary produce">
                <span class="material-symbols-outlined" aria-hidden="true">category</span>
                <span>Produces: {formatSlugLabel(hit.periUrbanGood)}</span>
              </abbr>
            {/if}
          </div>
        {/if}
        {#if isRuinedLandmarkHit}
          <div class="fact-row">
            <abbr class="metric-chip" data-testid="inspector-ruin-badge" title="Ancient precursor ruin">
              <span class="material-symbols-outlined" aria-hidden="true">castle</span>
              <span>
                <span class="visually-hidden">Heritage: </span>Ancient Ruin{ruinedPrecursorCulture ? ` · ${ruinedPrecursorCulture.name}` : ''}
              </span>
            </abbr>
          </div>
        {/if}
        {#if streetReligion}
          <div class="street-religion-section" data-testid="inspector-building-religion">
            <div class="street-religion-row">
              <span class="material-symbols-outlined realm-row-icon" title="Religion" aria-hidden="true">flare</span>
              {#if streetReligion.religion}
                <span class="faith-dot" style:background-color={streetReligion.religion.colorHex} aria-hidden="true"></span>
              {/if}
              <span class="faith-name"><span class="visually-hidden">Religion: </span>{streetReligion.label}</span>
              {#if streetHolyStatus}
                <span class="context-sep" aria-hidden="true">·</span>
                <span class="holy-role">{streetHolyStatus.role}</span>
              {/if}
            </div>
            {#if streetReligion.religion}
              {@const rel = streetReligion.religion}
              {@const supreme = rel.deities[0]}
              {@const litLang = liturgicalLanguageFor(rel)}
              {@const topSpoken = sortedSettlementLanguages(hit.settlement)[0]}
              {@const showLiturgical = Boolean(litLang && litLang.id !== topSpoken?.language.id)}
              {#if supreme || rel.tenets.length > 0 || showLiturgical}
                <dl class="religion-facts" data-testid="inspector-building-religion-details">
                  {#if supreme}
                    <div>
                      <dt>{FIGURE_LABEL[supreme.kind]}</dt>
                      <dd>{supreme.name}{supreme.epithet ? `, ${supreme.epithet}` : ''}</dd>
                    </div>
                  {/if}
                  {#if rel.tenets.length > 0}
                    <div>
                      <dt>Tenets</dt>
                      <dd>{rel.tenets.join(', ')}</dd>
                    </div>
                  {/if}
                  {#if showLiturgical && litLang}
                    <div data-testid="inspector-liturgical-language">
                      <dt>Liturgy</dt>
                      <dd>{litLang.name}</dd>
                    </div>
                  {/if}
                </dl>
              {/if}
            {/if}
          </div>
        {/if}
        {#if subject.ward || subject.landUse || activeWardTagLabel}
          <div class="fact-row">
            {#if subject.ward}
              {@const ward = subject.ward}
              <button type="button" class="item-chip with-sign" title="Ward" onclick={() => store.goToCityItem(townId, { kind: 'ward', wardId: ward.id })}>
                <span class="material-symbols-outlined" aria-hidden="true">holiday_village</span>
                <span><span class="visually-hidden">Ward: </span>{ward.name}</span>
              </button>
            {/if}
            {#if subject.landUse}
              <abbr class="metric-chip" title="Land use">
                <span class="material-symbols-outlined" aria-hidden="true">category</span>
                <span><span class="visually-hidden">Land use: </span>{subject.landUse}</span>
              </abbr>
            {/if}
            {#if activeWardTagLabel}
              <abbr class="metric-chip" data-testid="inspector-ward-culture-tag" title="Cultural heritage">
                <span class="material-symbols-outlined" aria-hidden="true">diversity_2</span>
                <span><span class="visually-hidden">Cultural quarter: </span>{activeWardTagLabel}</span>
              </abbr>
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    {@const inspectedRuralSite =
      feature?.kind === 'rural-site'
        ? ((store.summary?.ruralSites ?? []).find((r) => r.id === feature.siteId) ?? hit.ruralSite)
        : hit.ruralSite}
    {#if inspectedRuralSite}
      {@const site = inspectedRuralSite}
      <div class="rural-site-card" data-testid="inspector-rural-site">
        {#if hit.building}
          <div class="fact-row">
            <abbr class="metric-chip" title="Structure">
              <span class="material-symbols-outlined" aria-hidden="true">home</span>
              <span>{buildingKindLabel(hit.building.kind)}</span>
            </abbr>
          </div>
        {/if}
        <dl class="fact-list">
          {#if hit.periUrbanLabel}
            <div>
              <dt>Parcel</dt>
              <dd>{hit.periUrbanLabel}</dd>
            </div>
          {/if}
          <div>
            <dt>Produces</dt>
            <dd>{site.specialty}</dd>
          </div>
        </dl>
      </div>
    {/if}

    {#if hit.volcano && isOverlayChecked(store.activeStyle, 'volcanoes')}
      <div class="fact-row" data-testid="inspector-volcano">
        <abbr class="metric-chip" title="Tectonic setting">
          <span class="material-symbols-outlined" aria-hidden="true">volcano</span>
          <span>{formatSlugLabel(hit.volcano.tectonicSetting)}</span>
        </abbr>
        <abbr class="metric-chip" title="Summit elevation">
          <span class="material-symbols-outlined" aria-hidden="true">elevation</span>
          <span>{formatElevation(hit.volcano.elevationMeters, store.distanceUnit)}</span>
        </abbr>
      </div>
    {/if}

    {#if hit.settlement}
      {@const s = hit.settlement}
      {@const settlementPolity =
        hit.polity ?? store.summary?.polities.find((p) => p.id === s.polityId) ?? null}
      {@const allCultures = store.summary?.cultures ?? []}
      {@const settlementProvince =
        hit.province ??
        (s.provinceId
          ? (store.summary?.provinces ?? []).find((p) => p.id === s.provinceId) ?? null
          : null)}
      {@const settlementMunicipality =
        hit.municipality ??
        (s.municipalityId
          ? (store.summary?.municipalities ?? []).find((m) => m.id === s.municipalityId) ?? null
          : null)}
      {@const settlementCulture =
        hit.culture ?? allCultures.find((c) => c.id === s.cultureId) ?? null}
      {@const settlementArch: SettlementArchitecture = s.architecture ?? {
        primaryStyle: settlementCulture?.architecturalStyle ?? 'medieval-european',
        layeringMode: 'native',
      }}
      {@const archHeritageLabel = formatArchitectureHeritage(settlementArch, allCultures)}
      {@const settlementCultures = sortedSettlementCultures(s)}
      {@const topInstitutions = prioritizeInstitutions(s.institutions)}
      {@const tier = TIER[s.administrativeTier]}
      {@const bucket = wealthBucket(s.economy.prosperity, worldProsperity)}
      {@const trade = townTrade(s.economy.surplusDeficit, 5)}
      {@const character = townCharacter(s.economy.sectors, resolveSettlementScaleBand(s.population, s.administrativeTier))}
      {@const maxShare = Math.max(0.01, ...STRATA.map((st) => s.economy.wealthShares[st.id] ?? 0))}
      {@const faiths = sortedSettlementFaiths(s)}
      {@const spokenLanguages = sortedSettlementLanguages(s)}
      {@const allLanguages = store.summary?.languages ?? []}
      <div class="settlement-card tabular" class:leads={subject.kind === 'settlement'} data-testid="inspector-settlement">
        {#if subject.kind !== 'settlement'}
          <div class="settlement-header">
            <div class="settlement-title-group">
              <span class="material-symbols-outlined city-icon" title={tier.label} aria-hidden="true">{tier.icon}</span>
              <span class="settlement-name">{s.name}<span class="visually-hidden">, {tier.label}</span></span>
            </div>
          </div>
        {/if}
        <div class="fact-row tabular">
          <abbr class="metric-chip" title="Population">
            <span class="material-symbols-outlined" aria-hidden="true">groups</span>
            <span>{s.population.toLocaleString('en-US')}<span class="visually-hidden"> people</span></span>
          </abbr>
        </div>

        <div class="fact-row" data-testid="settlement-culture-style">
          <abbr class="metric-chip" data-testid="settlement-architecture" title="Architectural style">
            <span class="material-symbols-outlined" aria-hidden="true">architecture</span>
            <span><span class="visually-hidden">Architectural style: </span>{archHeritageLabel}</span>
          </abbr>
        </div>

        {#if settlementArch.layeringMode === 'reoccupied-ruin'}
          <div class="fact-row">
            <button
              type="button"
              class="item-chip with-sign"
              data-testid="settlement-ruin-jump"
              title="Jump to ancient precursor ruins on the map"
              onclick={() =>
                store.goToCityItem(s.id, {
                  kind: 'landmark',
                  institutionId: 'ruin-1',
                  wardId: s.wards[0]?.id,
                })}
            >
              <span class="material-symbols-outlined" aria-hidden="true">castle</span>
              <span>Ruined Sanctuary</span>
            </button>
          </div>
        {/if}

        {#if settlementPolity && !hit.polity}
          <div class="settlement-polity">
            Realm: <span class="polity-name">{settlementPolity.name}</span>
          </div>
        {/if}

        {#if settlementProvince || settlementMunicipality}
          <div class="subdivision-lines">
            {#if settlementProvince}
              <div class="subdivision-row" data-testid="inspector-province">
                <span class="polity-dot" style:background-color={settlementProvince.colorHex} aria-hidden="true"></span>
                <span class="subdivision-name">{settlementProvince.fullName}</span>
                {#if settlementProvince.seatSettlementId === s.id}
                  <span class="subdivision-role">Seat</span>
                {/if}
              </div>
            {/if}
            {#if settlementMunicipality}
              <div class="subdivision-row" data-testid="inspector-municipality">
                <span class="polity-dot" style:background-color={settlementMunicipality.colorHex} aria-hidden="true"></span>
                <span class="subdivision-name">{settlementMunicipality.fullName}</span>
                {#if settlementMunicipality.seatSettlementId === s.id}
                  <span class="subdivision-role">Seat</span>
                {/if}
              </div>
            {/if}
          </div>
        {/if}


        <section class="figure-block" data-testid="inspector-wealth" aria-labelledby="inspector-wealth-label">
          <h3 class="figure-title" id="inspector-wealth-label" title="How rich the town is per person, against the other towns of this world">
            <span data-testid="inspector-character">{townSummary(bucket, character)}</span>
          </h3>
          <ol class="strata">
            {#each STRATA as stratum (stratum.id)}
              {@const share = s.economy.wealthShares[stratum.id] ?? 0}
              <li>
                <span class="stratum-plot">
                  <span class="stratum-share">{Math.round(share * 100)}%</span>
                  <span class="stratum-bar ws-{stratum.id}" style:height="{Math.max(0.125, (share / maxShare) * 4).toFixed(3)}rem"></span>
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
            {#if holyStatus && !streetHolyStatus}
              {@const supreme = holyStatus.religion.deities[0]}
              {@const litLang = liturgicalLanguageFor(holyStatus.religion)}
              {@const showLiturgical = Boolean(litLang && litLang.id !== spokenLanguages[0]?.language.id)}
              <div class="holy-callout" data-testid="inspector-holy-site">
                <div class="holy-head">
                  <span class="material-symbols-outlined holy-icon" aria-hidden="true">account_balance</span>
                  <span class="holy-role">{holyStatus.role} · {holyStatus.religion.name}</span>
                </div>
                {#if supreme || holyStatus.religion.tenets.length > 0 || showLiturgical}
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
                    {#if showLiturgical && litLang}
                      <div data-testid="inspector-liturgical-language">
                        <dt>Liturgy</dt>
                        <dd>{litLang.name}</dd>
                      </div>
                    {/if}
                  </dl>
                {/if}
              </div>
            {/if}
            <div class="faith-bar" aria-hidden="true">
              {#each faiths as entry (entry.religion.id)}
                <span
                  class="faith-bar-seg"
                  style:flex-grow={entry.share}
                  style:background-color={entry.religion.colorHex}
                  title="{entry.religion.name} ({Math.round(entry.share * 100)}%)"
                ></span>
              {/each}
            </div>
            <ul class="faith-list">
              {#each faiths as entry (entry.religion.id)}
                <li class="faith-row">
                  <span class="faith-swatch" style:background-color={entry.religion.colorHex} aria-hidden="true"></span>
                  <span class="faith-name">{entry.religion.name}</span>
                  <span class="faith-share">{Math.round(entry.share * 100)}%</span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if spokenLanguages.length > 0}
          <section class="faith-block" data-testid="inspector-languages" aria-labelledby="inspector-languages-heading">
            <h3 class="block-heading" id="inspector-languages-heading">
              <span class="material-symbols-outlined" aria-hidden="true">translate</span>
              <span>Languages</span>
            </h3>
            <div class="faith-bar" aria-hidden="true">
              {#each spokenLanguages as entry (entry.language.id)}
                <span
                  class="faith-bar-seg"
                  style:flex-grow={entry.share}
                  style:background-color={entry.language.colorHex}
                  title="{entry.language.name} ({Math.round(entry.share * 100)}%)"
                ></span>
              {/each}
            </div>
            <ul class="faith-list">
              {#each spokenLanguages as entry (entry.language.id)}
                {@const langMeta = formatLanguageMeta(entry.language, allLanguages)}
                <li class="faith-row">
                  <span class="faith-swatch" style:background-color={entry.language.colorHex} aria-hidden="true"></span>
                  <span class="faith-name">{entry.language.name}</span>
                  {#if langMeta}
                    <span class="faith-meta">{langMeta}</span>
                  {/if}
                  <span class="faith-share">{Math.round(entry.share * 100)}%</span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if settlementCultures.length > 0}
          <section class="faith-block" data-testid="inspector-cultures" aria-labelledby="inspector-cultures-heading">
            <h3 class="block-heading" id="inspector-cultures-heading">
              <span class="material-symbols-outlined" aria-hidden="true">diversity_2</span>
              <span>Cultures</span>
            </h3>
            <div class="faith-bar" aria-hidden="true">
              {#each settlementCultures as entry (entry.culture.id)}
                <span
                  class="faith-bar-seg"
                  style:flex-grow={entry.share}
                  style:background-color={entry.culture.colorHex}
                  title="{entry.culture.name} ({Math.round(entry.share * 100)}%)"
                ></span>
              {/each}
            </div>
            <ul class="faith-list">
              {#each settlementCultures as entry (entry.culture.id)}
                <li class="faith-row">
                  <span class="faith-swatch" style:background-color={entry.culture.colorHex} aria-hidden="true"></span>
                  <span class="faith-name">{entry.culture.name}</span>
                  <span class="faith-share">{Math.round(entry.share * 100)}%</span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        <div class="form-line" data-testid="settlement-physical-form">
          {formatPhysicalForm(s)}
        </div>

        {#if s.wards.length > 0}
          <div class="compact-group">
            <span class="group-label" id="inspector-wards-label" title="Wards">
              <span class="material-symbols-outlined" aria-hidden="true">holiday_village</span>
              <span class="visually-hidden">Wards</span>
            </span>
            <ul class="item-chips" aria-labelledby="inspector-wards-label" data-testid="inspector-wards">
              {#each s.wards as w (w.id)}
                {@const wTag = w.cultureTag ? formatWardCultureTag(w.cultureTag, w.cultureId, allCultures) : null}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    title={wTag ? `${formatSlugLabel(w.landUse)} · ${wTag}` : formatSlugLabel(w.landUse)}
                    onclick={() => store.goToCityItem(s.id, { kind: 'ward', wardId: w.id })}
                  >
                    {w.name}<span class="visually-hidden">, {formatSlugLabel(w.landUse)}{wTag ? `, ${wTag}` : ''}</span>
                  </button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}

        {#if topInstitutions.length > 0}
          <div class="compact-group">
            <span class="group-label" id="inspector-institutions-label" title="Institutions">
              <span class="material-symbols-outlined" aria-hidden="true">account_balance</span>
              <span class="visually-hidden">Institutions</span>
            </span>
            <ul class="item-chips" aria-labelledby="inspector-institutions-label" data-testid="inspector-institutions">
              {#each topInstitutions as inst (inst.id)}
                {@const instWard = s.wards.find((w) => w.id === inst.anchoredWardId)}
                {@const instStyle = resolveLandmarkPalimpsestStyle(settlementArch, inst.kind, instWard)}
                <li>
                  <button
                    type="button"
                    class="item-chip"
                    onclick={() => store.goToCityItem(s.id, { kind: 'landmark', institutionId: inst.id, wardId: inst.anchoredWardId })}
                  >
                    {resolveInstitutionLabel(inst.kind, instStyle, inst.scale)}{inst.tag ? ` (${inst.tag})` : ''}
                  </button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      </div>
    {/if}

    <section class="ground" aria-label="The ground here">
    <div class="context-line">
      <span data-testid="inspector-biome" class="biome-tag">{formatSlugLabel(hit.biome)}</span>
      {#if hit.polity}
        <span class="context-sep" aria-hidden="true">·</span>
        <span class="polity-inline">
          <span
            class="polity-dot"
            style:background-color={hit.polity.colorHex}
            aria-hidden="true"
          ></span>
          <span class="polity-name">{hit.polity.name}</span>
        </span>
      {:else if hit.biome === 'ocean' || hit.biome === 'lake'}
        <span class="context-sep" aria-hidden="true">·</span>
        <span class="unclaimed-label">Open Waters</span>
      {:else}
        <span class="context-sep" aria-hidden="true">·</span>
        <span class="unclaimed-label">Unclaimed Frontier</span>
      {/if}
    </div>
    {#if !hit.settlement && hit.ruralLandUse && hit.ruralLandUse !== 'none'}
      {@const luSpec = ruralLandUseSpec(hit.ruralLandUse)}
      {#if luSpec}
        <div class="subdivision-lines ground-subdivisions" data-testid="inspector-rural-land-use">
          <div class="subdivision-row">
            <span class="polity-dot" style:background-color={luSpec.colorHex} aria-hidden="true"></span>
            <span class="subdivision-name">{luSpec.label}</span>
          </div>
        </div>
      {/if}
    {/if}
    {#if !hit.settlement && (hit.province || hit.municipality)}
      <div class="subdivision-lines ground-subdivisions">
        {#if hit.province}
          <div class="subdivision-row" data-testid="inspector-ground-province">
            <span class="polity-dot" style:background-color={hit.province.colorHex} aria-hidden="true"></span>
            <span class="subdivision-name">{hit.province.fullName}</span>
          </div>
        {/if}
        {#if hit.municipality}
          <div class="subdivision-row" data-testid="inspector-ground-municipality">
            <span class="polity-dot" style:background-color={hit.municipality.colorHex} aria-hidden="true"></span>
            <span class="subdivision-name">{hit.municipality.fullName}</span>
          </div>
        {/if}
      </div>
    {/if}
    {#if !hit.settlement && hit.religions.length > 0}
      {@const groundFaithSum = hit.religions.reduce((acc, entry) => acc + entry.share, 0)}
      {@const groundFaithRemainder = Math.max(0, 1 - groundFaithSum)}
      <div class="ground-faith-block tabular" data-testid="inspector-ground-religion">
        <div class="block-heading">
          <span class="material-symbols-outlined" aria-hidden="true">flare</span>
          <span>Religions</span>
        </div>
        <div class="faith-bar compact" aria-hidden="true">
          {#each hit.religions as entry (entry.religion.id)}
            <span
              class="faith-bar-seg"
              style:flex-grow={entry.share}
              style:background-color={entry.religion.colorHex}
              title="{entry.religion.name} ({Math.round(entry.share * 100)}%)"
            ></span>
          {/each}
          {#if groundFaithRemainder >= 0.02}
            <span
              class="faith-bar-seg faith-bar-other"
              style:flex-grow={groundFaithRemainder}
              title="Other minor faiths ({Math.round(groundFaithRemainder * 100)}%)"
            ></span>
          {/if}
        </div>
        <ul class="faith-list">
          {#each hit.religions as entry (entry.religion.id)}
            <li class="faith-row">
              <span class="faith-swatch" style:background-color={entry.religion.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{entry.religion.name}</span>
              <span class="faith-share">{Math.round(entry.share * 100)}%</span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
    {#if !hit.settlement && hit.languages.length > 0}
      {@const groundLangSum = hit.languages.reduce((acc, entry) => acc + entry.share, 0)}
      {@const groundLangRemainder = Math.max(0, 1 - groundLangSum)}
      {@const allLanguages = store.summary?.languages ?? []}
      <div class="ground-faith-block tabular" data-testid="inspector-ground-languages">
        <div class="block-heading">
          <span class="material-symbols-outlined" aria-hidden="true">translate</span>
          <span>Languages</span>
        </div>
        <div class="faith-bar compact" aria-hidden="true">
          {#each hit.languages as entry (entry.language.id)}
            <span
              class="faith-bar-seg"
              style:flex-grow={entry.share}
              style:background-color={entry.language.colorHex}
              title="{entry.language.name} ({Math.round(entry.share * 100)}%)"
            ></span>
          {/each}
          {#if groundLangRemainder >= 0.02}
            <span
              class="faith-bar-seg faith-bar-other"
              style:flex-grow={groundLangRemainder}
              title="Other minor languages ({Math.round(groundLangRemainder * 100)}%)"
            ></span>
          {/if}
        </div>
        <ul class="faith-list">
          {#each hit.languages as entry (entry.language.id)}
            {@const langMeta = formatLanguageMeta(entry.language, allLanguages)}
            <li class="faith-row">
              <span class="faith-swatch" style:background-color={entry.language.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{entry.language.name}</span>
              {#if langMeta}
                <span class="faith-meta">{langMeta}</span>
              {/if}
              <span class="faith-share">{Math.round(entry.share * 100)}%</span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
    {#if !hit.settlement && hit.cultures.length > 0}
      {@const groundCultureSum = hit.cultures.reduce((acc, entry) => acc + entry.share, 0)}
      {@const groundCultureRemainder = Math.max(0, 1 - groundCultureSum)}
      <div class="ground-faith-block tabular" data-testid="inspector-ground-cultures">
        <div class="block-heading">
          <span class="material-symbols-outlined" aria-hidden="true">diversity_2</span>
          <span>Cultures</span>
        </div>
        <div class="faith-bar compact" aria-hidden="true">
          {#each hit.cultures as entry (entry.culture.id)}
            <span
              class="faith-bar-seg"
              style:flex-grow={entry.share}
              style:background-color={entry.culture.colorHex}
              title="{entry.culture.name} ({Math.round(entry.share * 100)}%)"
            ></span>
          {/each}
          {#if groundCultureRemainder >= 0.02}
            <span
              class="faith-bar-seg faith-bar-other"
              style:flex-grow={groundCultureRemainder}
              title="Other minor cultures ({Math.round(groundCultureRemainder * 100)}%)"
            ></span>
          {/if}
        </div>
        <ul class="faith-list">
          {#each hit.cultures as entry (entry.culture.id)}
            <li class="faith-row">
              <span class="faith-swatch" style:background-color={entry.culture.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{entry.culture.name}</span>
              <span class="faith-share">{Math.round(entry.share * 100)}%</span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
    {#if !hit.settlement && hit.substrateCulture}
      <p class="substrate-note" data-testid="inspector-ground-substrate">
        {formatSubstrateSummary(hit.substrateCulture)}
      </p>
    {/if}

    <div class="telemetry-row tabular">
      <abbr
        class="metric-chip"
        title="Elevation above sea level"
        data-testid="metric-elevation"
      >
        <span class="material-symbols-outlined" aria-hidden="true">elevation</span>
        <span>{formatElevation(hit.elevationMeters, store.distanceUnit)}</span>
      </abbr>

      <abbr
        class="metric-chip"
        title="Mean annual temperature"
        data-testid="metric-temperature"
      >
        <span class="material-symbols-outlined" aria-hidden="true">device_thermostat</span>
        <span>{formatTemperature(hit.tempMeanC, store.tempUnit)}</span>
      </abbr>

      <abbr
        class="metric-chip"
        title="Annual precipitation"
        data-testid="metric-precipitation"
      >
        <span class="material-symbols-outlined" aria-hidden="true">rainy</span>
        <span>{formatPrecipitation(hit.precipMm, store.distanceUnit)}</span>
      </abbr>

      {#if hit.seismicHazard > 0}
        <abbr
          class="metric-chip"
          title="Seismic hazard ({hit.tectonicPlateName ?? 'Tectonic zone'})"
          data-testid="metric-seismic"
        >
          <span class="material-symbols-outlined" aria-hidden="true">landscape</span>
          <span>Seismic: {formatSlugLabel(hit.seismicHazardLevel)}</span>
        </abbr>
      {/if}
    </div>

    <div class="linear-features-slot" data-testid="inspector-linear-slot">
      {#if showRiver || showRoute}
        {#if showRiver && hit.river}
          <span class="feature-badge" data-testid="inspector-river">
            <span class="material-symbols-outlined" aria-hidden="true">water</span>
            <span class="badge-label">{hit.river.name}</span>
          </span>
        {/if}
        {#if showRoute && hit.route}
          {@const rt = formatRouteSummary(hit.route, hit.routeServiceKinds, hit.routeHasExpress)}
          <span class="feature-badge" data-testid="inspector-route">
            {#if rt.icon === null}
              <AirshipIcon />
            {:else}
              <span class="material-symbols-outlined" aria-hidden="true">{rt.icon}</span>
            {/if}
            <span class="badge-label">{rt.label}</span>
          </span>
        {/if}
      {:else}
        <span class="landform-hint">
          <span class="material-symbols-outlined" aria-hidden="true">landscape</span>
          <span>{formatLandformHint(hit.biome, hit.elevationMeters)}</span>
        </span>
      {/if}
    </div>
    </section>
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
    <!-- Immediately after its trigger so browsers add no implicit aria-details -->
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
  /* A popover in the top layer, tethered to the place inspected (the map's `--map-inspected` anchor).
     The card itself does not scroll: the close button stays put while the body scrolls under it. */
  .inspector-card {
    width: 22.5rem;
    max-width: calc(100% - 1.5rem);
    max-height: min(17.5rem, calc(100% - 1.5rem));
    padding: 0;
    overflow: hidden;
    color: var(--text-primary);
    font-size: 0.75rem;
    line-height: 1.35;
    position-anchor: --map-inspected;
    /* Hidden while the place it describes is off the map's edge. */
    position-visibility: anchor-visible;
  }

  .inspector-card:popover-open {
    display: flex;
    flex-direction: column;
  }

  /* Tethered only where the browser can: elsewhere the popover keeps its default place, centred. */
  @supports (position-area: block-end) {
    .inspector-card {
      inset: auto;
      margin: 1rem;
      position-area: block-end;
      position-try-fallbacks: flip-block, inline-end, inline-start;
    }

    /* The focus ring or frame reaches about 1.25rem below the place (MapA11yContent.svelte). */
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
    min-height: 0;
    overflow-y: auto;
    scrollbar-gutter: stable;
    padding: 0.75rem;
    display: flex;
    flex-direction: column;
  }

  /* Focus in the scrolling body is shown round the whole card, whose outline follows its corners. */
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
    gap: 0.5rem;
    min-height: 2.75rem;
    padding: 0.5rem 2.75rem 0.5rem 0.75rem;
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
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 500;
    color: var(--text-primary);
  }

  .inspector-head .tier-pill {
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

  .fact-list {
    margin: 0;
    display: grid;
    gap: 0.25rem;
  }

  .fact-list > div {
    display: flex;
    justify-content: space-between;
    gap: 0.75rem;
  }

  .fact-list dt {
    color: var(--text-secondary);
  }

  .fact-list dd {
    margin: 0;
    color: var(--text-primary);
    text-align: right;
  }

  .rural-site-card {
    display: grid;
    gap: 0.5rem;
  }

  .subject-detail {
    margin: 0 0 0.5rem;
    color: var(--text-secondary);
  }

  /* The ground the thing stands on comes after the thing itself. */
  .ground {
    margin-top: 0.75rem;
    border-top: 1px solid var(--border-subtle);
    padding-top: 0.75rem;
  }

  .ground:first-child {
    margin-top: 0;
    border-top: 0;
    padding-top: 0;
  }

  .settlement-card.leads {
    margin-top: 0;
    border-top: 0;
    padding-top: 0;
  }

  .close-btn:hover {
    color: var(--accent-brass);
  }

  .context-line {
    padding-bottom: 0.5rem;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.75rem;
    overflow: hidden;
    white-space: nowrap;
  }

  .biome-tag {
    font-size: 0.75rem;
    font-weight: 400;
    color: var(--text-primary);
    flex-shrink: 0;
  }

  .context-sep {
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .polity-inline {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
    overflow: hidden;
  }

  .polity-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
    flex-shrink: 0;
  }

  .polity-name {
    color: var(--accent-brass);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .unclaimed-label {
    color: var(--text-secondary);
    font-size: 0.75rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .telemetry-row {
    width: 100%;
    padding-bottom: 0.5rem;
    border-bottom: 1px solid var(--border-subtle);
    display: grid;
    grid-template-columns: 6.25rem 5.5rem 1fr;
    align-items: center;
    overflow: hidden;
    white-space: nowrap;
  }

  abbr.metric-chip {
    justify-self: start;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 0.75rem;
    text-decoration: none;
    border: none;
    cursor: help;
    pointer-events: auto;
    font-variant-numeric: tabular-nums;
  }

  abbr.metric-chip .material-symbols-outlined {
    color: var(--accent-brass);
  }

  .linear-features-slot {
    padding-top: 0.5rem;
    height: 2.25rem;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0.5rem;
    overflow: hidden;
  }

  .feature-badge {
    height: 1.75rem;
    min-width: 0;
    flex: 0 1 auto;
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0 0.5rem;
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    font-size: 0.75rem;
    color: var(--text-primary);
    overflow: hidden;
    white-space: nowrap;
  }

  .feature-badge .material-symbols-outlined,
  .feature-badge :global(.airship-icon) {
    color: var(--accent-sage);
    flex-shrink: 0;
  }

  .badge-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .landform-hint {
    height: 1.75rem;
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    color: var(--text-muted);
    font-size: 0.75rem;
    white-space: nowrap;
  }

  .landform-hint .material-symbols-outlined {
    color: var(--text-muted);
  }

  .settlement-card {
    margin-top: 0.5rem;
    border-top: 1px solid var(--border-subtle);
    padding-top: 0.5rem;
    display: grid;
    gap: 0.5rem;
  }

  .settlement-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.5rem;
  }

  .settlement-title-group {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .city-icon {
    color: var(--accent-brass);
  }

  .settlement-name {
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 500;
    color: var(--text-primary);
  }

  .tier-pill {
    font-size: 0.75rem;
    font-weight: 400;
    color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.14);
    border: 1px solid rgba(212, 180, 117, 0.35);
    border-radius: 99rem;
    padding: 0 0.5rem;
  }

  .pop-label {
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .settlement-polity,
  .culture-style-line,
  .form-line {
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .subdivision-lines {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .ground-subdivisions {
    margin-top: 0.25rem;
  }

  .subdivision-row {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .subdivision-name {
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .subdivision-role {
    font-size: 0.75rem;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .culture-style-line {
    color: var(--accent-brass);
    font-weight: 500;
  }

  .street-focus {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    padding: 0.25rem 0.5rem;
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    font-size: 0.75rem;
  }

  .focus-landmark {
    color: var(--accent-brass);
    font-weight: 500;
  }

  .focus-building {
    color: var(--text-primary);
  }

  .focus-ward {
    color: var(--text-secondary);
  }

  .focus-item + .focus-ward::before {
    content: '·';
    margin-right: 0.25rem;
    color: var(--text-muted);
  }

  .figure-block {
    display: grid;
    gap: 0.25rem;
  }

  .figure-title {
    margin: 0;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-primary);
  }

  .trade-lines {
    margin: 0.25rem 0 0;
    display: grid;
    gap: 0.25rem;
  }

  .trade-lines > div {
    display: flex;
    gap: 0.5rem;
  }

  .trade-lines dt {
    flex: 0 0 2.5rem;
    color: var(--text-secondary);
  }

  .trade-lines dd {
    margin: 0;
    color: var(--text-primary);
  }

  /* Five columns, richest first: the share above, a bar as tall as the share, the stratum's name below. */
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

  /* The plot: 4rem tall for the tallest bar, with room above it for its value, standing on a baseline. */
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
    color: var(--text-primary);
  }

  .stratum-bar {
    width: 100%;
    max-height: 4rem;
    flex: 0 0 auto;
    border-radius: 2px 2px 0 0;
  }

  .stratum-label {
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .ws-elite {
    background: #e5c67b;
  }
  .ws-affluent {
    background: #9fc08e;
  }
  .ws-modest {
    background: #6c93b8;
  }
  .ws-poor {
    background: #8e7968;
  }
  .ws-destitute {
    background: #594b47;
  }

  .realm-faith-row,
  .realm-language-row {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding-top: 0.25rem;
    padding-bottom: 0.25rem;
    font-size: 0.75rem;
    min-width: 0;
  }

  .street-religion-row {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.75rem;
    min-width: 0;
  }

  .street-focus-block {
    display: grid;
    gap: 0.5rem;
  }

  .street-religion-section {
    display: grid;
    gap: 0.25rem;
  }

  .religion-facts {
    margin: 0;
    display: grid;
    grid-template-columns: auto 1fr;
    column-gap: 0.75rem;
    row-gap: 0.25rem;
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

  .realm-row-icon {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  .realm-inline-list {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .realm-inline-item {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .ground-faith-block {
    display: grid;
    gap: 0.25rem;
    padding-bottom: 0.5rem;
  }

  .faith-block {
    display: grid;
    gap: 0.5rem;
    padding: 0.5rem;
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 0.25rem;
  }

  .block-heading {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 0.25rem;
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

  .faith-bar.compact {
    height: 0.25rem;
  }

  .faith-bar-seg {
    flex-basis: 0;
    min-width: 0;
  }

  .faith-bar-seg + .faith-bar-seg {
    box-shadow: inset 1px 0 0 rgba(0, 0, 0, 0.35);
  }

  .faith-bar-other {
    background: var(--border-subtle);
  }

  .holy-callout {
    display: grid;
    gap: 0.25rem;
    padding-bottom: 0.5rem;
    border-bottom: 1px solid var(--border-subtle);
  }

  .holy-head {
    display: flex;
    align-items: center;
    gap: 0.25rem;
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
    gap: 0.25rem;
  }

  .faith-row {
    display: flex;
    align-items: center;
    gap: 0.25rem;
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

  .substrate-note {
    margin: 0.25rem 0 0;
    font-size: 0.75rem;
    color: var(--text-secondary);
    font-style: italic;
  }

  .item-chip.with-sign {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }

  .item-chip.with-sign .material-symbols-outlined {
    color: var(--accent-brass);
  }

  .compact-group {
    font-size: 0.75rem;
    color: var(--text-secondary);
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: start;
    gap: 0.5rem;
  }

  .group-label {
    padding-top: 0.25rem;
    color: var(--accent-brass);
  }

  .fact-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
  }

  .item-chips {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .item-chip {
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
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
    padding: 1.75rem 0;
    display: flex;
    align-items: center;
    color: var(--text-secondary);
    font-size: 0.75rem;
  }
</style>
