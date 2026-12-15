<template>
	<Transition name="sync-line">
		<p v-if="text" class="sync-line" role="status" data-cy="sync-line" data-sync-line>
			{{ text }}
		</p>
	</Transition>
</template>

<script lang="ts" setup>
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { PatientState } from "@/util/patient-sync";

/** Closer than this, two people watching together can't tell. */
const WORTH_SAYING_SECONDS = 2;

const props = defineProps<{ state: PatientState; behind: number }>();
const { t } = useI18n();

const text = computed(() => {
	if (props.state === "filling") {
		return t("room.slow-line.filling");
	}
	if (props.state === "catching-up" && props.behind >= WORTH_SAYING_SECONDS) {
		return t("room.slow-line.behind", { seconds: props.behind });
	}
	return "";
});
</script>

<style scoped>
/* In the corner across from "Movie only", on the same backing, and never in the way of a tap. */
.sync-line {
	position: absolute;
	top: 10px;
	left: 10px;
	z-index: 40;
	max-width: calc(100% - 170px);
	padding: 8px 12px;
	border-radius: var(--radius);
	background: rgb(0 0 0 / 55%);
	backdrop-filter: blur(6px);
	color: #fff;
	font-size: 0.8125rem;
	line-height: 1.35;
	pointer-events: none;
}

.sync-line-enter-active,
.sync-line-leave-active {
	transition: opacity 0.25s ease;
}

.sync-line-enter-from,
.sync-line-leave-to {
	opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
	.sync-line-enter-active,
	.sync-line-leave-active {
		transition: none;
	}
}
</style>
