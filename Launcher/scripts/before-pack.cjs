exports.default = async ({ packager }) => {
  const { verifyRelease } = await import('./verify-release.mjs');
  verifyRelease(packager.info.appDir);
};
