<template>
  <!-- Every account's sessions are listed together, so a row says whose it is —
       unless it is the default account's, which goes without saying. -->
  <span v-if="name" class="sbx-acctlabel" :data-tooltip="`Account: ${name}`">{{ name }}</span>
</template>

<script setup>
import { computed } from 'vue';
import { store } from '../store.js';

const props = defineProps({ accountId: { type: String, default: null } });

const name = computed(() => (props.accountId && props.accountId !== 'default'
  ? store.accounts.find(a => a.id === props.accountId)?.name || ''
  : ''));
</script>
