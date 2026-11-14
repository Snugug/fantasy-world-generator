<script lang="ts">
  import {
    getLayerShaderSource,
    POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL,
    type MapStyleSpec,
  } from '@fantasy-maps/renderer';
  import {
    resolvePostProcessTargetId,
    SHADER_PRESETS,
    type ShaderPresetDef,
  } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  let targetId = $state('terrain');
  let customGlsl = $state('');
  let lastStyleId = '';
  let lastTargetId = '';

  function readLiveFragmentSource(style: MapStyleSpec, id: string): string {
    const info = getLayerShaderSource(style, id);
    if (info) return info.fragment;
    if (id === 'custom-post') return POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL;
    return getLayerShaderSource(style, 'terrain')?.fragment ?? '';
  }

  $effect(() => {
    if (!store.showShaderStudio) {
      lastStyleId = '';
      lastTargetId = '';
      return;
    }

    const style = store.activeStyle;
    const styleChanged = style.id !== lastStyleId;
    const targetChanged = targetId !== lastTargetId;

    if (styleChanged || targetChanged) {
      if (targetId !== 'custom-post' && !getLayerShaderSource(style, targetId)) {
        targetId = 'terrain';
      }
      lastStyleId = style.id;
      lastTargetId = targetId;
      customGlsl = readLiveFragmentSource(style, targetId);
    }
  });

  function onTargetChange(e: Event) {
    const nextId = (e.currentTarget as HTMLSelectElement).value;
    targetId = nextId;
    lastTargetId = nextId;
    customGlsl = readLiveFragmentSource(store.activeStyle, nextId);
  }

  function applyPreset(preset: ShaderPresetDef) {
    const resolvedTarget =
      preset.fixedTargetId ?? resolvePostProcessTargetId(store.activeStyle);
    targetId = resolvedTarget;
    lastTargetId = resolvedTarget;
    customGlsl = preset.fragmentShader;
    store.applyCustomFragmentShader(resolvedTarget, preset.fragmentShader);
  }

  function compileAndApply() {
    store.applyCustomFragmentShader(targetId, customGlsl);
  }

  function resetToThemeDefault() {
    const restored = store.resetShaderTarget(targetId);
    if (targetId === 'custom-post' && !getLayerShaderSource(store.activeStyle, 'custom-post')) {
      const fallback = resolvePostProcessTargetId(store.activeStyle);
      targetId = fallback;
      lastTargetId = fallback;
      customGlsl = readLiveFragmentSource(store.activeStyle, fallback);
      return;
    }
    customGlsl = readLiveFragmentSource(store.activeStyle, targetId) || restored;
  }

  let hasCustomPostPass = $derived(
    (store.activeStyle.postProcess ?? []).some((p) => p.id === 'custom-post'),
  );
</script>

