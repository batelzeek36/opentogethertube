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

		<div v-if="saved.progress.value" class="flex flex-col gap-1.5" data-cy="saving">
			<div class="flex min-h-11 items-center gap-2 text-sm">
				<span class="min-w-0 flex-1">
					<span class="block font-medium">{{ savingTitle }}</span>
					<span class="block text-muted-foreground" data-cy="saving-detail">
						{{ savingDetail }}
					</span>
				</span>
				<Button variant="ghost" size="lg" class="px-2" @click="saved.remove">
					{{ $t("common.cancel") }}
				</Button>
			</div>
			<Progress
				:model-value="percent"
				class="h-1.5"
				:aria-label="$t('device-movie.saving', { device })"
			/>
		</div>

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
			<Button variant="ghost" size="lg" class="px-2" @click="saved.useInternet">
				{{ $t("device-movie.stop") }}
			</Button>
		</p>

		<p
			v-else
			class="flex min-h-11 items-center gap-2 text-sm"
			role="status"
			data-cy="device-movie-streaming"
		>
			<Icon :icon="mdiWifi" class="size-5 shrink-0 text-muted-foreground" />
			<span>{{
				asksForFile ? $t("device-movie.waiting-for-file") : $t("device-movie.streaming")
			}}</span>
		</p>

		<p
			v-if="problemText"
			class="text-sm text-warning"
			role="alert"
			data-cy="device-movie-problem"
		>
			{{ problemText }}
		</p>

		<div v-if="saved.movie.value?.whole" class="flex items-center gap-2">
			<Button
				v-if="!deviceMovie.playing.value && savedVersion"
				variant="outline"
				size="lg"
				class="min-w-0 flex-1"
				data-cy="play-saved"
				@click="saved.play(savedVersion)"
			>
				<Icon :icon="mdiPlayCircleOutline" class="size-5" />
				{{ $t("device-movie.resume", { device }) }}
			</Button>
			<Button
				variant="ghost"
				size="lg"
				class="px-2"
				data-cy="remove-saved"
				@click="saved.remove"
			>
				<Icon :icon="mdiDeleteOutline" class="size-5" />
				{{ $t("device-movie.remove", { size: fileSize(saved.movie.value.bytes) }) }}
			</Button>
		</div>

		<template v-if="!deviceMovie.playing.value && !saved.movie.value">
			<Button
				v-if="atHand && !problemText"
				variant="outline"
				size="lg"
				class="w-full"
				@click="deviceMovie.resume"
			>
				<Icon :icon="mdiPlayCircleOutline" class="size-5" />
				{{ $t("device-movie.resume", { device }) }}
			</Button>
			<template v-else>
				<Button
					v-if="forgotten"
					size="lg"
					class="w-full"
					:disabled="checking"
					@click="choose"
				>
					<Spinner v-if="checking" class="size-5" />
					<Icon v-else :icon="mdiFileVideoOutline" class="size-5" />
					<span data-cy="device-movie-choose">{{ chooseText }}</span>
				</Button>
				<p v-if="forgotten" class="text-sm text-muted-foreground">
					{{ $t("device-movie.forgotten", { device }) }} {{ whereText }}
				</p>

				<template v-if="savable.length > 0">
					<div
						v-if="savable.length > 1"
						class="grid auto-cols-fr grid-flow-col gap-2"
						role="radiogroup"
						:aria-label="$t('device-movie.which')"
					>
						<button
							v-for="v in savable"
							:key="v.url"
							type="button"
							role="radio"
							class="size-choice"
							:aria-checked="v === chosen"
							:data-cy="`save-size-${v.name}`"
							@click="chosenUrl = v.url"
						>
							<span class="block font-medium">
								{{ $t(`device-movie.versions.${v.name}`) }}
							</span>
							<span class="block text-muted-foreground">
								{{ fileSize(v.bytes ?? 0) }}
							</span>
						</button>
					</div>
					<Button
						:variant="forgotten ? 'outline' : 'default'"
						size="lg"
						class="w-full"
						data-cy="save-movie"
						@click="chosen && saved.save(chosen)"
					>
						<Icon :icon="mdiDownload" class="size-5" />
						{{ $t("device-movie.save", { device }) }}
					</Button>
					<p class="text-sm text-muted-foreground">
						{{ estimate }} {{ $t("device-movie.save-hint") }}
					</p>
				</template>

				<Button
					v-if="!forgotten"
					variant="ghost"
					size="lg"
					class="self-start px-2"
					:disabled="checking"
					@click="choose"
				>
					<Spinner v-if="checking" class="size-5" />
					<Icon v-else :icon="mdiFileVideoOutline" class="size-5" />
					<span data-cy="device-movie-choose">{{ chooseText }}</span>
				</Button>
			</template>
		</template>
	</section>
</template>

