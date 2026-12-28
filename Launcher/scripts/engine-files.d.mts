export const ENGINE_FILES: string[];
export function engineEntryAllowed(entry: string): boolean;
export function stageEngineFiles(repo: string, staging: string): void;
export function verifyEnginePayload(root: string): number;
