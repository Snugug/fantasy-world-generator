<script lang="ts">
  let { locked }: { locked: boolean } = $props();

  const uid = $props.id();
  const maskId = `landmass-lock-cutout-${uid}`;

  // Official Material Symbols Outlined (wght=300) `public` globe — cleanly masked around the
  // globe_clock-proportioned upper-right padlock so the cutout halo is completely uniform.
  const GLOBE_PATH =
    'M331.86-129.92q-69.37-29.92-120.68-81.21-51.31-51.29-81.25-120.63Q100-401.1 100-479.93q0-78.84 29.92-148.21t81.21-120.68q51.29-51.31 120.63-81.25Q401.1-860 479.93-860q78.84 0 148.21 29.92t120.68 81.21q51.31 51.29 81.25 120.63Q860-558.9 860-480.07q0 78.84-29.92 148.21t-81.21 120.68q-51.29 51.31-120.63 81.25Q558.9-100 480.07-100q-78.84 0-148.21-29.92Zm105.91-16.85v-80.85q-34.68 0-58.46-25.23-23.77-25.23-23.77-59.84v-42.85L154-557.08q-4.23 19.23-6.42 38.38-2.19 19.14-2.19 38.79 0 127.6 83.15 222.87 83.15 95.27 209.23 110.27Zm289.38-106.46q42.85-46.85 65.16-105.35 22.3-58.5 22.3-121.56 0-103.93-56.84-189.28-56.85-85.35-152.69-124.19v18.51q0 34.49-23.78 59.72-23.77 25.23-58.45 25.23h-85.08v85.07q0 17.17-12.92 28.28-12.93 11.11-29.79 11.11h-82.37V-480h253q17.17 0 28.28 12.62 11.11 12.61 11.11 29.61v125.08h42.06q28.4 0 50.24 16.57 21.84 16.58 29.77 42.89Z';

  const KEYHOLE_CUTOUT = 'M704-546a34 34 0 1 0 0-68a34 34 0 1 0 0 68Z';

  // Upper-right padlock sized to match `globe_clock`'s badge footprint (~368×450 in 960×960)
  const LOCK_CLOSED_OUTER =
    'M562-440q-18 0-30-12t-12-30v-196q0-18 12-30t30-12h26v-54a116 116 0 0 1 232 0v54h26q18 0 30 12t12 30v196q0 18-12 30t-30 12Z';
  const LOCK_CLOSED_PATH = `${LOCK_CLOSED_OUTER}M638-720h132v-54a66 66 0 0 0-132 0v54Z${KEYHOLE_CUTOUT}`;

  // Identical lock body with only the shackle swung open to the right (`lock_open_right`)
  const LOCK_OPEN_RIGHT_OUTER =
    'M562-440q-18 0-30-12t-12-30v-196q0-18 12-30t30-12h158v-54a116 116 0 0 1 232 0h-50a66 66 0 0 0-132 0v54h76q18 0 30 12t12 30v196q0 18-12 30t-30 12Z';
  const LOCK_OPEN_RIGHT_PATH = `${LOCK_OPEN_RIGHT_OUTER}${KEYHOLE_CUTOUT}`;

  let lockPath = $derived(locked ? LOCK_CLOSED_PATH : LOCK_OPEN_RIGHT_PATH);
  let maskCutoutPath = $derived(locked ? LOCK_CLOSED_OUTER : LOCK_OPEN_RIGHT_OUTER);
</script>

<svg
  class="landmass-lock-icon"
  viewBox="0 -960 960 960"
  width="20"
  height="20"
  fill="currentColor"
  aria-hidden="true"
  focusable="false"
>
  <defs>
    <mask id={maskId}>
      <rect x="0" y="-960" width="960" height="960" fill="white" />
      <path d={maskCutoutPath} fill="black" stroke="black" stroke-width="130" stroke-linejoin="round" />
    </mask>
  </defs>
  <path d={GLOBE_PATH} mask="url(#{maskId})" />
  <path d={lockPath} fill-rule="evenodd" />
</svg>

<style>
  .landmass-lock-icon {
    display: block;
    width: 1.25rem;
    height: 1.25rem;
    flex-shrink: 0;
    pointer-events: none;
  }
</style>
