<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { X } from '@lucide/svelte';
  import { studio } from '../lib/studio.svelte';
</script>

{#if studio.messages.length}
  <div class="toast toast-end z-40" role="status">
    {#each studio.messages as message, index (index)}
      <div
        class={[
          'alert w-fit max-w-[min(28rem,90vw)] items-start ',
          message.kind === 'error' ? 'alert-error' : 'alert-info',
        ]}
      >
        <span class="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{message.text()}</span>
        <button
          class="btn btn-ghost btn-xs btn-square"
          aria-label={i18n.m.messages.dismiss}
          onclick={() => studio.dismiss(index)}
        >
          <X size={16} />
        </button>
      </div>
    {/each}
  </div>
{/if}
