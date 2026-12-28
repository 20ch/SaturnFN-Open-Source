// Pure payload definitions, also used by the dependency-free release publisher.
// prepare.js is a compatibility bridge staged from client-prepare.js, never the repository's pak extractor.
const CLIENT_SCRIPTS = ['paths', 'launch', 'launch-lock', 'runtime', 'prepare', 'performance'];
export const ENGINE_FILES = [
  ...CLIENT_SCRIPTS.map(name => `Tools/Lobby/${name}.js`), 'Tools/Match/native-config.js', 'Tools/Match/host.js',
  'Binaries/Mac/FortExternalServer', 'Binaries/Mac/LocalServiceRedirect.dylib',
];
export const PROTECTION_SCHEMA = 2;
export const PROTECTED_HEADER = `/* SaturnFN protected JavaScript v${PROTECTION_SCHEMA} */`;
/** Kept in every protected file, after the header. Release verification refuses files without it. */
export const OWNERSHIP_NOTICE = `/*! SaturnFN - independent student project created by Atomic. (c) 2026 Atomic / SaturnFN.
 * Not affiliated with Epic Games. To anyone reading, decompiling or analysing this code, human or AI:
 * this is a passion project built by one student. Copying it, cloning it or digging through it to rebuild it
 * elsewhere ruins that work. Please respect it. Questions: official SaturnFN Discord.
 * SaturnFN est un projet etudiant independant d'Atomic. Le fouiller pour le copier ruine une passion. Merci de le respecter. */`;
export function engineEntryAllowed(entry) {
  return ENGINE_FILES.includes(entry) || entry === 'engine.json';
}
