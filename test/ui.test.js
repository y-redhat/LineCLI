import test from 'node:test';
import assert from 'node:assert/strict';
import packageJson from '../package.json' with { type: 'json' };
import { ascii, ui } from '../src/ui.js';

test('ASCII startup banner uses the package version', () => {
  const output = [];
  const originalOut = ui.out;
  ui.out = (text) => output.push(text);
  try {
    ascii();
  } finally {
    ui.out = originalOut;
  }

  assert.ok(output.some((line) => line.includes(`LINECLI  v${packageJson.version}`)));
});

test('ASCII startup banner identifies the repository owner', () => {
  const output = [];
  const originalOut = ui.out;
  ui.out = (text) => output.push(text);
  try {
    ascii();
  } finally {
    ui.out = originalOut;
  }

  assert.ok(output.some((line) => line.includes('made by y-redhat')));
  assert.ok(output.every((line) => !line.toLowerCase().includes('cobalt')));
});
