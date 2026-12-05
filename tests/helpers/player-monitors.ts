const g = globalThis as Record<string, unknown>;

function call(name: string, ...args: unknown[]) {
	const fn = g[name];
	if (typeof fn !== "function") throw new Error(`${name} not loaded`);
	return fn(...args);
}

export function stopPlayerBufferMonitor() {
	(g._PlayerBufferState as Record<string, unknown>).cleanPlayback = null;
	if (g._playerBufferMonitorTimer) {
		clearTimeout(g._playerBufferMonitorTimer as ReturnType<typeof setTimeout>);
	}
	g._playerBufferMonitorTimer = null;
	g._playerBufferMonitorStarted = false;
	call("_clearCachedPlayerRef");
}

export function stopPlaybackIntentMonitor(detachObservedMedia = false) {
	if (g._playbackIntentMonitorTimer) {
		clearTimeout(
			g._playbackIntentMonitorTimer as ReturnType<typeof setTimeout>,
		);
	}
	g._playbackIntentMonitorTimer = null;
	if (detachObservedMedia) call("_clearObservedPlaybackIntentMedia");
	g._playbackIntentMonitorStarted = false;
}
