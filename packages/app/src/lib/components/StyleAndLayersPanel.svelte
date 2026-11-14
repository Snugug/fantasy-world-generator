<script lang="ts">
  import { BUILT_IN_STYLES } from '@fantasy-maps/renderer';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();
  let showShaderEditor = $state(false);
  let targetLayerId = $state('rivers');
  let customGlsl = $state(
    `#version 300 es\nprecision highp float;\nin vec2 v_uv;\nin vec4 v_meta;\nlayout(location = 0) out vec4 outColor;\nlayout(location = 1) out vec4 outAux;\nvoid main() {\n  outColor = vec4(0.15, 0.55, 0.85, u_layerOpacity);\n  outAux = vec4(0.0);\n}`,
  );
</script>

<section style="background: rgba(20, 23, 28, 0.92); border: 1px solid #2e3440; border-radius: 8px; padding: 12px; width: 290px; max-height: 52vh; overflow-y: auto;">
  <h2 style="margin: 0 0 8px; font-size: 14px; letter-spacing: 0.04em; text-transform: uppercase; color: #88c0d0;">Style & Layers</h2>

  <label style="display: flex; justify-content: space-between; align-items: center; font-size: 13px; margin-bottom: 8px;">
    <span>Theme</span>
    <select
      data-testid="style-select"
      value={store.activeStyle.id}
      onchange={(e) => store.selectBuiltInStyle((e.currentTarget as HTMLSelectElement).value)}
      style="background: #1e222a; color: #eceff4; border: 1px solid #434c5e; border-radius: 4px; padding: 3px 6px;"
    >
      {#each BUILT_IN_STYLES as s}
        <option value={s.id}>{s.name}</option>
      {/each}
    </select>
  </label>

  <div style="display: grid; gap: 4px; font-size: 12px; margin-bottom: 8px;">
    {#each store.activeStyle.layers as layer (layer.id)}
      <label style="display: flex; align-items: center; gap: 6px;">
        <input
          type="checkbox"
          data-testid={`layer-toggle-${layer.id}`}
          checked={layer.visible !== false}
          onchange={(e) => store.toggleLayer(layer.id, (e.currentTarget as HTMLInputElement).checked)}
        />
        <span>{layer.id}</span>
      </label>
    {/each}
  </div>

  <button
    type="button"
    data-testid="toggle-shader-editor"
    onclick={() => (showShaderEditor = !showShaderEditor)}
    style="width: 100%; background: #3b4252; color: #eceff4; border: none; border-radius: 4px; padding: 5px 8px; font-size: 12px; cursor: pointer;"
  >
    {showShaderEditor ? 'Hide Custom GLSL Studio' : 'Custom GLSL Shader Studio'}
  </button>

  {#if showShaderEditor}
    <div style="margin-top: 8px; display: grid; gap: 6px;">
      <select bind:value={targetLayerId} style="background: #1e222a; color: #eceff4; border: 1px solid #434c5e; border-radius: 4px; padding: 3px 6px; font-size: 12px;">
        {#each store.activeStyle.layers as l}
          <option value={l.id}>{l.id} ({l.primitive})</option>
        {/each}
      </select>
      <textarea
        data-testid="custom-glsl-input"
        rows="6"
        bind:value={customGlsl}
        style="width: 100%; font-family: monospace; font-size: 11px; background: #111317; color: #e5e9f0; border: 1px solid #434c5e; border-radius: 4px; padding: 6px;"
      ></textarea>
      <button
        type="button"
        data-testid="apply-custom-glsl"
        onclick={() => store.applyCustomLayerFragmentShader(targetLayerId, customGlsl)}
        style="background: #81a1c1; color: #141619; border: none; border-radius: 4px; padding: 5px 8px; font-size: 12px; font-weight: 600; cursor: pointer;"
      >
        Compile & Apply GLSL
      </button>
    </div>
  {/if}

  {#if store.shaderDiagnostics.length > 0}
    <div data-testid="shader-diagnostics" style="margin-top: 8px; background: rgba(191, 97, 106, 0.2); border: 1px solid #bf616a; border-radius: 4px; padding: 6px; font-size: 11px; color: #ebcb8b;">
      {#each store.shaderDiagnostics as d}
        <div><strong>{d.passId} ({d.stage}):</strong> {d.message}</div>
      {/each}
    </div>
  {/if}
</section>
