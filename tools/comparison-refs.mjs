// Compare the upstream JS editor and a prior Signals checkout against HEAD.
// Both runners use the same pair. Require a commit ID so recorded runs are
// reproducible even after an integration branch moves.
export const baseline = '8476cc56ea48b160e9b98fbcab7f3e1998a81532';
export const checkpoint = process.env.ROCLET_COMPARE_PREVIOUS ?? 'ff07f6d55ae4b712e7d80f24b276ad118cb5bf70';
if (!/^[a-f0-9]{40}$/.test(checkpoint) || checkpoint === baseline)
  throw Error('ROCLET_COMPARE_PREVIOUS must be a full commit ID for a prior Signals build.');

// Git's ordinary wildcard includes subdirectories. Keep vendor assets shared.
export const webModules = ['web/*.mjs', ':(exclude)web/vendor'];
