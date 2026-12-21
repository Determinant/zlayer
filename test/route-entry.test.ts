import assert from 'node:assert/strict';
import test from 'node:test';

import {
  backspaceRouteTokenIndex,
  updateRouteEntry,
} from '../src/layers/routes/entry';

test('commits uppercased route text when a delimiter is entered or pasted', () => {
  assert.deepEqual(updateRouteEntry('khw'), { value: 'KHW' });
  assert.deepEqual(updateRouteEntry('khwd '), { value: '', commit: 'KHWD ' });
  assert.deepEqual(updateRouteEntry('1s2 '), { value: '', commit: '1S2 ' });
  assert.deepEqual(updateRouteEntry('ksfo..ksjc'), { value: '', commit: 'KSFO..KSJC' });
  assert.deepEqual(
    updateRouteEntry('khwd sns, ksfo'),
    { value: '', commit: 'KHWD SNS, KSFO' },
  );
});

test('backspace targets only the last token when the entry is empty', () => {
  assert.equal(backspaceRouteTokenIndex('Backspace', '', 3), 2);
  assert.equal(backspaceRouteTokenIndex('Backspace', 'K', 3), undefined);
  assert.equal(backspaceRouteTokenIndex('Delete', '', 3), undefined);
  assert.equal(backspaceRouteTokenIndex('Backspace', '', 0), undefined);
});

test('typing GPS pairs and radials waits for an external delimiter', () => {
  for (const coordinate of ['374529n/1223030w', '3745n/12231w', '-37.75, -122.50833', '36.01/-75.67',
    '3600514/-07540044', '3600.86n/07540.07w', '4449N/7322W', '4449/07322', '41 24.2028, 2 10.4418',
    '37° 45′ 29″ N 122° 30′ 30″ W', 'N37°45.4′ W122°30.5′', 'N12/090/10']) {
    for (let length = 0; length <= coordinate.length; length++) {
      const prefix = coordinate.slice(0, length);
      assert.deepEqual(updateRouteEntry(prefix), { value: prefix.toUpperCase() }, prefix);
    }
    assert.equal(updateRouteEntry(coordinate + ' ').commit, coordinate.toUpperCase() + ' ');
  }
  for (const delimiter of ',>-./') {
    assert.equal(updateRouteEntry('3745n/12231w' + delimiter).commit, '3745N/12231W' + delimiter);
  }
  assert.equal(updateRouteEntry('ksfo/ksjc').commit, 'KSFO/KSJC');
  assert.equal(updateRouteEntry('ksfo 374529n/1223030w ksJC').commit, 'KSFO 374529N/1223030W KSJC');
});
