<template>
	<div
		class="choose-file pointer-events-none absolute inset-0 z-200 flex items-center justify-center p-4"
		data-movie-only-keep
		data-cy="choose-file-overlay"
	>
		<div class="choose-file-box pointer-events-auto flex flex-col items-center gap-3">
			<p class="text-center">{{ $t("device-movie.ask", { device }) }}</p>
			<Button size="xl" data-cy="choose-file-again" @click="deviceMovie.choose">
				<Icon :icon="mdiFileVideoOutline" class="size-5" />
				{{ $t("device-movie.choose-again") }}
			</Button>
			<Button variant="ghost" size="lg" data-cy="stream-instead" @click="deviceMovie.stop">
				{{ $t("device-movie.stream-instead") }}
			</Button>
		</div>
	</div>
</template>

<script lang="ts" setup>
import { computed } from "vue";
import { mdiFileVideoOutline } from "@mdi/js";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { detectDeviceType } from "@/util/device-type";
import { useDeviceMovie } from "@/util/device-movie";

const { t } = useI18n();
const deviceMovie = useDeviceMovie();
const device = computed(() => t(`device-movie.devices.${detectDeviceType() ?? "computer"}`));
</script>

<style scoped>
.choose-file-box {
	max-width: 340px;
	padding: 16px;
	border-radius: var(--radius);
	background: rgb(0 0 0 / 70%);
	backdrop-filter: blur(6px);
	color: #fff;
}
</style>
