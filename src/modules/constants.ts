// TTV AB - Constants

const _C = {
	VERSION: "30.0.1",
	INTERNAL_VERSION: 300001,
	LOG_STYLES: {
		prefix:
			"background: linear-gradient(135deg, #9146FF, #772CE8); color: white; padding: 2px 6px; border-radius: 3px; font-weight: bold;",
		info: "color: #9146FF; font-weight: 500;",
		success: "color: #4CAF50; font-weight: 500;",
		warning: "color: #FF9800; font-weight: 500;",
		error: "color: #f44336; font-weight: 500;",
	},
	AD_SIGNIFIER: "stitched",
	CLIENT_ID: "kimne78kx3ncx6brgo4mv6wki5h1ko",
	// picture-by-picture first: on 2026-12-05 it was the only ad-free source left
	PLAYER_TYPES: [
		"picture-by-picture",
		"site",
		"embed",
		"popout",
		"mobile_web",
		"autoplay",
	],
	FALLBACK_TYPE: "embed",
	RELOAD_TIME: 1500,
	PLAYER_RELOAD_DEBOUNCE_MS: 1500,
	AD_CYCLE_STALE_MS: 30000,
	AD_END_GRACE_MS: 500,
	AD_END_MAX_WAIT_MS: 4000,
	AD_END_BACKUP_HOLD_MAX_MS: 90000,
	AD_END_MIN_CLEAN_PLAYLISTS: 3,
	AD_END_MIN_NATIVE_RECOVERY_PROBES: 3,
	AD_END_NATIVE_RECOVERY_PROBE_COOLDOWN_MS: 500,
	AD_END_MAX_FAILED_NATIVE_PROBES: 6,
	AD_RECOVERY_RELOAD_COOLDOWN_MS: 30000,
	PINNED_BACKUP_STALL_DETECTION_MS: 3000,
	PINNED_BACKUP_STALL_POLL_MS: 1500,
	RELOAD_AFTER_AD: true,
	LQ_HQ_HOLD_MIN_MS: 8000,
};
