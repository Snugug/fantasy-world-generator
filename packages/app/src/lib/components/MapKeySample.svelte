<script lang="ts">
  import type { LegendSample } from '../map-legend.js';

  let { sample }: { sample: LegendSample } = $props();

  // A 48 by 14 px strip; lines run along y = 7. Each pattern is the map's own (default-shaders.ts)
  // drawn small: the same order of casing and core, the same rhythm of dashes, ticks and beads.
  const W = 48;
  const Y = 7;
  const PAD = 3.5;
  const SLEEPERS = [7, 14, 21, 28, 35, 41];
</script>

<svg class="sample" viewBox="0 0 {W} 14" width={W} height="14" aria-hidden="true" focusable="false">
  {#if sample.kind === 'swatch'}
    <rect x="18" y="1" width="12" height="12" rx="3" fill={sample.color} stroke="rgba(255,255,255,0.24)" />
  {:else if sample.kind === 'swatch-hatch'}
    <rect x="18" y="1" width="12" height="12" rx="3" fill={sample.color} stroke="rgba(255,255,255,0.24)" />
    <path d="M19 6l5-5M22 13l7-7" stroke={sample.accent} stroke-width="2" stroke-linecap="round" />
    {#if sample.tertiary}
      <path d="M19 11l10-10" stroke={sample.tertiary} stroke-width="1.6" stroke-linecap="round" />
    {:else}
      <path d="M19 12l10-10" stroke={sample.accent} stroke-width="2" stroke-linecap="round" />
    {/if}
  {:else if sample.kind === 'marker'}
    {#if sample.shape === 'star'}
      <path
        d="M24 1.2l1.72 3.74 4.08.48-3.02 2.8.8 4.03L24 10.24l-3.58 2.01.8-4.03-3.02-2.8 4.08-.48z"
        fill="currentColor"
      />
    {:else if sample.shape === 'ring-dot'}
      <circle cx="24" cy={Y} r="4.6" fill="none" stroke="currentColor" stroke-width="1.3" />
      <circle cx="24" cy={Y} r="2" fill="currentColor" />
    {:else if sample.shape === 'dot'}
      <circle cx="24" cy={Y} r="3" fill="currentColor" />
    {:else if sample.shape === 'volcano-active'}
      <path d="M18.2 11.8L22.2 2.5L24 4.4L25.8 2.5L29.8 11.8Z" fill="#c72e1f" />
    {:else if sample.shape === 'volcano-dormant'}
      <path d="M18.2 11.8L22.2 2.5L24 4.4L25.8 2.5L29.8 11.8Z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
    {:else if sample.shape === 'rural-agriculture'}
      <polygon points="24,1.6 29.4,7 24,12.4 18.6,7" fill="#c7953b" stroke="#efe9dc" stroke-width="1" />
    {:else if sample.shape === 'rural-orchard'}
      <circle cx="24" cy="5.4" r="3.6" fill="#be5578" stroke="#efe9dc" stroke-width="0.9" />
      <line x1="24" y1="8.8" x2="24" y2="12.5" stroke="#efe9dc" stroke-width="1.5" stroke-linecap="round" />
    {:else if sample.shape === 'rural-livestock'}
      <circle cx="24" cy={Y} r="4.4" fill="none" stroke="#6db35f" stroke-width="1.8" />
      <circle cx="24" cy={Y} r="1.4" fill="#efe9dc" />
    {:else if sample.shape === 'rural-mining'}
      <path d="M20.2 3.2L27.8 10.8M27.8 3.2L20.2 10.8" stroke="#efe9dc" stroke-width="2.1" stroke-linecap="round" />
      <path d="M20.2 3.2L27.8 10.8M27.8 3.2L20.2 10.8" stroke="#5a4f4a" stroke-width="1.1" stroke-linecap="round" />
    {:else if sample.shape === 'rural-industry'}
      <circle cx="24" cy={Y} r="4.1" fill="#c86842" stroke="#efe9dc" stroke-width="1" />
      <circle cx="24" cy={Y} r="1.5" fill="#151a22" />
    {:else}
      <circle cx="24" cy={Y} r="2.6" fill="none" stroke="currentColor" stroke-width="1.3" />
    {/if}
  {:else}
    <rect
      class="line-backdrop"
      x="0.5"
      y="0.5"
      width={W - 1}
      height="13"
      rx="3"
      fill={sample.backdrop ?? '#f0ede3'}
      stroke="rgba(255,255,255,0.24)"
    />
    {#if sample.pattern === 'solid'}
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.color} stroke-width={sample.widthPx ?? 2} stroke-linecap="round" />
    {:else if sample.pattern === 'dashed'}
      <line
        x1={PAD}
        y1={Y}
        x2={W - PAD}
        y2={Y}
        stroke={sample.color}
        stroke-width={sample.widthPx ?? 2}
        stroke-dasharray={(sample.dash ?? [6, 4]).join(' ')}
      />
    {:else if sample.pattern === 'cased'}
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.color} stroke-width={sample.widthPx ?? 5} />
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.accent} stroke-width={(sample.widthPx ?? 5) * 0.52} />
    {:else if sample.pattern === 'border'}
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.accent} stroke-width="6" stroke-linecap="round" />
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.color} stroke-width="2.2" stroke-linecap="round" />
    {:else if sample.pattern === 'border-province'}
      <!-- Dash–dot in a continuous light halo, matching LINE_DEFAULT_FRAGMENT_GLSL mode 2 (20 px period). -->
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.accent} stroke-width="5.2" stroke-linecap="round" />
      {#each [4, 24] as x0 (x0)}
        <line x1={x0} y1={Y} x2={x0 + 9} y2={Y} stroke={sample.color} stroke-width="2" stroke-linecap="round" />
        <circle cx={x0 + 14.5} cy={Y} r="1.4" fill={sample.color} />
      {/each}
    {:else if sample.pattern === 'border-municipality'}
      <!-- Dash–double-dot in a continuous delicate halo, matching LINE_DEFAULT_FRAGMENT_GLSL mode 3 (24 px period). -->
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.accent} stroke-width="4.4" stroke-linecap="round" />
      {#each [4, 26] as x0 (x0)}
        <line x1={x0} y1={Y} x2={x0 + 6} y2={Y} stroke={sample.color} stroke-width="1.6" stroke-linecap="round" />
        <circle cx={x0 + 11} cy={Y} r="1.15" fill={sample.color} />
        <circle cx={x0 + 16} cy={Y} r="1.15" fill={sample.color} />
      {/each}
    {:else if sample.pattern === 'rail'}
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.accent} stroke-width="6" />
      {#each SLEEPERS as x (x)}
        <line x1={x} y1="2.1" x2={x} y2="11.9" stroke={sample.accent} stroke-width="3" />
        <line x1={x} y1="2.6" x2={x} y2="11.4" stroke={sample.color} stroke-width="1.8" />
      {/each}
      <line x1={PAD} y1="5.2" x2={W - PAD} y2="5.2" stroke={sample.color} stroke-width="1.1" />
      <line x1={PAD} y1="8.8" x2={W - PAD} y2="8.8" stroke={sample.color} stroke-width="1.1" />
    {:else if sample.pattern === 'tunnel'}
      <line x1="7" y1={Y} x2={W - 7} y2={Y} stroke={sample.accent} stroke-width="3.6" stroke-dasharray="5.2 3.8" />
      <line x1="7" y1={Y} x2={W - 7} y2={Y} stroke={sample.color} stroke-opacity="0.7" stroke-width="2.2" stroke-dasharray="5.2 3.8" />
      {#each [6, W - 6] as x (x)}
        <line x1={x} y1="2" x2={x} y2="12" stroke={sample.accent} stroke-width="3.2" />
        <line x1={x} y1="2.5" x2={x} y2="11.5" stroke={sample.color} stroke-width="1.9" />
      {/each}
    {:else if sample.pattern === 'services'}
      {#each [{ y: 4.8, colour: sample.color }, { y: 9.2, colour: sample.accent }] as { y, colour } (y)}
        <line x1={PAD} y1={y} x2={W - PAD} y2={y} stroke={sample.casing} stroke-width="3.8" stroke-linecap="round" />
        <line x1={PAD} y1={y} x2={W - PAD} y2={y} stroke={colour} stroke-width="2.7" stroke-linecap="round" />
      {/each}
    {:else if sample.pattern === 'express'}
      <!-- A double line: two bands of the service's colour either side of a light rule, in a light casing. -->
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.casing} stroke-width="5.6" stroke-linecap="round" />
      <line x1={PAD + 0.5} y1={Y} x2={W - PAD - 0.5} y2={Y} stroke={sample.color} stroke-width="4.4" stroke-linecap="round" />
      <line x1={PAD + 0.5} y1={Y} x2={W - PAD - 0.5} y2={Y} stroke={sample.accent} stroke-width="1.2" />
    {:else if sample.pattern === 'goods'}
      <!-- A chain of wagons in the service's colour, light couplings between, in a dark casing. -->
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.casing} stroke-width="4.8" stroke-linecap="round" />
      <line x1={PAD + 0.5} y1={Y} x2={W - PAD - 0.5} y2={Y} stroke={sample.accent} stroke-width="3.2" />
      <line x1={PAD + 0.5} y1={Y} x2={W - PAD - 0.5} y2={Y} stroke={sample.color} stroke-width="3.2" stroke-dasharray="4.6 1.9" />
    {:else if sample.pattern === 'airship'}
      {#each [3, 25] as x0 (x0)}
        <line x1={x0 + 1} y1={Y} x2={x0 + 12.5} y2={Y} stroke={sample.accent} stroke-width="4.4" />
        <line x1={x0 + 1.5} y1={Y} x2={x0 + 12} y2={Y} stroke={sample.color} stroke-width="2.4" />
        <path d="M{x0 + 13.4} {Y}l3.4-3.3 3.4 3.3-3.4 3.3z" fill={sample.accent} />
        <path d="M{x0 + 14.6} {Y}l2.2-2.1 2.2 2.1-2.2 2.1z" fill={sample.color} />
      {/each}
    {:else if sample.pattern === 'teleport'}
      <line x1={PAD} y1={Y} x2={W - PAD} y2={Y} stroke={sample.color} stroke-opacity="0.55" stroke-width="1.6" />
      {#each [4, 24] as x0 (x0)}
        <line x1={x0 + 1} y1={Y} x2={x0 + 10.5} y2={Y} stroke={sample.accent} stroke-width="4" />
        <line x1={x0 + 1.5} y1={Y} x2={x0 + 10} y2={Y} stroke={sample.color} stroke-width="2.2" />
        <path d="M{x0 + 11.4} {Y}l2.5-2.8 2.5 2.8-2.5 2.8z" fill={sample.accent} />
        <path d="M{x0 + 12.3} {Y}l1.6-1.8 1.6 1.8-1.6 1.8z" fill={sample.color} />
      {/each}
    {/if}
  {/if}
</svg>

<style>
  .sample {
    flex-shrink: 0;
    display: block;
    color: var(--text-primary);
    overflow: visible;
    forced-color-adjust: none;
  }
</style>
