import { launcherVersion } from './publish-release.mjs';

export function artifactBuildCompleted({ file }) {
  if (/\.zip$/i.test(file)) launcherVersion(file);
}
