<script lang="ts">
  let { class: className = '' }: { class?: string } = $props();
</script>

<svg
  class="airship-icon {className}"
  width="1em"
  height="1em"
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.35"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d="M12 2.5C7.8 2.5 5 5.4 5 9.2c0 3.3 2.3 5.8 4.3 7.3h5.4c2-1.5 4.3-4 4.3-7.3 0-3.8-2.8-6.7-7-6.7Z" />
  <path d="M12 2.5c-2 1.8-2.8 4.2-2.8 6.7 0 2.6.8 5 1.6 7.3" />
  <path d="M12 2.5c2 1.8 2.8 4.2 2.8 6.7 0 2.6-.8 5-1.6 7.3" />
  <path d="M10 16.5l.5 2.3M14 16.5l-.5 2.3" />
  <rect x="9.5" y="18.8" width="5" height="2.7" rx="0.7" />
</svg>

<style>
  .airship-icon {
    font-size: 20px;
    display: inline-block;
    flex-shrink: 0;
    vertical-align: -0.15em;
  }
</style>
