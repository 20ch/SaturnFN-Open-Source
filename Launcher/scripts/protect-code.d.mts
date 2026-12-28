export const PROTECTED_HEADER: string;
export function filesIn(root: string): string[];
export function protectSource(source: string, target?: 'node' | 'browser', name?: string): string;
export function protectDirectory(root: string, target?: 'node' | 'browser'): number;
export function verifyProtectedJavaScript(root: string): number;
export const OWNERSHIP_NOTICE: string;
