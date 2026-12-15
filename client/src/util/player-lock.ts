import { ref } from "vue";

/** The browser won't start this page's player until somebody taps. Known before anyone presses play. */
export const playerLocked = ref(false);
