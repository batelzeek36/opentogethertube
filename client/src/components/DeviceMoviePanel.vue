<template>
	<section
		v-if="room"
		class="mx-2.5 mb-2.5 flex flex-col gap-2"
		data-cy="device-movie"
		:aria-label="$t('device-movie.title')"
	>
		<input
			ref="input"
			type="file"
			accept="video/mp4,.mp4"
			class="hidden"
			data-cy="device-movie-input"
			@change="onPicked"
		/>

		<p
			v-if="deviceMovie.playing.value"
			class="flex min-h-11 items-center gap-2 text-sm"
			role="status"
			data-cy="device-movie-playing"
		>
			<Icon :icon="mdiCheckCircle" class="size-5 shrink-0 text-success" />
			<span class="min-w-0 flex-1">
				<span class="block font-medium">{{ $t("device-movie.playing", { device }) }}</span>
				<span class="block text-muted-foreground">
					{{ $t("device-movie.playing-hint") }}
				</span>
			</span>
			<Button variant="ghost" size="lg" class="px-2" @click="deviceMovie.stop">
				{{ $t("device-movie.stop") }}
			</Button>
		</p>

		<template v-else>
			<p
				v-if="deviceMovie.problem.value"
				class="text-sm text-warning"
				role="alert"
				data-cy="device-movie-problem"
			>
				{{ problemText }}
			</p>
			<Button
				v-if="atHand && !deviceMovie.problem.value"
				variant="outline"
				size="lg"
				class="w-full justify-center"
				@click="deviceMovie.resume"
			>
				<Icon :icon="mdiPlayCircleOutline" class="size-5" />
				{{ $t("device-movie.resume", { device }) }}
			</Button>
			<Button
				v-else
				:variant="forgotten ? 'default' : 'outline'"
				size="lg"
				class="w-full justify-center"
				:disabled="checking"
				data-cy="device-movie-choose"
				@click="input?.click()"
			>
				<Spinner v-if="checking" class="size-5" />
				<Icon v-else :icon="mdiFileVideoOutline" class="size-5" />
				{{ buttonText }}
			</Button>
			<p class="text-sm text-muted-foreground">
				{{ hint }}
				<template v-if="downloads.length > 0 && !forgotten">
					{{ $t("device-movie.download") }}
					<template v-for="(d, i) in downloads" :key="d.url"
						><a :href="d.url" download class="download-link">{{
							$t("device-movie.version", { name: d.name, size: d.size })
						}}</a
						><template v-if="i < downloads.length - 1">, </template></template
					>
				</template>
			</p>
		</template>
	</section>
</template>

<script lang="ts" setup>
import { computed, ref, shallowRef, useTemplateRef, watch } from "vue";
import { mdiCheckCircle, mdiFileVideoOutline, mdiPlayCircleOutline } from "@mdi/js";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Spinner } from "@/components/ui/spinner";
import { useStore } from "@/store";
import { detectDeviceType } from "@/util/device-type";
import { loadVersions, type MovieVersion, useDeviceMovie } from "@/util/device-movie";
import { fileSize } from "@/util/movie-size";
import { secondsToTimestamp } from "@/util/timestamp";

const { t } = useI18n();
const store = useStore();
const deviceMovie = useDeviceMovie();
const input = useTemplateRef<HTMLInputElement>("input");

/** Sizes worth putting on a phone. The larger ones would fill it for a picture nobody sees. */
const DOWNLOAD_MAX_HEIGHT = 500;

const deviceType = detectDeviceType();
const device = computed(() => t(`device-movie.devices.${deviceType ?? "computer"}`));

/** Only a movie that is a plain file can be swapped for a copy of that file. */
const room = computed(() => {
	const source = store.state.room.currentSource;
	if (source?.service !== "direct") {
		return null;
	}
	return {
		url: source.src_url ?? source.id,
		mime: source.mime ?? "",
		length: source.length ?? 0,
	};
});

const versions = shallowRef<MovieVersion[]>([]);
async function refreshVersions() {
	const asked = room.value;
	versions.value = [];
	if (!asked) {
		return;
	}
	try {
		const found = await loadVersions(asked.url, asked.mime);
		if (room.value?.url === asked.url) {
			versions.value = found;
		}
	} catch (e) {
		// Without them a file is checked by its length alone.
		console.warn("Could not read the movie's sizes:", e);
	}
}
watch(() => room.value?.url, refreshVersions, { immediate: true });

const downloads = computed(() =>
	versions.value
		.filter(
			v =>
				v.bytes !== null &&
				v.height > 0 &&
				v.height <= DOWNLOAD_MAX_HEIGHT &&
				new URL(v.url, location.href).origin === location.origin,
		)
		.map(v => ({
			url: `${v.url}?save=1`,
			name: t(`device-movie.versions.${v.name}`),
			size: fileSize(v.bytes ?? 0),
		})),
);

const atHand = computed(() => deviceMovie.movie.value?.room === room.value?.url);
const forgotten = computed(
	() => !atHand.value && !!room.value && deviceMovie.wasUsedFor(room.value.url),
);

const checking = ref(false);
const buttonText = computed(() => {
	if (checking.value) {
		return t("device-movie.checking");
	}
	return forgotten.value
		? t("device-movie.choose-again")
		: t("device-movie.choose", { device: device.value });
});
const hint = computed(() => {
	const where = t(
		deviceType === "computer" ? "device-movie.where-computer" : "device-movie.where",
	);
	return forgotten.value
		? `${t("device-movie.forgotten", { device: device.value })} ${where}`
		: where;
});

async function onPicked() {
	const file = input.value?.files?.[0];
	if (!file || !room.value) {
		return;
	}
	checking.value = true;
	try {
		if (versions.value.length === 0) {
			await refreshVersions();
		}
		await deviceMovie.pick(file, room.value, versions.value);
	} finally {
		checking.value = false;
		// So that choosing the very same file again counts as a choice.
		if (input.value) {
			input.value.value = "";
		}
	}
}

const problemText = computed(() => {
	const problem = deviceMovie.problem.value;
	switch (problem?.kind) {
		case "unfinished":
			return t("device-movie.problems.unfinished", {
				size: fileSize(problem.bytes),
				expected: fileSize(problem.expected),
			});
		case "other-length":
			return t("device-movie.problems.other-length", {
				length: secondsToTimestamp(problem.seconds),
				expected: secondsToTimestamp(room.value?.length ?? 0),
			});
		case "unplayable":
			return t("device-movie.problems.unplayable", { device: device.value });
		default:
			return t("device-movie.problems.other-file");
	}
});
</script>

<style scoped>
.download-link {
	color: var(--primary);
	text-decoration: underline;
	text-underline-offset: 3px;
}
</style>
