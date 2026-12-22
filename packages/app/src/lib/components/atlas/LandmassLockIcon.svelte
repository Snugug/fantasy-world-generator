<script lang="ts">
  let { locked }: { locked: boolean } = $props();

  const uid = $props.id();
  const maskId = `landmass-lock-cutout-${uid}`;

  // Official Material Symbols Outlined (wght=300, matching wght=200 GRAD=200 optical stroke)
  // `vpn_lock` globe subpath — masked cleanly around the enlarged padlock below.
  const GLOBE_PATH =
    'M331.5-129.46q-69.35-29.46-120.96-80.77-51.62-51.31-81.08-120.66Q100-400.23 100-480q0-79.77 29.46-149.11 29.46-69.35 80.27-120.66 50.81-51.31 119.23-80.77Q397.39-860 474.92-860q41.16 0 82.93 7.73 41.76 7.73 66.92 18.35v59.31q0 33.61-25.54 59.34-25.54 25.73-59.54 25.73H434.92v80q0 18.23-13.11 31.35-13.12 13.11-31.35 13.11h-80V-480H560q19.23 0 32.15 13.12 12.93 13.11 12.93 31.96v125.07h40q28.61 0 50.54 16 21.92 16 29.92 41.62 43.46-48.31 66.27-106.04 22.8-57.73 22.8-118.88 0-13.85-.61-32.08-.62-18.23-2.62-30.46h45q2 10 2.81 26.5t.81 32.57q0 79.77-29.46 149.43-29.46 69.65-80.77 120.96-51.31 51.31-120.35 80.77Q560.38-100 480.62-100q-79.77 0-149.12-29.46Zm103.42-12.85v-87.54q-33 0-56.5-23.5t-23.5-56.5v-40L152.77-552q-4 21.85-5.69 37.12-1.69 15.26-1.69 32.65 0 130.92 82.23 226.81 82.23 95.88 207.3 113.11Z';

  // Enlarged padlock (~1.4× larger than stock `vpn_lock` for 20px legibility), closed shackle
  const LOCK_CLOSED_PATH =
    'M618-488q-16 0-27-11t-11-27v-176q0-16 11-27t27-11h18v-48q0-42 29-71t71-29q42 0 71 29t29 71v48h18q16 0 27 11t11 27v176q0 16-11 27t-27 11H618Zm62-252h112v-48q0-23-16.5-39.5T736-844q-23 0-39.5 16.5T680-788v48Z';

  // Same enlarged padlock body with only the shackle swung open to the right (`lock_open_right`)
  const LOCK_OPEN_RIGHT_PATH =
    'M618-488q-16 0-27-11t-11-27v-176q0-16 11-27t27-11h134v-48q0-41 28.5-69.5T850-886q41 0 69.5 28.5T948-788h-44q0-22.5-15.5-38.5T850-842q-23 0-38.5 16T796-788v48h58q16 0 27 11t11 27v176q0 16-11 27t-27 11H618Z';

  let lockPath = $derived(locked ? LOCK_CLOSED_PATH : LOCK_OPEN_RIGHT_PATH);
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
      <path d={lockPath} fill="black" stroke="black" stroke-width="110" stroke-linejoin="round" />
    </mask>
  </defs>
  <path d={GLOBE_PATH} mask="url(#{maskId})" />
  <path d={lockPath} />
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
