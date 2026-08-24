<script setup lang="ts">
withDefaults(
  defineProps<{
    label: string;
    active?: boolean;
    primary?: boolean;
    disabled?: boolean;
    title?: string;
  }>(),
  { active: false, primary: false, disabled: false, title: "" }
);

defineEmits<{ (e: "click"): void }>();
</script>

<template>
  <button
    class="tool-btn"
    :class="{ active, primary, disabled }"
    :disabled="disabled"
    :title="title || undefined"
    @click="$emit('click')"
  >
    {{ label }}
  </button>
</template>

<style scoped>
.tool-btn {
  font-family: 'IBM Plex Mono', monospace;
  font-size: 11.5px;
  padding: 8px 12px;
  border-radius: 3px;
  border: 1px solid #3A322A;
  background: transparent;
  color: #EDE6DA;
  cursor: pointer;
  letter-spacing: 0.3px;
  transition: all 0.12s ease;
}
.tool-btn.active { border-color: #D98E3F; background: #D98E3F22; color: #D98E3F; }
.tool-btn.primary { border-color: #D98E3F; background: #D98E3F; color: #15120F; }
.tool-btn.disabled { cursor: not-allowed; opacity: 0.5; }
</style>
