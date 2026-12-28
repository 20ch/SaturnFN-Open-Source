#!/usr/bin/env node
'use strict';
const { buildMetalCandidateFile } = require('./lib/metal-candidate');
if (process.argv.length !== 3) { process.stderr.write('Usage: node Tools/Cosmetics/Port/shader-candidate.js Saved/Cosmetics/<candidate-job.json>\n'); process.exitCode = 1; }
else try {
  const result = buildMetalCandidateFile(process.argv[2]);
  process.stdout.write(JSON.stringify({ outputDirectory: result.outputDirectory, resourceHash: result.report.resourceHash, programs: result.report.programs.length, files: result.report.files.length, experimental: true, installed: false, runtimeCompatible: false }) + '\n');
} catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