<script lang="ts" setup>
import { computed, onUnmounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import {
	mdiCheckCircle,
	mdiDeleteOutline,
	mdiDownload,
	mdiFileVideoOutline,
	mdiPlayCircleOutline,
	mdiWifi,
} from "@mdi/js";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { useSavedMovie } from "@/saved-movie";
import { useStore } from "@/store";
import { detectDeviceType } from "@/util/device-type";
import { loadVersions, type MovieVersion, nameInUrl, useDeviceMovie } from "@/util/device-movie";
import { loadRecentSpeed } from "@/util/direct-quality";
import { fileSize } from "@/util/movie-size";
import { secondsToTimestamp } from "@/util/timestamp";

const props = defineProps<{ position: number }>();

const { t } = useI18n();
const store = useStore();
const deviceMovie = useDeviceMovie();
const saved = useSavedMovie();
const input = useTemplateRef<HTMLInputElement>("input");
saved.followPosition(() => props.position);

/**
 * Saving inside the page is built but not yet proven on a bad line, so it isn't offered yet. Picking
 * a downloaded file is.
 */
const SAVING_OFFERED = false;

/** Larger sizes would fill a phone for a picture its screen can't show. */
const PHONE_MAX_HEIGHT = 500;
const COMPUTER_MAX_HEIGHT = 1100;

const deviceType = detectDeviceType() ?? "computer";
const device = computed(() => t(`device-movie.devices.${deviceType}`));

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
		saved.leaveRoom();
		return;
	}
	try {
		const found = await loadVersions(asked.url, asked.mime);
		if (room.value?.url === asked.url) {
			versions.value = found;
			void saved.enterRoom(asked, found);
		}
	} catch (e) {
		// Without them a file is checked by its length alone.
		console.warn("Could not read the movie's sizes:", e);
	}
}
watch(() => room.value?.url, refreshVersions, { immediate: true });
onUnmounted(saved.leaveRoom);

const asksForFile = computed(() => !!room.value && deviceMovie.asksFor(room.value.url));

const savable = computed(() =>
	versions.value.filter(
		v =>
			SAVING_OFFERED &&
			v.bytes !== null &&
			v.height > 0 &&
			v.height <= (deviceType === "computer" ? COMPUTER_MAX_HEIGHT : PHONE_MAX_HEIGHT) &&
			new URL(v.url, location.href).origin === location.origin,
	),
);
const chosenUrl = ref("");
const chosen = computed(
	() => savable.value.find(v => v.url === chosenUrl.value) ?? savable.value[0],
);
const savedVersion = computed(() =>
	versions.value.find(v => nameInUrl(v.url) === saved.movie.value?.id),
);

function minutes(seconds: number): string {
	return seconds < 90
		? t("device-movie.about-a-minute")
		: t("device-movie.about-minutes", { minutes: Math.round(seconds / 60) });
}
/** How long it takes on this line, if its speed was measured lately. */
const estimate = computed(() => {
	const bitsPerSecond = loadRecentSpeed(Date.now());
	const bytes = chosen.value?.bytes;
	return bitsPerSecond && bytes ? `${minutes((bytes * 8) / bitsPerSecond)}.` : "";
});

const percent = computed(() => {
	const now = saved.progress.value;
	return now ? (now.saved / now.bytes) * 100 : 0;
});
const savingTitle = computed(() =>
	saved.progress.value?.checking
		? t("device-movie.checking-whole")
		: t("device-movie.saving-percent", {
				device: device.value,
				percent: Math.floor(percent.value),
		  }),
);
const savingDetail = computed(() => {
	const now = saved.progress.value;
	if (!now || now.checking) {
		return "";
	}
	const amount = t("device-movie.amount", {
		saved: fileSize(now.saved),
		bytes: fileSize(now.bytes),
	});
	if (now.waiting) {
		return `${amount}. ${t("device-movie.waiting")}`;
	}
	const left = now.speed > 0 ? minutes((now.bytes - now.saved) / now.speed) : "";
	return left ? `${amount}. ${t("device-movie.left", { time: left })}` : amount;
});

const atHand = computed(() => deviceMovie.movie.value?.room === room.value?.url);
const forgotten = computed(
	() => !atHand.value && !!room.value && deviceMovie.wasUsedFor(room.value.url),
);

const checking = ref(false);
const chooseText = computed(() => {
	if (checking.value) {
		return t("device-movie.checking");
	}
	return forgotten.value
		? t("device-movie.choose-again")
		: t("device-movie.choose", { device: device.value });
});
const whereText = computed(() =>
	t(deviceType === "computer" ? "device-movie.where-computer" : "device-movie.where"),
);

function choose() {
	input.value?.click();
}
deviceMovie.setPicker(choose);
onUnmounted(() => deviceMovie.setPicker(null));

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
	if (saved.problem.value) {
		return t(`device-movie.save-problems.${saved.problem.value}`, {
			device: device.value,
			size: fileSize(chosen.value?.bytes ?? 0),
		});
	}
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
		case "other-file":
			return t("device-movie.problems.other-file");
		default:
			return "";
	}
});
</script>

<style scoped>
.size-choice {
	min-height: 52px;
	padding: 6px 8px;
	border: 1px solid var(--line-strong);
	border-radius: var(--radius);
	font-size: 0.875rem;
	line-height: 1.3;
	text-align: center;
	cursor: pointer;
	touch-action: manipulation;
}

.size-choice[aria-checked="true"] {
	border-color: var(--primary);
	background: color-mix(in srgb, var(--primary) 12%, transparent);
}

.size-choice:focus-visible {
	outline: 2px solid var(--primary);
	outline-offset: 2px;
}
</style>
