import test from 'node:test';
import assert from 'node:assert/strict';
import { formatFirmware, formatFirmwareRange } from '../src/utils/firmware.js';

const t = (key, text, values) => text.replace(/{{(\w+)}}/g, (_, name) => values[name]);

test('firmware numbers read as the console shows them', () => {
  assert.equal(formatFirmware(1423), '14.23');
  assert.equal(formatFirmware(900), '9.00');
  assert.equal(formatFirmware(1005), '10.05');
  for (const unknown of [0, -1, undefined, null, NaN, '1423', 14.23]) assert.equal(formatFirmware(unknown), '');
});

test('ranges are phrases, with open ends and single versions', () => {
  assert.equal(formatFirmwareRange(1400, 1423, t), '14.00 to 14.23');
  assert.equal(formatFirmwareRange(1423, 1423, t), '14.23');
  assert.equal(formatFirmwareRange(1400, 0, t), '14.00 and newer');
  assert.equal(formatFirmwareRange(0, 1360, t), 'up to 13.60');
  assert.equal(formatFirmwareRange(0, 0, t), '');
  assert.equal(formatFirmwareRange(undefined, undefined, t), '');
});
