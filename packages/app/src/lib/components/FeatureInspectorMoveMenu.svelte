<script lang="ts">
  import type { FeatureInspectorView } from './FeatureInspector.view.svelte.js';

  let { view }: { view: FeatureInspectorView } = $props();
</script>

{#if view.dragReady}
  <button
    bind:this={view.handleEl}
    id="inspector-drag-handle"
    type="button"
    class="drag-handle-btn"
    class:dragging={view.dragging}
    data-testid="inspector-drag-handle"
    aria-label="Move inspector. Drag, use arrow keys, or press Enter for move options."
    aria-haspopup="menu"
    aria-expanded={view.moveMenuOpen ? 'true' : 'false'}
    title="Move inspector (drag, arrow keys, or click)"
    commandfor="inspector-move-menu"
    command="toggle-popover"
    onpointerdown={view.startPointerDrag}
    onpointermove={view.onPointerMove}
    onpointerup={view.endPointerDrag}
    onpointercancel={view.endPointerDrag}
    onlostpointercapture={view.endPointerDrag}
    ondblclick={view.onHandleDoubleClick}
    onclick={view.onHandleClick}
    onkeydown={view.onHandleKeyDown}
  ></button>
  <!-- Immediately after its trigger so browsers add no implicit aria-details -->
  <div
    bind:this={view.moveMenuEl}
    id="inspector-move-menu"
    class="studio-panel move-menu-popover"
    data-testid="inspector-move-menu"
    popover="auto"
    ontoggle={view.onMoveMenuToggle}
    oncommand={view.onMoveMenuCommand}
  >
    <!-- Nested focusgroup, not on the popover itself (native focusgroup infers menu role) -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      bind:this={view.moveMenuGroupEl}
      class="move-menu-group"
      focusgroup="menu nomemory"
      aria-labelledby="inspector-drag-handle"
      onkeydown={view.onMoveMenuKeyDown}
    >
      <button type="button" data-testid="inspector-move-up" onclick={() => view.runMenuStep('up')}>
        <span>Move up</span><span class="hint" aria-hidden="true">↑</span>
      </button>
      <button type="button" data-testid="inspector-move-down" onclick={() => view.runMenuStep('down')}>
        <span>Move down</span><span class="hint" aria-hidden="true">↓</span>
      </button>
      <button type="button" data-testid="inspector-move-left" onclick={() => view.runMenuStep('left')}>
        <span>Move left</span><span class="hint" aria-hidden="true">←</span>
      </button>
      <button type="button" data-testid="inspector-move-right" onclick={() => view.runMenuStep('right')}>
        <span>Move right</span><span class="hint" aria-hidden="true">→</span>
      </button>
      <hr />
      <button type="button" data-testid="inspector-dock-top" onclick={() => view.runMenuDock('top')}>
        <span>Dock top</span>
      </button>
      <button type="button" data-testid="inspector-dock-bottom" onclick={() => view.runMenuDock('bottom')}>
        <span>Dock bottom</span>
      </button>
      <button type="button" data-testid="inspector-dock-left" onclick={() => view.runMenuDock('left')}>
        <span>Dock left</span>
      </button>
      <button type="button" data-testid="inspector-dock-right" onclick={() => view.runMenuDock('right')}>
        <span>Dock right</span>
      </button>
      {#if view.repositioned}
        <hr />
        <button type="button" data-testid="inspector-reset-pos" onclick={view.runMenuReset}>
          <span>Reset position</span><span class="hint" aria-hidden="true">Home</span>
        </button>
      {/if}
    </div>
  </div>
{/if}

<style>
  @import './FeatureInspectorMoveMenu.styles.css';
</style>