{#if store.showShaderStudio}
  <aside
    class="studio-panel studio-scroller shader-studio"
    aria-labelledby="shader-studio-heading"
  >
    <header class="studio-header">
      <div class="title-group">
        <h2 id="shader-studio-heading" class="panel-title">Cartographic GLSL Shader Studio</h2>
        {#if store.hasAnimatedShader}
          <span class="live-badge">u_time Live</span>
        {/if}
      </div>
      <button
        type="button"
        class="close-btn"
        aria-label="Close GLSL Shader Studio"
        onclick={() => (store.showShaderStudio = false)}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </header>

    <div class="target-row">
      <label for="shader-target-select" class="field-label">Shader Pass / Layer</label>
      <select
        id="shader-target-select"
        name="shaderTarget"
        data-testid="shader-target-select"
        class="field-select"
        value={targetId}
        onchange={onTargetChange}
      >
        <optgroup label="Map Layers">
          {#each store.activeStyle.layers as layer (layer.id)}
            <option value={layer.id}>{layer.id} ({layer.primitive})</option>
          {/each}
        </optgroup>
        <optgroup label="Post-Process Passes">
          {#each store.activeStyle.postProcess ?? [] as pass (pass.id)}
            <option value={pass.id}>{pass.id} (post-process)</option>
          {/each}
          {#if !hasCustomPostPass}
            <option value="custom-post">+ custom-post (new post-process pass)</option>
          {/if}
        </optgroup>
      </select>
    </div>

    <div class="presets-block">
      <span class="field-label">One-Click Cartographic Presets</span>
      <div class="preset-buttons">
        <button
          type="button"
          data-testid={SHADER_PRESETS.contours.testId}
          class="preset-btn"
          onclick={() => applyPreset(SHADER_PRESETS.contours)}
        >
          Elevation Contours
        </button>
        <button
          type="button"
          data-testid={SHADER_PRESETS.shimmer.testId}
          class="preset-btn"
          onclick={() => applyPreset(SHADER_PRESETS.shimmer)}
        >
          Animated Sea Shimmer
        </button>
        <button
          type="button"
          data-testid={SHADER_PRESETS.sepia.testId}
          class="preset-btn"
          onclick={() => applyPreset(SHADER_PRESETS.sepia)}
        >
          Engraved Copperplate
        </button>
      </div>
    </div>

    <div class="editor-block">
      <div class="editor-header">
        <label for="custom-glsl-input" class="field-label">
          Fragment Shader Source (WebGL2 GLSL ES 3.00)
        </label>
        <span class="uniform-hint">u_zoom · u_time · u_viewportSize</span>
      </div>
      <textarea
        id="custom-glsl-input"
        name="customGlsl"
        data-testid="custom-glsl-input"
        class="glsl-textarea studio-scroller"
        rows="15"
        spellcheck="false"
        bind:value={customGlsl}
      ></textarea>
    </div>

    <div class="action-row">
      <button
        type="button"
        data-testid="apply-custom-glsl"
        class="apply-btn"
        onclick={compileAndApply}
      >
        Compile &amp; Apply GLSL
      </button>
      <button
        type="button"
        data-testid="reset-custom-glsl"
        class="reset-btn"
        onclick={resetToThemeDefault}
      >
        Reset to Theme Default
      </button>
    </div>

    {#if store.shaderDiagnostics.length > 0}
      <div data-testid="shader-diagnostics" class="diagnostics-banner" role="alert">
        {#each store.shaderDiagnostics as d, i (`${d.passId}-${d.stage}-${i}`)}
          <div class="diag-entry">
            <div class="diag-meta tabular">
              <strong>{d.passId}</strong> · {d.stage} shader{d.line !== null ? ` · line ${d.line}` : ''}
            </div>
            <pre class="diag-msg">{d.message.trim()}</pre>
          </div>
        {/each}
      </div>
    {/if}
  </aside>
{/if}

<style>
  .shader-studio {
    position: absolute;
    top: 12px;
    left: 324px;
    width: min(500px, calc(100vw - 340px));
    max-height: calc(100vh - 24px);
    overflow-y: auto;
    padding: 14px 15px;
    display: grid;
    gap: 11px;
    z-index: 20;
  }

  .studio-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }

  .title-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .panel-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 16px;
    font-weight: 600;
    color: var(--text-primary);
  }

  .live-badge {
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: var(--accent-sage);
    background: rgba(154, 184, 138, 0.14);
    border: 1px solid rgba(154, 184, 138, 0.4);
    border-radius: 999px;
    padding: 1px 7px;
  }

  .close-btn {
    background: transparent;
    color: var(--text-secondary);
    border: 1px solid transparent;
    border-radius: 5px;
    width: 26px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .close-btn:hover {
    color: var(--text-primary);
    background: var(--panel-elevated);
    border-color: var(--border-subtle);
  }

  .target-row,
  .presets-block,
  .editor-block {
    display: grid;
    gap: 5px;
  }

  .field-label {
    font-size: 12px;
    font-weight: 550;
    color: var(--text-secondary);
  }

  .field-select {
    width: 100%;
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    padding: 5px 8px;
    font-size: 12.5px;
    cursor: pointer;
  }

  .preset-buttons {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }

  .preset-btn {
    background: var(--panel-elevated);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    padding: 5.5px 7px;
    font-size: 11.5px;
    font-weight: 550;
    cursor: pointer;
    text-align: center;
    transition: border-color 130ms ease, background-color 130ms ease;
  }

  .preset-btn:hover {
    border-color: var(--accent-brass);
    background: #232b39;
  }

  .editor-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
  }

  .uniform-hint {
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: var(--text-muted);
  }

  .glsl-textarea {
    width: 100%;
    min-height: 250px;
    resize: vertical;
    font-family: var(--font-mono);
    font-size: 11.5px;
    line-height: 1.45;
    background: #0d1117;
    color: #e9e4d8;
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    padding: 9px 10px;
    tab-size: 2;
  }

  .action-row {
    display: flex;
    gap: 8px;
  }

  .apply-btn {
    flex: 1;
    background: var(--accent-brass);
    color: var(--accent-brass-ink);
    border: 1px solid var(--accent-brass-strong);
    border-radius: 6px;
    padding: 7px 12px;
    font-size: 12.5px;
    font-weight: 650;
    cursor: pointer;
    transition: background-color 130ms ease;
  }

  .apply-btn:hover {
    background: var(--accent-brass-strong);
  }

  .reset-btn {
    background: var(--panel-elevated);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    padding: 7px 11px;
    font-size: 12px;
    font-weight: 550;
    cursor: pointer;
    transition: border-color 130ms ease, background-color 130ms ease;
  }

  .reset-btn:hover {
    border-color: var(--accent-brass);
    background: #232b39;
  }

  .diagnostics-banner {
    background: var(--danger-bg);
    border: 1px solid var(--danger-border);
    border-radius: 6px;
    padding: 8px 10px;
    color: var(--danger-text);
    display: grid;
    gap: 6px;
  }

  .diag-meta {
    font-size: 11.5px;
    margin-bottom: 3px;
  }

  .diag-msg {
    margin: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    white-space: pre-wrap;
    word-break: break-word;
    color: #f8dcd2;
  }
</style>
