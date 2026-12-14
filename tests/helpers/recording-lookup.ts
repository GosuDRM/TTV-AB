export function isRecordingLookup(options?: RequestInit | null) {
	return String(options?.body ?? "").includes("archiveVideo");
}

export function notRecordingResponse() {
	return new Response(JSON.stringify({ data: { user: { stream: null } } }));
}
