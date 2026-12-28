import { launcherVersion } from '../../Launcher/scripts/publish-release.mjs';

export function artifactBuildCompleted({ file }) {
  if (/\.zip$/i.test(file)) launcherVersion(file, true);
}
